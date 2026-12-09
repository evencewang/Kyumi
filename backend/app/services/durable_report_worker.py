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
from app.core.constants import ErrorCode
from app.core.observability import (
    OperationalLogger, OutageObservation, observe_persistence,
    observe_task_failure, operational_context,
)
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.worker_context import WorkerLeaseContext, apply_worker_lease_context
from app.services.ai_synthesis import (
    AiSynthesisError,
    AiSynthesisOutput,
    AiSynthesisService,
)
from app.services.report_payload import build_project_timeline_payload


logger = OperationalLogger(__name__)

_CLAIM = text(
    """
    select *
    from private.claim_report_job(
      :worker_id,
      cast(:lease_token as uuid),
      :lease_seconds
    )
    """
)
_HEARTBEAT = text(
    """
    update public.report_runs
    set heartbeat_at = clock_timestamp(),
        lease_expires_at = clock_timestamp() + make_interval(secs => :lease_seconds)
    where id = cast(:report_run_id as uuid)
      and project_id = cast(:project_id as uuid)
      and lease_owner = :worker_id
      and lease_token = cast(:lease_token as uuid)
      and lease_expires_at > clock_timestamp()
      and status not in ('succeeded', 'failed')
    """
)
_ADVANCE = text(
    """
    update public.report_runs
    set status = cast(:next_status as public.report_run_status),
        revision = revision + 1
    where id = cast(:report_run_id as uuid)
      and project_id = cast(:project_id as uuid)
      and status = cast(:expected_status as public.report_run_status)
      and lease_owner = :worker_id
      and lease_token = cast(:lease_token as uuid)
      and lease_expires_at > clock_timestamp()
    """
)
_COMPLETE = text(
    """
    update public.report_runs
    set status = 'succeeded',
        snapshot_at = cast(:snapshot_at as timestamptz),
        payload_version = :payload_version,
        payload_json = cast(:payload_json as jsonb),
        payload_hash = :payload_hash,
        prompt_version = :prompt_version,
        model_name = :model_name,
        result_json = cast(:result_json as jsonb),
        result_markdown = :result_markdown,
        error_code = null,
        error_message = null,
        completed_at = clock_timestamp(),
        terminal_receipt = cast(:terminal_receipt as jsonb),
        lease_owner = null,
        lease_token = null,
        lease_expires_at = null,
        heartbeat_at = null,
        revision = revision + 1
    where id = cast(:report_run_id as uuid)
      and project_id = cast(:project_id as uuid)
      and status = 'persisting'
      and lease_owner = :worker_id
      and lease_token = cast(:lease_token as uuid)
      and lease_expires_at > clock_timestamp()
    """
)
_FAIL = text(
    """
    update public.report_runs
    set status = 'failed',
        snapshot_at = coalesce(cast(:snapshot_at as timestamptz), snapshot_at),
        payload_version = coalesce(:payload_version, payload_version),
        payload_json = coalesce(cast(:payload_json as jsonb), payload_json),
        payload_hash = coalesce(:payload_hash, payload_hash),
        error_code = :error_code,
        error_message = :error_message,
        completed_at = clock_timestamp(),
        terminal_receipt = cast(:terminal_receipt as jsonb),
        lease_owner = null,
        lease_token = null,
        lease_expires_at = null,
        heartbeat_at = null,
        revision = revision + 1
    where id = cast(:report_run_id as uuid)
      and project_id = cast(:project_id as uuid)
      and status not in ('succeeded', 'failed')
      and lease_owner = :worker_id
      and lease_token = cast(:lease_token as uuid)
      and lease_expires_at > clock_timestamp()
    """
)
_REQUEUE = text(
    """
    update public.report_runs
    set status = 'queued',
        available_at = clock_timestamp() + make_interval(secs => :backoff_seconds),
        retry_count = retry_count + 1,
        error_code = :error_code,
        error_message = :error_message,
        lease_owner = null,
        lease_token = null,
        lease_expires_at = null,
        heartbeat_at = null,
        revision = revision + 1
    where id = cast(:report_run_id as uuid)
      and project_id = cast(:project_id as uuid)
      and status not in ('succeeded', 'failed')
      and lease_owner = :worker_id
      and lease_token = cast(:lease_token as uuid)
      and lease_expires_at > clock_timestamp()
    """
)


