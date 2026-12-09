from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from functools import partial
from time import monotonic
from dataclasses import dataclass
from typing import Any, Mapping
from uuid import UUID, uuid4

from sqlalchemy import text

from app.core.config import Settings
from app.core.observability import (
    OperationalLogger, OutageObservation, observe_persistence,
    observe_task_failure, operational_context,
)
from app.core.constants import ModelStructureExtractionStatus, ErrorCode
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.worker_context import WorkerLeaseContext, apply_worker_lease_context
from app.services.model_structure_extraction import (
    ModelStructureExtractionService,
    DurableModelStructureResult,
)


logger = OperationalLogger(__name__)

_CLAIM = text(
    """
    select *
    from private.claim_model_structure_job(
      :worker_id,
      cast(:lease_token as uuid),
      cast(:generation as uuid),
      :lease_seconds
    )
    """
)
_HEARTBEAT = text(
    """
    update public.model_structure_extractions
    set heartbeat_at = clock_timestamp(),
        lease_expires_at = clock_timestamp() + make_interval(secs => :lease_seconds)
    where id = cast(:extraction_id as uuid)
      and file_version_id = cast(:file_version_id as uuid)
      and lease_owner = :worker_id
      and lease_token = cast(:lease_token as uuid)
      and lease_expires_at > clock_timestamp()
      and status = 'running'
    """
)
_COMPLETE = text(
    """
    update public.model_structure_extractions
    set status = :status,
        has_model_structure = :has_model_structure,
        reason = :reason,
        schema = :schema,
        counts = cast(:counts as jsonb),
        manifest_path = :manifest_path,
        manifest_checksum = :manifest_checksum,
        error_code = :error_code,
        error_message = :error_message,
        completed_at = clock_timestamp(),
        terminal_receipt = cast(:terminal_receipt as jsonb),
        lease_owner = null,
        lease_token = null,
        lease_expires_at = null,
        heartbeat_at = null,
        revision = revision + 1
    where id = cast(:extraction_id as uuid)
      and file_version_id = cast(:file_version_id as uuid)
      and status = 'running'
      and lease_owner = :worker_id
      and lease_token = cast(:lease_token as uuid)
      and lease_expires_at > clock_timestamp()
    """
)
_REQUEUE = text(
    """
    update public.model_structure_extractions
    set status = 'pending',
        available_at = clock_timestamp() + make_interval(secs => :backoff_seconds),
        lease_owner = null,
        lease_token = null,
        lease_expires_at = null,
        heartbeat_at = null,
        error_code = :error_code,
        error_message = :error_message,
        revision = revision + 1
    where id = cast(:extraction_id as uuid)
      and file_version_id = cast(:file_version_id as uuid)
      and status = 'running'
      and lease_owner = :worker_id
      and lease_token = cast(:lease_token as uuid)
      and lease_expires_at > clock_timestamp()
    """
)


@dataclass(frozen=True)
class ClaimedModelStructureJob:
    organization_id: UUID
    project_id: UUID | None
    extraction_id: UUID
    file_version_id: UUID
    storage_path: str
    input_manifest: Mapping[str, Any]
    operation_id: UUID
    attempt: int
    lease_token: UUID
    generation: UUID
    quick_review_item_id: UUID | None = None


