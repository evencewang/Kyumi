from __future__ import annotations

import asyncio
import logging
from functools import partial
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import text

from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.observability import OperationalLogger, OutageObservation, observe_persistence, observe_task_failure, operational_context
from app.core.worker_context import WorkerLeaseContext, apply_worker_lease_context


logger = OperationalLogger(__name__)

_CLAIM_EVENTS = text(
    """
    select *
    from private.claim_domain_events(:worker_id, :lease_seconds, :batch_size)
    """
)
_COMPLETE_EVENT = text(
    """
    select private.complete_domain_event(
      :sequence, :worker_id, cast(:claim_token as uuid), :attempt
    )
    """
)
_RETRY_EVENT = text(
    """
    select private.retry_domain_event(
      :sequence,
      :worker_id,
      cast(:claim_token as uuid),
      :attempt,
      :error_code,
      :backoff_seconds,
      :max_attempts
    )
    """
)
_PURGE_EXPIRED = text("select private.purge_expired_domain_events(:batch_size)")


@dataclass(frozen=True)
class ClaimedDomainEvent:
    organization_id: UUID
    sequence: int
    event_id: UUID
    attempt: int
    lease_token: UUID


EventWakeup = Callable[[ClaimedDomainEvent], Awaitable[None]]


async def _noop_wakeup(_: ClaimedDomainEvent) -> None:
    return None


