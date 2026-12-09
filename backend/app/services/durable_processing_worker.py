from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import logging
import shutil
import tempfile
from collections.abc import Iterator
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from time import monotonic
from typing import Any, Mapping
from uuid import UUID, uuid4

from sqlalchemy import text

from app.core.config import Settings
from app.core.constants import (
    ARTIFACT_FORMAT_CONTENT_TYPES,
    ARTIFACT_FORMAT_EXTENSIONS,
    CAD_BUNDLE_STORAGE_SEGMENT,
    DRAWINGS_BUCKET,
    PROCESSING_ARTIFACTS_BUCKET,
    ErrorCode,
)
from app.core.errors import ProcessingError
from app.core.observability import (
    OperationalLogger, OutageObservation, observe_persistence,
    observe_task_failure, operational_context,
)
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.worker_context import (
    WorkerLeaseContext,
    apply_worker_lease_context,
)
from app.services.processing import ProcessingArtifact, ProcessingService
from app.services.supabase_storage import SupabaseStorageService


logger = OperationalLogger(__name__)

_FAIL_EXHAUSTED = text(
    "select private.fail_exhausted_processing_jobs(:max_attempts, :batch_size)"
)
_CLAIM_JOB = text(
    """
    select *
    from private.claim_processing_job(
      :worker_id,
      cast(:claim_token as uuid),
      :lease_seconds,
      :max_attempts
    )
    """
)
_HEARTBEAT = text(
    """
    update public.processing_jobs
    set heartbeat_at = clock_timestamp(),
        lease_expires_at = clock_timestamp() + make_interval(secs => :lease_seconds)
    where id = cast(:job_id as uuid)
      and status = 'processing'
      and claim_owner = :worker_id
      and claim_token = cast(:claim_token as uuid)
      and lease_expires_at > clock_timestamp()
    """
)
_LOCK_CLAIM = text(
    """
    select id
    from public.processing_jobs
    where id = cast(:job_id as uuid)
      and status = 'processing'
      and claim_owner = :worker_id
      and claim_token = cast(:claim_token as uuid)
      and lease_expires_at > clock_timestamp()
    for update
    """
)
_READ_EXISTING_ARTIFACT_PATHS = text(
    """
    select storage_path
    from public.processing_artifacts
    where file_version_id = cast(:file_version_id as uuid)
    for update
    """
)
_READ_REGISTERED_ARTIFACT_PATHS = text(
    """
    select storage_path
    from public.processing_artifacts
    where file_version_id = cast(:file_version_id as uuid)
    """
)
# How long the claimed job waited, on the database clock. Visible only under the attempt's
# lease context: processing_jobs forces row-level security (processing_jobs_worker_read).
_READ_QUEUE_MS = text(
    """
    select floor(extract(epoch from (claimed_at - available_at)) * 1000)::bigint
    from public.processing_jobs
    where id = cast(:job_id as uuid)
    """
)
# The conversion child's stages (ProcessingService), reported beside the parent's own when it
# sent them. Since cad-lab-port-v2 card 3.5 the flat child converts only meshes (read_ms,
# write_ms) and documents (none).
_CHILD_STAGES = ("read_ms", "mesh_ms", "write_ms", "merge_ms", "proxy_ms")
_UPSERT_ARTIFACT = text(
    """
    insert into public.processing_artifacts (
      org_id,
      project_id,
      quick_review_item_id,
      file_version_id,
      kind,
      format,
      storage_path,
      size_bytes,
      produced_by_job_id,
      content_sha256,
      generation_id,
      storage_receipt
    ) values (
      cast(:org_id as uuid),
      cast(:project_id as uuid),
      cast(:quick_review_item_id as uuid),
      cast(:file_version_id as uuid),
      :kind,
      :format,
      :storage_path,
      :size_bytes,
      cast(:job_id as uuid),
      :content_sha256,
      cast(:generation_id as uuid),
      cast(:storage_receipt as jsonb)
    )
    on conflict (file_version_id, kind) do update
    set format = excluded.format,
        storage_path = excluded.storage_path,
        size_bytes = excluded.size_bytes,
        produced_by_job_id = excluded.produced_by_job_id,
        content_sha256 = excluded.content_sha256,
        generation_id = excluded.generation_id,
        storage_receipt = excluded.storage_receipt
    """
)
_COMPLETE_READY = text(
    """
    select private.complete_processing_job(
      cast(:job_id as uuid),
      :worker_id,
      cast(:claim_token as uuid)
    )
    """
)
# A project created from an upload becomes a normal project once its file is
# processed, and one nobody finished is deleted after thirty minutes without
# progress (R245, R286, R292; orchestrator ruling, 12-structure G1).
_FINISH_PROJECT_IMPORT = text(
    "select private.finish_project_import(cast(:file_version_id as uuid))"
)
_SWEEP_STALE_IMPORTS = text(
    "select private.sweep_stale_project_imports(:stale_minutes, :batch_size)"
)
STALE_IMPORT_MINUTES = 30
_IMPORT_SWEEP_INTERVAL_SECONDS = 60.0
_IMPORT_SWEEP_BATCH = 20
# A missing source (SOURCE_FILE_NOT_FOUND), an artifact Storage refuses (STORAGE_UPLOAD_REJECTED) or a
# file the converter refuses fails at once; Storage not answering is retried, under the same attempt
# bound as every other retry.
_RETRYABLE_CODES = frozenset({ErrorCode.STORAGE_READ_FAILED, ErrorCode.STORAGE_UPLOAD_FAILED})
# A Storage read or upload that fails is usually Storage being out, for minutes rather than seconds: on
# 2026-10-19 it could not reach its database for about four minutes after a cutover. These retries
# wait 120 s, then 240 s, so the default three attempts span six minutes, not fifteen seconds.
_STORAGE_BACKOFF_SECONDS = 120
_FAIL_OR_RETRY = text(
    """
    select private.fail_or_retry_processing_job(
      cast(:job_id as uuid),
      :worker_id,
      cast(:claim_token as uuid),
      :terminal,
      :backoff_seconds,
      :error_code,
      :error_message,
      :terminal_reason
    )
    """
)