class DurableModelStructureWorker:
    def __init__(
        self,
        database: RuntimeDatabase,
        settings: Settings,
        extraction_service: ModelStructureExtractionService,
    ) -> None:
        self._database = database
        self._settings = settings
        self._extraction_service = extraction_service
        self._worker_id = f"assembly-worker:{uuid4()}"
        self._logger = logger.bind(worker_id=self._worker_id, worker_kind="assembly")
        self._claim_outage = OutageObservation(self._logger, phase="claim")
        self._stop = asyncio.Event()
        self._wake = asyncio.Event()
        self._loop_task: asyncio.Task[None] | None = None
        self._active: set[asyncio.Task[None]] = set()

    def _claim_log(self, claim: ClaimedModelStructureJob) -> OperationalLogger:
        return self._logger.bind(organization_id=str(claim.organization_id), project_id=str(claim.project_id),
                                 job_id=str(claim.extraction_id), file_version_id=str(claim.file_version_id),
                                 operation_id=str(claim.operation_id), attempt=claim.attempt)

    def start(self) -> None:
        with operational_context(inherit=False, **self._logger.extra):
            if not self._database.enabled or self._loop_task is not None:
                return
            self._stop.clear()
            self._loop_task = asyncio.create_task(
                self._run_loop(),
                name="durable-assembly-worker",
            )
            self._loop_task.add_done_callback(partial(observe_task_failure, logger=self._logger, event="worker.loop_escaped"))
            self._logger.info("Worker started.", event="worker.started")

    def notify(self) -> None:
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
            timeout=self._settings.assembly_worker_drain_seconds,
        )
        for active in pending:
            active.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
        self._logger.info("Worker stopped.", event="worker.stopped", interrupted_count=len(pending))

    async def run_once(self) -> bool:
        claim = await self._claim_one()
        if claim is None:
            return False
        await self._process_claim(claim)
        return True

    async def _run_loop(self) -> None:
        with operational_context(inherit=False, **self._logger.extra):
            while not self._stop.is_set():
                self._active = {task for task in self._active if not task.done()}
                if len(self._active) >= self._settings.assembly_concurrency_limit:
                    await asyncio.sleep(0.05)
                    continue
                try:
                    claim = await self._claim_one()
                except asyncio.CancelledError:
                    raise
                except RuntimeDatabaseError as error:
                    self._claim_outage.failed(error)
                    claim = None
                except Exception as error:
                    self._claim_outage.failed(error)
                    claim = None
                else:
                    self._claim_outage.recovered()
                if claim is not None:
                    task = asyncio.create_task(
                        self._process_claim(claim),
                        name=f"durable-assembly-{str(claim.extraction_id)[:8]}",
                    )
                    self._active.add(task)
                    task.add_done_callback(self._active.discard)
                    task.add_done_callback(partial(observe_task_failure, logger=self._claim_log(claim), event="worker.attempt_escaped"))
                    continue
                self._wake.clear()
                try:
                    await asyncio.wait_for(
                        self._wake.wait(),
                        timeout=self._settings.assembly_worker_poll_seconds,
                    )
                except TimeoutError:
                    pass

    async def _claim_one(self) -> ClaimedModelStructureJob | None:
        lease_token = uuid4()
        generation = uuid4()
        async with self._database.session() as session:
            async with session.begin():
                row = (
                    (
                        await session.execute(
                            _CLAIM,
                            {
                                "worker_id": self._worker_id,
                                "lease_token": str(lease_token),
                                "generation": str(generation),
                                "lease_seconds": self._settings.assembly_worker_lease_seconds,
                            },
                        )
                    )
                    .mappings()
                    .one_or_none()
                )
        return (
            _claimed_from_row(row, lease_token, generation) if row is not None else None
        )

    async def _process_claim(self, claim: ClaimedModelStructureJob) -> None:
        with operational_context(inherit=False, **self._claim_log(claim).extra):
            job_log = self._claim_log(claim)
            started = monotonic()
            job_log.info("Assembly attempt started.", event="worker.attempt_started")
            heartbeat = asyncio.create_task(self._heartbeat_loop(claim))
            heartbeat.add_done_callback(partial(observe_task_failure, logger=job_log, event="worker.heartbeat_failed"))
            try:
                if claim.attempt > self._settings.assembly_worker_max_attempts:
                    await self._complete(
                        claim,
                        DurableModelStructureResult(
                            status=ModelStructureExtractionStatus.FAILED,
                            error_code=ErrorCode.JOB_INTERRUPTED.value,
                            error_message=(
                                "Assembly extraction was interrupted after its final "
                                "allowed attempt."
                            ),
                        ),
                    )
                    return
                result = await self._extraction_service.execute_durable_extraction(
                    str(claim.file_version_id),
                    claim.storage_path,
                    generation=claim.generation,
                    object_prefix=(
                        f"{claim.organization_id}/assemblies/{claim.file_version_id}"
                    ),
                )
                if (
                    result.status == "failed"
                    and claim.attempt < self._settings.assembly_worker_max_attempts
                ):
                    await self._requeue(claim, result)
                else:
                    await self._complete(claim, result)
            except asyncio.CancelledError:
                job_log.info("Assembly attempt interrupted.", event="worker.attempt_interrupted")
                raise
            except Exception as error:
                job_log.error("Assembly attempt failed unexpectedly.", event="worker.attempt_failed", error=error)
                result = DurableModelStructureResult(
                    status=ModelStructureExtractionStatus.FAILED,
                    error_code=ErrorCode.ASSEMBLY_EXTRACTION_FAILED.value,
                    error_message=_safe_message(str(error))
                    or "Assembly extraction failed.",
                )
                if claim.attempt < self._settings.assembly_worker_max_attempts:
                    await self._requeue(claim, result)
                else:
                    await self._complete(claim, result)
            finally:
                job_log.debug("Assembly attempt finished.", event="worker.attempt_finished", duration_ms=round((monotonic() - started) * 1000, 3))
                heartbeat.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await heartbeat

    async def _heartbeat_loop(self, claim: ClaimedModelStructureJob) -> None:
        """Renew the lease every heartbeat interval; a renewal that fails with a database or connection
        error is recorded as an outage and retried at the next tick, and only a lost lease ends the loop
        (drain-cad-worker-on-shutdown D4: the production lease is 45 s)."""
        outage = OutageObservation(self._claim_log(claim), phase="heartbeat")
        while True:
            await asyncio.sleep(self._settings.assembly_worker_heartbeat_seconds)
            try:
                async with self._database.session() as session:
                    async with session.begin():
                        await self._apply_context(session, claim, "heartbeat")
                        result = await session.execute(
                            _HEARTBEAT,
                            {
                                **self._parameters(claim),
                                "lease_seconds": self._settings.assembly_worker_lease_seconds,
                            },
                        )
            except Exception as error:  # noqa: BLE001 - retried at the next tick (never a cancellation)
                outage.failed(error)
                continue
            outage.recovered()
            if result.rowcount != 1:
                self._claim_log(claim).warning("Heartbeat rejected: lease no longer owned.", event="worker.heartbeat_rejected")
                return

    async def _complete(
        self,
        claim: ClaimedModelStructureJob,
        result: DurableModelStructureResult,
    ) -> None:
        with observe_persistence(self._claim_log(claim), transition="completed"):
            receipt = {
                "attempt": claim.attempt,
                "generation": str(claim.generation),
                "manifest_checksum": result.manifest_checksum,
            }
            async with self._database.session() as session:
                async with session.begin():
                    await self._apply_context(session, claim, "complete")
                    updated = await session.execute(
                        _COMPLETE,
                        {
                            **self._parameters(claim),
                            "status": str(result.status),
                            "has_model_structure": result.has_model_structure,
                            "reason": result.reason,
                            "schema": result.schema,
                            "counts": json.dumps(result.counts)
                            if result.counts is not None
                            else None,
                            "manifest_path": result.manifest_path,
                            "manifest_checksum": result.manifest_checksum,
                            "error_code": result.error_code,
                            "error_message": _safe_message(result.error_message),
                            "terminal_receipt": json.dumps(receipt),
                        },
                    )
                    accepted = updated.rowcount == 1
        self._claim_log(claim).log(
            logging.ERROR if accepted and result.status == ModelStructureExtractionStatus.FAILED else logging.INFO if accepted else logging.WARNING,
            "Assembly outcome accepted." if accepted else "Assembly outcome rejected: lease no longer owned.",
            event="worker.outcome_accepted" if accepted else "worker.outcome_rejected",
            transition="failed" if result.status == ModelStructureExtractionStatus.FAILED else "completed", status=str(result.status),
        )

    async def _requeue(
        self,
        claim: ClaimedModelStructureJob,
        result: DurableModelStructureResult,
    ) -> None:
        with observe_persistence(self._claim_log(claim), transition="retry"):
            async with self._database.session() as session:
                async with session.begin():
                    await self._apply_context(session, claim, "retry")
                    updated = await session.execute(
                        _REQUEUE,
                        {
                            **self._parameters(claim),
                            "backoff_seconds": min(60, 2 ** max(0, claim.attempt - 1)),
                            "error_code": result.error_code,
                            "error_message": _safe_message(result.error_message),
                        },
                    )
                    accepted = updated.rowcount == 1
        self._claim_log(claim).log(
            logging.WARNING,
            "Assembly outcome accepted." if accepted else "Assembly outcome rejected: lease no longer owned.",
            event="worker.outcome_accepted" if accepted else "worker.outcome_rejected",
            transition="retry", effect_status=str(result.status),
            retry_in_seconds=min(60, 2 ** max(0, claim.attempt - 1)),
        )
        self.notify()

    async def _apply_context(
        self,
        session: Any,
        claim: ClaimedModelStructureJob,
        operation: str,
    ) -> None:
        await apply_worker_lease_context(
            session,
            WorkerLeaseContext(
                worker_kind="assembly_worker",
                worker_id=self._worker_id,
                organization_id=claim.organization_id,
                project_id=claim.project_id,
                file_version_id=claim.file_version_id,
                job_id=str(claim.extraction_id),
                lease_token=claim.lease_token,
            ),
            operation=operation,
        )

    def _parameters(self, claim: ClaimedModelStructureJob) -> dict[str, str]:
        return {
            "worker_id": self._worker_id,
            "extraction_id": str(claim.extraction_id),
            "file_version_id": str(claim.file_version_id),
            "lease_token": str(claim.lease_token),
        }