@dataclass(frozen=True)
class ClaimedReportRun:
    organization_id: UUID
    report_run_id: UUID
    project_id: UUID
    report_type: str
    include_ai: bool
    input_manifest: Mapping[str, Any]
    attempt: int
    lease_token: UUID


class ReportWorkerError(RuntimeError):
    def __init__(self, code: ErrorCode, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class DurableReportWorker:
    def __init__(
        self,
        database: RuntimeDatabase,
        settings: Settings,
        ai_service: AiSynthesisService | None,
    ) -> None:
        self._database = database
        self._settings = settings
        self._ai_service = ai_service
        self._worker_id = f"report-worker:{uuid4()}"
        self._logger = logger.bind(worker_id=self._worker_id, worker_kind="report")
        self._claim_outage = OutageObservation(self._logger, phase="claim")
        self._stop = asyncio.Event()
        self._wake = asyncio.Event()
        self._loop_task: asyncio.Task[None] | None = None
        self._active: set[asyncio.Task[None]] = set()

    def _claim_log(self, run: ClaimedReportRun) -> OperationalLogger:
        return self._logger.bind(organization_id=str(run.organization_id), project_id=str(run.project_id),
                                 run_id=str(run.report_run_id), attempt=run.attempt)

    def start(self) -> None:
        with operational_context(inherit=False, **self._logger.extra):
            if not self._database.enabled or self._loop_task is not None:
                return
            self._stop.clear()
            self._loop_task = asyncio.create_task(
                self._run_loop(),
                name="durable-report-worker",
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
            timeout=self._settings.report_worker_drain_seconds,
        )
        for active in pending:
            active.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
        self._logger.info("Worker stopped.", event="worker.stopped", interrupted_count=len(pending))

    async def run_once(self) -> bool:
        run = await self._claim_one()
        if run is None:
            return False
        await self._process_claim(run)
        return True

    async def _run_loop(self) -> None:
        with operational_context(inherit=False, **self._logger.extra):
            while not self._stop.is_set():
                self._active = {task for task in self._active if not task.done()}
                if len(self._active) >= self._settings.report_worker_concurrency_limit:
                    await asyncio.sleep(0.05)
                    continue
                try:
                    run = await self._claim_one()
                except asyncio.CancelledError:
                    raise
                except RuntimeDatabaseError as error:
                    self._claim_outage.failed(error)
                    run = None
                except Exception as error:
                    self._claim_outage.failed(error)
                    run = None
                else:
                    self._claim_outage.recovered()

                if run is not None:
                    task = asyncio.create_task(
                        self._process_claim(run),
                        name=f"durable-report-{str(run.report_run_id)[:8]}",
                    )
                    self._active.add(task)
                    task.add_done_callback(self._active.discard)
                    task.add_done_callback(partial(observe_task_failure, logger=self._claim_log(run), event="worker.attempt_escaped"))
                    continue

                self._wake.clear()
                try:
                    await asyncio.wait_for(
                        self._wake.wait(),
                        timeout=self._settings.report_worker_poll_seconds,
                    )
                except TimeoutError:
                    pass

    async def _claim_one(self) -> ClaimedReportRun | None:
        lease_token = uuid4()
        async with self._database.session() as session:
            async with session.begin():
                row = (
                    (
                        await session.execute(
                            _CLAIM,
                            {
                                "worker_id": self._worker_id,
                                "lease_token": str(lease_token),
                                "lease_seconds": self._settings.report_worker_lease_seconds,
                            },
                        )
                    )
                    .mappings()
                    .one_or_none()
                )
        return claimed_report_from_row(row, lease_token) if row is not None else None

    async def _process_claim(self, run: ClaimedReportRun) -> None:
        with operational_context(inherit=False, **self._claim_log(run).extra):
            job_log = self._claim_log(run)
            started = monotonic()
            job_log.info("Report attempt started.", event="worker.attempt_started")
            heartbeat = asyncio.create_task(
                self._heartbeat_loop(run),
                name=f"report-heartbeat-{str(run.report_run_id)[:8]}",
            )
            heartbeat.add_done_callback(partial(observe_task_failure, logger=job_log, event="worker.heartbeat_failed"))
            payload: dict[str, Any] | None = None
            try:
                if run.attempt > self._settings.report_worker_max_attempts:
                    raise ReportWorkerError(
                        ErrorCode.JOB_INTERRUPTED,
                        "Report generation was interrupted after its final allowed attempt.",
                    )
                if run.report_type != "project_timeline":
                    raise ReportWorkerError(
                        ErrorCode.NOT_IMPLEMENTED,
                        "Unsupported DFM report type.",
                    )
                payload = await build_project_timeline_payload(
                    self._database,
                    organization_id=run.organization_id,
                    project_id=run.project_id,
                    report_run_id=run.report_run_id,
                    worker_id=self._worker_id,
                    lease_token=run.lease_token,
                    input_manifest=run.input_manifest,
                )
                missing = [
                    key
                    for key in ("payload_hash", "payload_version", "snapshot_at")
                    if not payload.get(key)
                ]
                if missing:
                    raise ReportWorkerError(
                        ErrorCode.PAYLOAD_INCOMPLETE,
                        f"Report payload is missing required fields: {', '.join(missing)}.",
                    )

                ai_result: AiSynthesisOutput | None = None
                if run.include_ai:
                    if self._ai_service is None or not self._ai_service.is_configured:
                        raise ReportWorkerError(
                            ErrorCode.NOT_IMPLEMENTED,
                            "AI synthesis is not configured on this server.",
                        )
                    await self._advance(run, "building_payload", "generating_ai")
                    ai_result = await self._ai_service.synthesize(payload)
                    await self._advance(run, "generating_ai", "persisting")
                else:
                    await self._advance(run, "building_payload", "persisting")
                await self._complete(run, payload, ai_result)
            except asyncio.CancelledError:
                job_log.info("Report attempt interrupted.", event="worker.attempt_interrupted")
                raise
            except AiSynthesisError as error:
                job_log.warning("Report AI synthesis failed.", event="worker.attempt_failed", error_code=str(error.code), error=error)
                await self._fail(run, error.code, error.message, payload)
            except ReportWorkerError as error:
                job_log.warning("Report attempt could not continue.", event="worker.attempt_failed", error_code=str(error.code))
                await self._fail(run, error.code, error.message, payload)
            except Exception as error:  # noqa: BLE001 - durable retry owns unknown failures.
                job_log.error("Report attempt failed unexpectedly.", event="worker.attempt_failed", error=error)
                code, message = _safe_report_error(error)
                if run.attempt < self._settings.report_worker_max_attempts:
                    await self._requeue(run, code, message)
                else:
                    await self._fail(run, code, message, payload)
            finally:
                job_log.debug("Report attempt finished.", event="worker.attempt_finished", duration_ms=round((monotonic() - started) * 1000, 3))
                heartbeat.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await heartbeat

    async def _heartbeat_loop(self, run: ClaimedReportRun) -> None:
        while True:
            await asyncio.sleep(self._settings.report_worker_heartbeat_seconds)
            async with self._database.session() as session:
                async with session.begin():
                    await _apply_run_context(
                        session,
                        run,
                        worker_id=self._worker_id,
                        operation="heartbeat",
                    )
                    result = await session.execute(
                        _HEARTBEAT,
                        {
                            **_run_parameters(run, self._worker_id),
                            "lease_seconds": self._settings.report_worker_lease_seconds,
                        },
                    )
                    if result.rowcount != 1:
                        self._claim_log(run).warning("Heartbeat rejected: lease no longer owned.", event="worker.heartbeat_rejected")
                        return

    async def _advance(
        self,
        run: ClaimedReportRun,
        expected_status: str,
        next_status: str,
    ) -> None:
        try:
            async with self._database.session() as session:
                async with session.begin():
                    await _apply_run_context(
                        session,
                        run,
                        worker_id=self._worker_id,
                        operation="advance",
                    )
                    result = await session.execute(
                        _ADVANCE,
                        {
                            **_run_parameters(run, self._worker_id),
                            "expected_status": expected_status,
                            "next_status": next_status,
                        },
                    )
                    if result.rowcount != 1:
                        self._claim_log(run).warning("Report outcome rejected: lease no longer owned.", event="worker.outcome_rejected", transition="advanced")
                        raise ReportWorkerError(
                            ErrorCode.JOB_INTERRUPTED,
                            "Report run claim was lost before status transition.",
                        )
        except ReportWorkerError:
            raise
        except Exception:
            self._claim_log(run).error("Report outcome could not be recorded.", event="worker.outcome_unrecorded", transition="advanced")
            raise
        self._claim_log(run).info("Report outcome accepted.", event="worker.outcome_accepted", transition="advanced")

    async def _complete(
        self,
        run: ClaimedReportRun,
        payload: dict[str, Any],
        ai_result: AiSynthesisOutput | None,
    ) -> None:
        try:
            receipt = {
                "attempt": run.attempt,
                "lease_token": str(run.lease_token),
                "payload_hash": payload["payload_hash"],
            }
            async with self._database.session() as session:
                async with session.begin():
                    await _apply_run_context(
                        session,
                        run,
                        worker_id=self._worker_id,
                        operation="complete",
                    )
                    result = await session.execute(
                        _COMPLETE,
                        {
                            **_run_parameters(run, self._worker_id),
                            "snapshot_at": payload["snapshot_at"],
                            "payload_version": payload["payload_version"],
                            "payload_json": json.dumps(payload, default=str),
                            "payload_hash": payload["payload_hash"],
                            "prompt_version": ai_result.prompt_version
                            if ai_result
                            else None,
                            "model_name": ai_result.model_name if ai_result else None,
                            "result_json": (
                                json.dumps(ai_result.result_json)
                                if ai_result is not None
                                else None
                            ),
                            "result_markdown": (
                                ai_result.result_markdown if ai_result is not None else None
                            ),
                            "terminal_receipt": json.dumps(receipt),
                        },
                    )
                    if result.rowcount != 1:
                        self._claim_log(run).warning("Report outcome rejected: lease no longer owned.", event="worker.outcome_rejected", transition="completed")
                        raise ReportWorkerError(
                            ErrorCode.JOB_INTERRUPTED,
                            "Report run claim was lost before terminal success persistence.",
                        )
        except ReportWorkerError:
            raise
        except Exception:
            self._claim_log(run).error("Report outcome could not be recorded.", event="worker.outcome_unrecorded", transition="completed")
            raise
        self._claim_log(run).info("Report outcome accepted.", event="worker.outcome_accepted", transition="completed")

    async def _fail(
        self,
        run: ClaimedReportRun,
        code: ErrorCode,
        message: str,
        payload: dict[str, Any] | None,
    ) -> None:
        with observe_persistence(self._claim_log(run), transition="failed"):
            receipt = {
                "attempt": run.attempt,
                "lease_token": str(run.lease_token),
                "error_code": code.value,
            }
            async with self._database.session() as session:
                async with session.begin():
                    await _apply_run_context(
                        session,
                        run,
                        worker_id=self._worker_id,
                        operation="fail",
                    )
                    result = await session.execute(
                        _FAIL,
                        {
                            **_run_parameters(run, self._worker_id),
                            "snapshot_at": payload.get("snapshot_at") if payload else None,
                            "payload_version": payload.get("payload_version")
                            if payload
                            else None,
                            "payload_json": (
                                json.dumps(payload, default=str) if payload else None
                            ),
                            "payload_hash": payload.get("payload_hash")
                            if payload
                            else None,
                            "error_code": code.value,
                            "error_message": _safe_message(message),
                            "terminal_receipt": json.dumps(receipt),
                        },
                    )
                    accepted = result.rowcount == 1
        self._claim_log(run).log(
            logging.ERROR if accepted else logging.WARNING,
            "Report outcome accepted." if accepted else "Report outcome rejected: lease no longer owned.",
            event="worker.outcome_accepted" if accepted else "worker.outcome_rejected",
            transition="failed", error_code=str(code),
        )

    async def _requeue(
        self,
        run: ClaimedReportRun,
        code: ErrorCode,
        message: str,
    ) -> None:
        with observe_persistence(self._claim_log(run), transition="retry"):
            backoff_seconds = min(60, 2 ** max(0, run.attempt - 1))
            async with self._database.session() as session:
                async with session.begin():
                    await _apply_run_context(
                        session,
                        run,
                        worker_id=self._worker_id,
                        operation="retry",
                    )
                    result = await session.execute(
                        _REQUEUE,
                        {
                            **_run_parameters(run, self._worker_id),
                            "backoff_seconds": backoff_seconds,
                            "error_code": code.value,
                            "error_message": _safe_message(message),
                        },
                    )
                    accepted = result.rowcount == 1
        self._claim_log(run).log(
            logging.WARNING,
            "Report outcome accepted." if accepted else "Report outcome rejected: lease no longer owned.",
            event="worker.outcome_accepted" if accepted else "worker.outcome_rejected",
            transition="retry", error_code=str(code), retry_in_seconds=backoff_seconds,
        )
        self.notify()


async def _apply_run_context(
    session: Any,
    run: ClaimedReportRun,
    *,
    worker_id: str,
    operation: str,
) -> None:
    await apply_worker_lease_context(
        session,
        WorkerLeaseContext(
            worker_kind="report_worker",
            worker_id=worker_id,
            organization_id=run.organization_id,
            project_id=run.project_id,
            job_id=str(run.report_run_id),
            lease_token=run.lease_token,
        ),
        operation=operation,
        legacy_settings={
            "app.principal_kind": "report_worker",
            "app.report_operation": operation,
            "app.report_run_id": str(run.report_run_id),
            "app.report_project_id": str(run.project_id),
            "app.lease_token": str(run.lease_token),
        },
    )


def _run_parameters(run: ClaimedReportRun, worker_id: str) -> dict[str, str]:
    return {
        "report_run_id": str(run.report_run_id),
        "project_id": str(run.project_id),
        "worker_id": worker_id,
        "lease_token": str(run.lease_token),
    }


def _safe_report_error(error: Exception) -> tuple[ErrorCode, str]:
    raw = str(error)
    for code in (
        ErrorCode.PERMISSION_DENIED,
        ErrorCode.PRECONDITION_FAILED,
        ErrorCode.PAYLOAD_TOO_LARGE,
        ErrorCode.PAYLOAD_INCOMPLETE,
        ErrorCode.PERSISTENCE_FAILED,
        ErrorCode.JOB_INTERRUPTED,
        ErrorCode.AI_TIMEOUT,
        ErrorCode.AI_PROVIDER_ERROR,
        ErrorCode.AI_INVALID_OUTPUT,
    ):
        if code.value in raw:
            return code, _safe_message(raw)
    return (
        ErrorCode.PAYLOAD_BUILD_FAILED,
        "Failed to build deterministic report payload.",
    )


def _safe_message(message: str) -> str:
    first_line = message.splitlines()[0] if message else "Report generation failed."
    return first_line[:500]


def claimed_report_from_row(
    row: Mapping[str, Any],
    lease_token: UUID,
) -> ClaimedReportRun:
    manifest = row["input_manifest"]
    if isinstance(manifest, str):
        manifest = json.loads(manifest)
    if not isinstance(manifest, Mapping):
        raise ValueError("Report claim is missing its immutable input manifest.")
    return ClaimedReportRun(
        organization_id=UUID(str(row["org_id"])),
        report_run_id=UUID(str(row.get("job_id", row.get("id")))),
        project_id=UUID(str(row["project_id"])),
        report_type=str(row["report_type"]),
        include_ai=bool(row["include_ai"]),
        input_manifest=manifest,
        attempt=int(row.get("attempt", row.get("attempt_count"))),
        lease_token=lease_token,
    )