@dataclass(frozen=True)
class ClaimedProcessingJob:
    organization_id: UUID
    project_id: UUID | None
    job_id: UUID
    file_version_id: UUID
    storage_path: str
    input_manifest: Mapping[str, Any]
    attempt: int
    claim_token: UUID
    quick_review_item_id: UUID | None = None


@dataclass(frozen=True)
class UploadedArtifact:
    artifact: ProcessingArtifact
    storage_path: str
    sha256: str
    size_bytes: int


class DurableProcessingWorker:
    def __init__(
        self,
        database: RuntimeDatabase,
        settings: Settings,
        processing_service: ProcessingService,
        storage_service: SupabaseStorageService,
    ) -> None:
        self._database = database
        self._settings = settings
        self._processing_service = processing_service
        self._storage_service = storage_service
        self._worker_id = f"processing-worker:{uuid4()}"
        self._logger = logger.bind(worker_id=self._worker_id, worker_kind="processing")
        self._claim_outage = OutageObservation(self._logger, phase="claim")
        self._maintenance_outage = OutageObservation(self._logger, phase="maintenance")
        self._stop = asyncio.Event()
        # Set by notify() (an accepted job) and by a finished attempt (a free slot), so the loop
        # claims at once instead of sleeping out its poll (speed-up-upload-storage Decision 4).
        self._wake = asyncio.Event()
        self._loop_task: asyncio.Task[None] | None = None
        self._active: set[asyncio.Task[None]] = set()
        # A worker sweeps only after it has been up for the whole stale window,
        # so an import queued while no worker ran is claimed before it can be
        # judged stale (12-structure G1 review).
        self._next_import_sweep_at = monotonic() + STALE_IMPORT_MINUTES * 60

    def _claim_log(self, job: ClaimedProcessingJob) -> OperationalLogger:
        return self._logger.bind(organization_id=str(job.organization_id), project_id=str(job.project_id),
                                 job_id=str(job.job_id), file_version_id=str(job.file_version_id), attempt=job.attempt)

    def start(self) -> None:
        with operational_context(inherit=False, **self._logger.extra):
            if not self._database.enabled or self._loop_task is not None:
                return
            self._stop.clear()
            self._loop_task = asyncio.create_task(
                self._run_loop(),
                name="durable-processing-worker",
            )
            self._loop_task.add_done_callback(partial(observe_task_failure, logger=self._logger, event="worker.loop_escaped"))
            self._logger.info("Worker started.", event="worker.started")

    def notify(self) -> None:
        """Wake the claim loop: a job was accepted in this process and its transaction committed."""
        self._wake.set()

    async def stop(self) -> None:
        task = self._loop_task
        if task is None:
            return
        self._logger.info("Worker draining.", event="worker.draining", active_count=len(self._active))
        self._stop.set()
        self._wake.set()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        self._loop_task = None
        if not self._active:
            self._logger.info("Worker stopped.", event="worker.stopped")
            return
        _, pending = await asyncio.wait(
            self._active,
            timeout=self._settings.processing_worker_drain_seconds,
        )
        for active in pending:
            active.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
        self._logger.info("Worker stopped.", event="worker.stopped", interrupted_count=len(pending))

    async def run_once(self) -> bool:
        await self._maintain()
        job = await self._claim_one()
        if job is None:
            return False
        await self._process_claim(job)
        return True

    async def _run_loop(self) -> None:
        with operational_context(inherit=False, **self._logger.extra):
            while not self._stop.is_set():
                # Cleared before maintenance and the claims, not just before the wait: a wake
                # that lands during them survives to the wait and starts another pass at once.
                self._wake.clear()
                self._active = {task for task in self._active if not task.done()}
                claimed_any = False
                try:
                    await self._maintain()
                except asyncio.CancelledError:
                    raise
                except Exception as error:
                    self._maintenance_outage.failed(error)
                else:
                    self._maintenance_outage.recovered()
                while (
                    not self._stop.is_set()
                    and len(self._active) < self._settings.processing_concurrency_limit
                ):
                    try:
                        job = await self._claim_one()
                    except asyncio.CancelledError:
                        raise
                    except RuntimeDatabaseError as error:
                        self._claim_outage.failed(error)
                        break
                    except Exception as error:
                        self._claim_outage.failed(error)
                        break
                    self._claim_outage.recovered()
                    if job is None:
                        break
                    claimed_any = True
                    task = asyncio.create_task(
                        self._process_claim(job),
                        name=f"durable-process-{str(job.job_id)[:8]}",
                    )
                    self._active.add(task)
                    task.add_done_callback(partial(self._attempt_done, job))

                if claimed_any:
                    continue
                try:
                    await asyncio.wait_for(
                        self._wake.wait(),
                        timeout=self._settings.processing_worker_poll_seconds,
                    )
                except TimeoutError:
                    pass

    async def _maintain(self) -> None:
        await self._fail_exhausted()
        if monotonic() >= self._next_import_sweep_at:
            await self._sweep_stale_imports()
            self._next_import_sweep_at = monotonic() + _IMPORT_SWEEP_INTERVAL_SECONDS

    async def _sweep_stale_imports(self) -> int:
        async with self._database.session() as session:
            async with session.begin():
                result = await session.execute(
                    _SWEEP_STALE_IMPORTS,
                    {
                        "stale_minutes": STALE_IMPORT_MINUTES,
                        "batch_size": _IMPORT_SWEEP_BATCH,
                    },
                )
                count = int(result.scalar_one())
        if count:
            self._logger.info("Stale project imports deleted.",
                              event="worker.maintenance_completed", count=count)
        return count

    async def _fail_exhausted(self) -> int:
        async with self._database.session() as session:
            async with session.begin():
                result = await session.execute(
                    _FAIL_EXHAUSTED,
                    {
                        "max_attempts": self._settings.processing_worker_max_attempts,
                        "batch_size": self._settings.processing_concurrency_limit * 4,
                    },
                )
                count = int(result.scalar_one())
        if count:
            self._logger.info("Exhausted processing jobs terminalized.",
                              event="worker.maintenance_completed", count=count)
        return count

    async def _claim_one(self) -> ClaimedProcessingJob | None:
        claim_token = uuid4()
        async with self._database.session() as session:
            async with session.begin():
                row = (
                    (
                        await session.execute(
                            _CLAIM_JOB,
                            {
                                "max_attempts": self._settings.processing_worker_max_attempts,
                                "worker_id": self._worker_id,
                                "claim_token": str(claim_token),
                                "lease_seconds": self._settings.processing_worker_lease_seconds,
                            },
                        )
                    )
                    .mappings()
                    .one_or_none()
                )
        if row is None:
            return None
        return claimed_job_from_row(row, claim_token)

    def _attempt_done(
        self, job: ClaimedProcessingJob, task: asyncio.Task[None],
    ) -> None:
        self._active.discard(task)
        # A slot is free: a job queued while every slot was busy is claimed now, not a poll later.
        self._wake.set()
        observe_task_failure(task, logger=self._claim_log(job), event="worker.attempt_escaped")

    async def _process_claim(self, job: ClaimedProcessingJob) -> None:
        with operational_context(inherit=False, **self._claim_log(job).extra):
            job_log = self._claim_log(job)
            started = monotonic()
            completed = False
            job_log.info("File processing started.", event="worker.attempt_started")
            heartbeat = asyncio.create_task(
                self._heartbeat_loop(job),
                name=f"durable-heartbeat-{str(job.job_id)[:8]}",
            )
            heartbeat.add_done_callback(partial(observe_task_failure, logger=job_log, event="worker.heartbeat_failed"))
            temp_dir: Path | None = None
            uploaded: list[UploadedArtifact] = []
            # Whole-millisecond stage timings, reported on this attempt's records. A stage that
            # did not finish is omitted (speed-up-upload-storage Decision 5).
            timings: dict[str, int] = {}
            try:
                await self._reconcile_orphaned_artifacts(job, timings=timings)
                temp_dir = Path(
                    tempfile.mkdtemp(
                        dir=self._settings.temp_dir,
                        prefix=f"job-{str(job.job_id)[:8]}-",
                    )
                )
                with _timed(timings, "download_ms"):
                    source = await asyncio.to_thread(
                        self._download_source,
                        job.storage_path,
                        temp_dir,
                    )
                _record_size(timings, source)
                with _timed(timings, "convert_ms"):
                    processed = await self._processing_service.process_upload(
                        source,
                        str(job.job_id),
                    )
                timings.update(_child_stage_timings(processed))
                if not processed:
                    raise ProcessingError(
                        ErrorCode.PROCESSING_FAILED,
                        "Processing completed without producing artifacts.",
                    )
                with _timed(timings, "upload_ms"):
                    for artifact in processed:
                        uploaded.append(
                            await asyncio.to_thread(self._upload_artifact, job, artifact)
                        )
                completed, old_paths = await self._complete_ready(job, uploaded)
                if not completed:
                    await asyncio.to_thread(self._delete_uploaded, uploaded)
                    job_log.warning(
                        "Processing completion rejected: lease no longer owned.",
                        event="processing.attempt_finished", outcome="rejected",
                        duration_ms=round((monotonic() - started) * 1000), **timings,
                    )
                    return
                job_log.info(
                    "File processing completed.",
                    event="processing.attempt_finished", outcome="accepted",
                    artifact_count=len(uploaded), duration_ms=round((monotonic() - started) * 1000),
                    **timings,
                )
                new_paths = {artifact.storage_path for artifact in uploaded}
                obsolete_paths = [path for path in old_paths if path not in new_paths]
                if obsolete_paths:
                    await asyncio.to_thread(
                        self._storage_service.delete_from_bucket,
                        PROCESSING_ARTIFACTS_BUCKET,
                        obsolete_paths,
                    )
            except asyncio.CancelledError:
                job_log.info(
                    "Processing attempt interrupted; no terminal failure recorded.",
                    event="worker.attempt_interrupted",
                    duration_ms=round((monotonic() - started) * 1000),
                )
                raise
            except ProcessingError as error:
                job_log.warning(
                    "Post-processing cleanup failed." if completed else _safe_processing_message(error.code),
                    event="worker.cleanup_failed" if completed else "worker.attempt_failed",
                    error=error, duration_ms=round((monotonic() - started) * 1000), **timings,
                )
                if uploaded:
                    await asyncio.to_thread(self._delete_uploaded, uploaded)
                await self._fail_or_retry(
                    job,
                    error_code=str(error.code),
                    error_message=_safe_processing_message(error.code),
                    retryable=error.code in _RETRYABLE_CODES,
                )
            except Exception as error:
                job_log.error(
                    "Post-processing cleanup failed." if completed else "File processing attempt failed unexpectedly.",
                    event="worker.cleanup_failed" if completed else "worker.attempt_failed",
                    error=error, duration_ms=round((monotonic() - started) * 1000), **timings,
                )
                if uploaded:
                    await asyncio.to_thread(self._delete_uploaded, uploaded)
                await self._fail_or_retry(
                    job,
                    error_code=str(ErrorCode.PROCESSING_FAILED),
                    error_message="Processing failed unexpectedly and may be retried.",
                    retryable=True,
                )
            finally:
                heartbeat.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await heartbeat
                if temp_dir is not None:
                    shutil.rmtree(temp_dir, ignore_errors=True)

    async def _heartbeat_loop(self, job: ClaimedProcessingJob) -> None:
        while True:
            await asyncio.sleep(self._settings.processing_worker_heartbeat_seconds)
            async with self._database.session() as session:
                async with session.begin():
                    await self._apply_context(session, job, "heartbeat")
                    result = await session.execute(
                        _HEARTBEAT,
                        {
                            "job_id": str(job.job_id),
                            "worker_id": self._worker_id,
                            "claim_token": str(job.claim_token),
                            "lease_seconds": self._settings.processing_worker_lease_seconds,
                        },
                    )
                    if result.rowcount != 1:
                        self._claim_log(job).warning("Heartbeat rejected: lease no longer owned.", event="worker.heartbeat_rejected")
                        return

    def _download_source(self, storage_path: str, temp_dir: Path) -> Path:
        data = self._storage_service.download_from_bucket(DRAWINGS_BUCKET, storage_path)
        path = temp_dir / Path(storage_path).name
        path.write_bytes(data)
        return path

    def _upload_artifact(
        self,
        job: ClaimedProcessingJob,
        artifact: ProcessingArtifact,
    ) -> UploadedArtifact:
        extension = ARTIFACT_FORMAT_EXTENSIONS.get(artifact.output_format, "")
        storage_path = (
            f"{job.organization_id}/{job.file_version_id}/"
            f"{artifact.kind}-{job.claim_token}{extension}"
        )
        content_type = ARTIFACT_FORMAT_CONTENT_TYPES.get(
            artifact.output_format,
            "application/octet-stream",
        )
        self._storage_service.upload_to_bucket(
            PROCESSING_ARTIFACTS_BUCKET,
            storage_path,
            artifact.content,
            content_type=content_type,
        )
        return UploadedArtifact(
            artifact=artifact,
            storage_path=storage_path,
            sha256=hashlib.sha256(artifact.content).hexdigest(),
            size_bytes=len(artifact.content),
        )

    async def _complete_ready(
        self,
        job: ClaimedProcessingJob,
        artifacts: list[UploadedArtifact],
    ) -> tuple[bool, list[str]]:
        job_log = self._claim_log(job)
        with observe_persistence(self._claim_log(job), transition="completed"):
            async with self._database.session() as session:
                async with session.begin():
                    await self._apply_context(session, job, "complete")
                    owned = (
                        await session.execute(
                            _LOCK_CLAIM,
                            {
                                "job_id": str(job.job_id),
                                "worker_id": self._worker_id,
                                "claim_token": str(job.claim_token),
                            },
                        )
                    ).scalar_one_or_none()
                    if owned is None:
                        job_log.warning("Processing completion rejected: lease no longer owned.", event="worker.outcome_rejected", transition="completed")
                        return False, []
                    old_paths = list(
                        (
                            await session.execute(
                                _READ_EXISTING_ARTIFACT_PATHS,
                                {"file_version_id": str(job.file_version_id)},
                            )
                        )
                        .scalars()
                        .all()
                    )
                    for uploaded in artifacts:
                        await session.execute(
                            _UPSERT_ARTIFACT,
                            {
                                "org_id": str(job.organization_id),
                                "project_id": str(job.project_id) if job.project_id else None,
                                "quick_review_item_id": str(job.quick_review_item_id) if job.quick_review_item_id else None,
                                "file_version_id": str(job.file_version_id),
                                "kind": str(uploaded.artifact.kind),
                                "format": str(uploaded.artifact.output_format),
                                "storage_path": uploaded.storage_path,
                                "size_bytes": uploaded.size_bytes,
                                "job_id": str(job.job_id),
                                "content_sha256": uploaded.sha256,
                                "generation_id": str(job.claim_token),
                                "storage_receipt": _storage_receipt(uploaded),
                            },
                        )
                    result = await session.execute(
                        _COMPLETE_READY,
                        {
                            "job_id": str(job.job_id),
                            "worker_id": self._worker_id,
                            "claim_token": str(job.claim_token),
                        },
                    )
                    accepted = bool(result.scalar_one())
                    finished_import = accepted and bool(
                        (
                            await session.execute(
                                _FINISH_PROJECT_IMPORT,
                                {"file_version_id": str(job.file_version_id)},
                            )
                        ).scalar_one()
                    )
        if finished_import:
            job_log.info("Project import finished.", event="worker.import_finished")
        job_log.log(logging.INFO if accepted else logging.WARNING, "Processing completion was accepted." if accepted else "Processing completion rejected: lease no longer owned.",
                    event="worker.outcome_accepted" if accepted else "worker.outcome_rejected", transition="completed", artifact_count=len(artifacts))
        return accepted, [str(path) for path in old_paths]

    async def _reconcile_orphaned_artifacts(
        self, job: ClaimedProcessingJob, *, timings: dict[str, int] | None = None,
    ) -> None:
        async with self._database.session() as session:
            async with session.begin():
                await self._apply_context(session, job, "reconcile")
                registered = {
                    str(path)
                    for path in (
                        await session.execute(
                            _READ_REGISTERED_ARTIFACT_PATHS,
                            {"file_version_id": str(job.file_version_id)},
                        )
                    )
                    .scalars()
                    .all()
                }
                if timings is not None:
                    # The first transaction of the attempt that carries the lease context,
                    # so the row is visible (the claim transaction cannot see it).
                    queue_ms = await self._read_queue_ms(session, job)
                    if queue_ms is not None:
                        timings["queue_ms"] = queue_ms

        # Storage I/O remains outside the short database transaction. Any prior
        # attempt object without a committed receipt is safe to remove.
        prefix = f"{job.organization_id}/{job.file_version_id}"
        objects = await asyncio.to_thread(
            self._storage_service.list_objects,
            PROCESSING_ARTIFACTS_BUCKET,
            prefix,
        )
        # CAD bundle objects live below {org}/{fv}/cad/ and are never registered here; they
        # are excluded explicitly, not only because list_objects does not recurse.
        cad_prefix = f"{prefix}/{CAD_BUNDLE_STORAGE_SEGMENT}"
        orphaned = [
            path for path in objects
            if path not in registered and path != cad_prefix and not path.startswith(cad_prefix + "/")
        ]
        if orphaned:
            await asyncio.to_thread(
                self._storage_service.delete_from_bucket,
                PROCESSING_ARTIFACTS_BUCKET,
                orphaned,
            )

    async def _read_queue_ms(self, session: Any, job: ClaimedProcessingJob) -> int | None:
        """Claim time minus availability, both on the database clock; None when unreadable."""
        try:
            value = (
                await session.execute(_READ_QUEUE_MS, {"job_id": str(job.job_id)})
            ).scalar_one_or_none()
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - measuring never fails an attempt
            return None
        return max(0, int(value)) if isinstance(value, int) else None

    async def _fail_or_retry(
        self,
        job: ClaimedProcessingJob,
        *,
        error_code: str,
        error_message: str,
        retryable: bool,
    ) -> bool:
        job_log = self._claim_log(job)
        terminal = (
            not retryable
            or job.attempt >= self._settings.processing_worker_max_attempts
        )
        backoff_seconds = retry_backoff_seconds(error_code, job.attempt)
        try:
            async with self._database.session() as session:
                async with session.begin():
                    await self._apply_context(
                        session,
                        job,
                        "fail" if terminal else "retry",
                    )
                    result = await session.execute(
                        _FAIL_OR_RETRY,
                        {
                            "job_id": str(job.job_id),
                            "worker_id": self._worker_id,
                            "claim_token": str(job.claim_token),
                            "terminal": terminal,
                            "backoff_seconds": backoff_seconds,
                            "error_code": error_code,
                            "error_message": error_message,
                            "terminal_reason": (
                                "non_retryable_failure"
                                if not retryable
                                else "max_attempts_exhausted"
                            ),
                        },
                    )
                    accepted = bool(result.scalar_one())
        except Exception:
            job_log.error("Processing outcome could not be recorded.",
                          event="worker.outcome_unrecorded", transition="fail_or_retry")
            raise
        safe_code = error_code if error_code in tuple(ErrorCode) else str(ErrorCode.PROCESSING_FAILED)
        if not accepted:
            job_log.warning("Processing failure/retry rejected: lease no longer owned.",
                            event="worker.outcome_rejected", transition="fail_or_retry",
                            error_code=safe_code)
        elif terminal:
            job_log.error("File processing failed permanently.",
                          event="worker.outcome_accepted", transition="failed",
                          error_code=safe_code, reason=_safe_processing_message(safe_code))
        else:
            job_log.warning("Retry scheduled for file processing.",
                            event="worker.outcome_accepted", transition="retry",
                            error_code=safe_code, reason=_safe_processing_message(safe_code),
                            retry_in_seconds=backoff_seconds)
        return accepted

    async def _apply_context(
        self,
        session: Any,
        job: ClaimedProcessingJob,
        operation: str,
    ) -> None:
        await apply_worker_lease_context(
            session,
            WorkerLeaseContext(
                worker_kind="processing_worker",
                worker_id=self._worker_id,
                organization_id=job.organization_id,
                project_id=job.project_id,
                file_version_id=job.file_version_id,
                job_id=str(job.job_id),
                lease_token=job.claim_token,
            ),
            operation=operation,
        )

    def _delete_uploaded(self, artifacts: list[UploadedArtifact]) -> None:
        self._storage_service.delete_from_bucket(
            PROCESSING_ARTIFACTS_BUCKET,
            [artifact.storage_path for artifact in artifacts],
        )