def _claimed_from_row(
    row: Mapping[str, Any],
    lease_token: UUID,
    generation: UUID,
) -> ClaimedModelStructureJob:
    manifest = row["input_manifest"]
    if isinstance(manifest, str):
        manifest = json.loads(manifest)
    if not isinstance(manifest, Mapping):
        raise ValueError("Assembly claim is missing its immutable input manifest.")
    source = manifest.get("source_object")
    if not isinstance(source, Mapping) or source.get("bucket") != "drawings":
        raise ValueError("Assembly claim source object is invalid.")
    storage_path = source.get("path")
    if not isinstance(storage_path, str) or not storage_path:
        raise ValueError("Assembly claim source path is invalid.")
    return ClaimedModelStructureJob(
        organization_id=UUID(str(row["org_id"])),
        project_id=UUID(str(row["project_id"])) if row["project_id"] else None,
        extraction_id=UUID(str(row.get("job_id", row.get("id")))),
        file_version_id=UUID(str(row["file_version_id"])),
        storage_path=storage_path,
        input_manifest=manifest,
        operation_id=UUID(str(row["operation_id"])),
        attempt=int(row.get("attempt", row.get("attempt_count"))),
        lease_token=lease_token,
        generation=generation,
        quick_review_item_id=(UUID(str(manifest["quick_review_item_id"]))
                              if manifest.get("quick_review_item_id") else None),
    )


def _safe_message(message: str | None) -> str | None:
    if not message:
        return None
    return message.splitlines()[0][:500]