class DomainEventDispatcher:
    """Marks durable events after best-effort fanout; rows remain the backfill source."""

    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        batch_size: int,
        lease_seconds: int,
        max_attempts: int,
        wakeup: EventWakeup = _noop_wakeup,
    ) -> None:
        self._database = database
        self._batch_size = batch_size
        self._lease_seconds = lease_seconds
        self._max_attempts = max_attempts
        self._wakeup = wakeup
        self._worker_id = f"event-dispatcher:{uuid4()}"
        self._logger = logger.bind(worker_id=self._worker_id, worker_kind="dispatcher")
        self._outage = OutageObservation(self._logger, phase="dispatch")
        self._stop = asyncio.Event()
        self._task: asyncio.Task[None] | None = None

    def _claim_log(self, event: ClaimedDomainEvent) -> OperationalLogger:
        return self._logger.bind(organization_id=str(event.organization_id), event_id=str(event.event_id),
                                 sequence=event.sequence, attempt=event.attempt)

    def start(self) -> None:
        with operational_context(inherit=False, **self._logger.extra):
            if not self._database.enabled or self._task is not None:
                return
            self._stop.clear()
            self._task = asyncio.create_task(
                self._run(),
                name="domain-event-dispatcher",
            )
            self._task.add_done_callback(partial(observe_task_failure, logger=self._logger, event="worker.loop_escaped"))
            self._logger.info("Dispatcher started.", event="worker.started")

    async def stop(self) -> None:
        task = self._task
        if task is None:
            return
        self._logger.info("Dispatcher draining.", event="worker.draining")
        self._stop.set()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        self._task = None
        self._logger.info("Dispatcher stopped.", event="worker.stopped")

    async def dispatch_once(self) -> int:
        with operational_context(inherit=False, **self._logger.extra):
            claimed = await self._claim()
            for event in claimed:
                with operational_context(inherit=False, **self._claim_log(event).extra):
                    try:
                        # Notification is deliberately outside both claim and completion
                        # transactions. It is only a wake-up; retained rows provide replay.
                        await self._wakeup(event)
                    except asyncio.CancelledError:
                        raise
                    except Exception as error:
                        self._claim_log(event).warning("Event wake-up failed.", event="dispatcher.wakeup_failed", error=error)
                        await self._retry(event, error_code="wakeup_failed")
                    else:
                        await self._complete(event)
            return len(claimed)

    async def purge_expired(self) -> int:
        async with self._database.session() as session:
            async with session.begin():
                result = await session.execute(
                    _PURGE_EXPIRED,
                    {"batch_size": self._batch_size},
                )
                count = int(result.scalar_one())
        if count:
            self._logger.info("Expired domain events purged.", event="worker.maintenance_completed", count=count)
        return count

    async def _run(self) -> None:
        with operational_context(inherit=False, **self._logger.extra):
            maintenance_rounds = 0
            while not self._stop.is_set():
                try:
                    count = await self.dispatch_once()
                    maintenance_rounds += 1
                    if maintenance_rounds >= 60:
                        await self.purge_expired()
                        maintenance_rounds = 0
                except asyncio.CancelledError:
                    raise
                except RuntimeDatabaseError as error:
                    self._outage.failed(error)
                    count = 0
                except Exception as error:
                    self._outage.failed(error)
                    count = 0
                else:
                    self._outage.recovered()
                if count == 0:
                    try:
                        await asyncio.wait_for(self._stop.wait(), timeout=1.0)
                    except TimeoutError:
                        pass

    async def _claim(self) -> list[ClaimedDomainEvent]:
        async with self._database.session() as session:
            async with session.begin():
                result = await session.execute(
                    _CLAIM_EVENTS,
                    {
                        "batch_size": self._batch_size,
                        "worker_id": self._worker_id,
                        "lease_seconds": self._lease_seconds,
                    },
                )
                return [_claimed_event(row) for row in result.mappings().all()]

    async def _complete(self, event: ClaimedDomainEvent) -> bool:
        with observe_persistence(self._claim_log(event), transition="wakeup_bookkeeping"):
            async with self._database.session() as session:
                async with session.begin():
                    await self._apply_context(session, event, "complete")
                    result = await session.execute(
                        _COMPLETE_EVENT,
                        {
                            "sequence": event.sequence,
                            "worker_id": self._worker_id,
                            "claim_token": str(event.lease_token),
                            "attempt": event.attempt,
                        },
                    )
                    accepted = bool(result.scalar_one())
        self._claim_log(event).log(logging.INFO if accepted else logging.WARNING,
                                   "Event bookkeeping accepted." if accepted else "Event bookkeeping rejected: lease no longer owned.",
                                   event="worker.outcome_accepted" if accepted else "worker.outcome_rejected", transition="wakeup_bookkeeping")
        return accepted

    async def _retry(self, event: ClaimedDomainEvent, *, error_code: str) -> bool:
        with observe_persistence(self._claim_log(event), transition="retry_bookkeeping"):
            backoff_seconds = min(60, 2 ** min(event.attempt, 6))
            async with self._database.session() as session:
                async with session.begin():
                    await self._apply_context(session, event, "retry")
                    result = await session.execute(
                        _RETRY_EVENT,
                        {
                            "sequence": event.sequence,
                            "worker_id": self._worker_id,
                            "claim_token": str(event.lease_token),
                            "attempt": event.attempt,
                            "error_code": error_code,
                            "backoff_seconds": backoff_seconds,
                            "max_attempts": self._max_attempts,
                        },
                    )
                    accepted = bool(result.scalar_one())
        self._claim_log(event).log(logging.INFO if accepted else logging.WARNING,
                                   "Event bookkeeping accepted." if accepted else "Event bookkeeping rejected: lease no longer owned.",
                                   event="worker.outcome_accepted" if accepted else "worker.outcome_rejected", transition="retry_bookkeeping")
        return accepted

    async def _apply_context(
        self,
        session: Any,
        event: ClaimedDomainEvent,
        operation: str,
    ) -> None:
        await apply_worker_lease_context(
            session,
            WorkerLeaseContext(
                worker_kind="event_dispatcher",
                worker_id=self._worker_id,
                organization_id=event.organization_id,
                job_id=str(event.sequence),
                lease_token=event.lease_token,
            ),
            operation=operation,
        )


def _claimed_event(row: Mapping[str, Any]) -> ClaimedDomainEvent:
    return ClaimedDomainEvent(
        organization_id=UUID(str(row["org_id"])),
        sequence=int(row.get("event_sequence", row.get("sequence"))),
        event_id=UUID(str(row["event_id"])),
        attempt=int(row.get("attempt", row.get("attempt_count"))),
        lease_token=UUID(str(row["lease_token"])),
    )