@contextlib.contextmanager
def _timed(timings: dict[str, int], name: str) -> Iterator[None]:
    """Record the block's wall time in whole milliseconds, only when it finishes."""
    started = monotonic()
    yield
    timings[name] = round((monotonic() - started) * 1000)


def _record_size(timings: dict[str, int], source: object) -> None:
    with contextlib.suppress(OSError, TypeError, ValueError):
        timings["size_bytes"] = Path(source).stat().st_size  # type: ignore[arg-type]


def _child_stage_timings(processed: object) -> dict[str, int]:
    """The conversion child's stage timings (`ProcessedArtifacts.stages`), when it sent them."""
    stages = getattr(processed, "stages", None)
    if not isinstance(stages, Mapping):
        return {}
    return {
        name: stages[name]
        for name in _CHILD_STAGES
        if isinstance(stages.get(name), int) and not isinstance(stages.get(name), bool)
    }


def _storage_receipt(artifact: UploadedArtifact) -> str:
    return json.dumps(
        {
            "bucket": PROCESSING_ARTIFACTS_BUCKET,
            "path": artifact.storage_path,
            "sha256": artifact.sha256,
            "size_bytes": artifact.size_bytes,
        },
        sort_keys=True,
        separators=(",", ":"),
    )


def retry_backoff_seconds(error_code: str, attempt: int) -> int:
    """Seconds before a retried job is claimable again: doubling per attempt, at most five minutes."""
    base = _STORAGE_BACKOFF_SECONDS if error_code in _RETRYABLE_CODES else 5
    return min(300, base * (2 ** max(0, attempt - 1)))


def _safe_processing_message(code: ErrorCode | str) -> str:
    messages = {
        ErrorCode.SOURCE_FILE_NOT_FOUND: "The source file could not be loaded.",
        ErrorCode.STORAGE_READ_FAILED: "The source file could not be read from storage.",
        ErrorCode.STORAGE_UPLOAD_FAILED: "A processed artifact could not be stored.",
        ErrorCode.STORAGE_UPLOAD_REJECTED: "A processed artifact was refused by storage.",
        ErrorCode.UNSUPPORTED_FILE_TYPE: "This file type cannot be processed.",
        ErrorCode.CAD_READ_FAILED: "The CAD file could not be read.",
        ErrorCode.CAD_TESSELLATION_FAILED: "The CAD geometry could not be converted.",
    }
    return messages.get(code, "Processing could not be completed.")


def claimed_job_from_row(
    row: Mapping[str, Any], claim_token: UUID
) -> ClaimedProcessingJob:
    """Test helper for the row-to-claim boundary."""

    manifest = row["input_manifest"]
    if isinstance(manifest, str):
        manifest = json.loads(manifest)
    if not isinstance(manifest, Mapping):
        raise ValueError("Processing claim is missing its immutable input manifest.")
    source = manifest.get("source_object")
    if not isinstance(source, Mapping) or source.get("bucket") != DRAWINGS_BUCKET:
        raise ValueError("Processing claim source object is invalid.")
    storage_path = source.get("path")
    if not isinstance(storage_path, str) or not storage_path:
        raise ValueError("Processing claim source path is invalid.")

    return ClaimedProcessingJob(
        organization_id=UUID(str(row["org_id"])),
        project_id=UUID(str(row["project_id"])) if row["project_id"] else None,
        job_id=UUID(str(row.get("job_id", row.get("id")))),
        file_version_id=UUID(str(row["file_version_id"])),
        storage_path=storage_path,
        input_manifest=manifest,
        attempt=int(row.get("attempt", row.get("attempt_count"))),
        claim_token=claim_token,
        quick_review_item_id=(UUID(str(manifest["quick_review_item_id"]))
                              if manifest.get("quick_review_item_id") else None),
    )
