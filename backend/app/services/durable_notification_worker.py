"""The notification worker (OpenSpec change email-notifications).

Runs in the API process beside the report worker, as the `notification_worker` login. That role
has no table grants: it claims due broadcast and Issue deliveries through the private lease
functions of 20261014120000_email_notifications, which return everything needed to decide and
render, and records each outcome through the matching finish function. Every decision is made
here: a delivery is dropped when the account is not deliverable, the person left the organization,
the Issue is archived or the person's email choice is now off for every reason (in-app choices never
count here); it is retried with backoff after a temporary failure and given up after
NOTIFICATION_WORKER_MAX_ATTEMPTS or a permanent refusal.
"""

from __future__ import annotations

import asyncio
import socket
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from functools import lru_cache, partial
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import text

from app.core.config import Settings
from app.core.observability import OperationalLogger, observe_task_failure, operational_context
from app.core.runtime_database import RuntimeDatabase
from app.services.mailer import SmtpConnection, connection_lost, failure_code, refused_permanently
from app.services.notification_email import (
    IssueReason,
    NotificationEmailContext,
    broadcast_message,
    issue_message,
    smtp_settings,
)
from app.services.notification_preferences import organization_subscribed, row_channel
from app.services.notification_topics import Channel, Scope, Trigger, get_topic

logger = OperationalLogger(__name__)

RETENTION_DAYS = 90
PURGE_EVERY_ROUNDS = 360
MAX_BACKOFF_SECONDS = 3600

_CLAIM_BROADCASTS = text(
    "select * from private.claim_email_broadcast_deliveries(:worker_id, cast(:lease as uuid), :lease_seconds, :batch_size)"
)
_FINISH_BROADCAST = text(
    """
    select private.finish_email_broadcast_delivery(
      cast(:broadcast_id as uuid), cast(:user_id as uuid), :worker_id, cast(:lease as uuid),
      :outcome, :error_code, :retry_seconds
    )
    """
)
_CLAIM_ISSUES = text(
    "select * from private.claim_notification_deliveries(:worker_id, cast(:lease as uuid), :lease_seconds, :batch_size)"
)
_FINISH_ISSUE = text(
    """
    select private.finish_notification_delivery(
      cast(:delivery_id as uuid), :worker_id, cast(:lease as uuid), :outcome, :error_code, :retry_seconds
    )
    """
)
_PURGE = text("select private.purge_finished_notification_deliveries(:days, :batch_size)")


@dataclass(frozen=True)
class Outcome:
    outcome: str  # sent, dropped, failed or retry
    error_code: str | None = None
    retry_seconds: int | None = None


def backoff_seconds(attempt: int) -> int:
    return min(MAX_BACKOFF_SECONDS, 60 * 2 ** max(0, attempt - 1))


def failed_send(error: BaseException, attempt: int, max_attempts: int) -> Outcome:
    code = failure_code(error)
    if refused_permanently(error) or attempt >= max_attempts:
        return Outcome("failed", code)
    return Outcome("retry", code, backoff_seconds(attempt))


def subscribed_reasons(row: Mapping[str, Any]) -> list[IssueReason]:
    """The reasons whose topic is still on by email for this person in this project, in order, once
    each. The claim returns email choices only; a choice on another channel is ignored all the same."""
    stored = {
        (str(item.get("topic")), item.get("project_id")): bool(item.get("subscribed"))
        for item in (row.get("preferences") or [])
        if isinstance(item, Mapping) and row_channel(item) == Channel.EMAIL
    }
    kept: list[IssueReason] = []
    seen: set[tuple[str, str]] = set()
    for item in row.get("reasons") or []:
        if not isinstance(item, Mapping):
            continue
        topic = get_topic(str(item.get("topic")))
        kind = str(item.get("kind") or "")
        if topic is None or topic.scope is not Scope.ORGANIZATION or (topic.name, kind) in seen:
            continue
        organization = stored.get((topic.name, None))
        project = stored.get((topic.name, str(row["project_id"])))
        if organization_subscribed(topic, organization, project, channel=Channel.EMAIL):
            seen.add((topic.name, kind))
            kept.append(IssueReason(topic=topic.name, kind=kind, actor_name=str(item.get("actor_name") or "Someone")))
    return kept


class DurableNotificationWorker:
    def __init__(
        self,
        database: RuntimeDatabase,
        settings: Settings,
        *,
        connection_factory: Callable[[], SmtpConnection] | None = None,
    ) -> None:
        self._database = database
        self._settings = settings
        self._context = NotificationEmailContext.from_settings(settings)
        self._connection_factory = connection_factory or (lambda: SmtpConnection(smtp_settings(settings)))
        self._worker_id = f"notification-{socket.gethostname()[:80]}-{uuid4().hex[:8]}"
        self._stop = asyncio.Event()
        self._wake = asyncio.Event()
        self._loop_task: asyncio.Task[None] | None = None
        self._rounds = 0
        self._logger = logger.bind(worker_kind="notification", worker_id=self._worker_id)

    def start(self) -> None:
        with operational_context(inherit=False, **self._logger.extra):
            if not self._database.enabled or self._loop_task is not None:
                return
            self._stop.clear()
            self._loop_task = asyncio.create_task(self._run_loop(), name="durable-notification-worker")
            self._loop_task.add_done_callback(partial(observe_task_failure, logger=self._logger, event="worker.loop_escaped"))
            self._logger.info("Worker started.", event="worker.started")

    def notify(self) -> None:
        self._wake.set()

    async def stop(self) -> None:
        task = self._loop_task
        if task is None:
            return
        self._stop.set()
        self._wake.set()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        self._loop_task = None
        self._logger.info("Worker stopped.", event="worker.stopped")

    async def _run_loop(self) -> None:
        with operational_context(inherit=False, **self._logger.extra):
            while not self._stop.is_set():
                try:
                    handled = await self.run_once()
                except asyncio.CancelledError:
                    raise
                except Exception as error:
                    self._logger.error("Notification round failed.", event="notification.round_failed", error=error)
                    handled = 0
                if handled:
                    continue
                self._wake.clear()
                try:
                    await asyncio.wait_for(self._wake.wait(), timeout=self._settings.notification_worker_poll_seconds)
                except TimeoutError:
                    pass

    async def run_once(self) -> int:
        """One round: a batch of each kind, and now and then the purge. Returns how many were handled."""
        handled = await self._broadcast_round() + await self._issue_round()
        self._rounds += 1
        if self._rounds % PURGE_EVERY_ROUNDS == 0:
            await self._execute(_PURGE, {"days": RETENTION_DAYS, "batch_size": 1000})
        return handled

    async def _execute(self, statement: Any, params: dict[str, Any]) -> list[Mapping[str, Any]]:
        async with self._database.session() as session, session.begin():
            return [dict(row) for row in (await session.execute(statement, params)).mappings().all()]

    def _claim_params(self, lease: UUID) -> dict[str, Any]:
        return {
            "worker_id": self._worker_id,
            "lease": str(lease),
            "lease_seconds": self._settings.notification_worker_lease_seconds,
            "batch_size": self._settings.notification_worker_batch_size,
        }

    async def _send_all(self, items: list[tuple[Mapping[str, Any], Any]], finish: Callable[..., Any]) -> None:
        """Send each prepared message; a lost connection defers the rest of the batch."""
        connection = self._connection_factory()
        try:
            for index, (row, message) in enumerate(items):
                try:
                    await asyncio.to_thread(connection.send, message)
                except OSError as error:
                    await finish(row, failed_send(error, int(row["attempt"]), self._settings.notification_worker_max_attempts))
                    if connection_lost(error):
                        for later, _ in items[index + 1:]:
                            await finish(later, Outcome("retry", "smtp_deferred", backoff_seconds(1)))
                        return
                else:
                    await finish(row, Outcome("sent"))
        finally:
            await asyncio.to_thread(connection.close)

    # -- broadcasts ---------------------------------------------------------------------------

    async def _broadcast_round(self) -> int:
        lease = uuid4()
        rows = await self._execute(_CLAIM_BROADCASTS, self._claim_params(lease))
        if not rows:
            return 0

        async def finish(row: Mapping[str, Any], outcome: Outcome) -> None:
            await self._execute(_FINISH_BROADCAST, {
                "broadcast_id": str(row["broadcast_id"]),
                "user_id": str(row["user_id"]),
                "worker_id": self._worker_id,
                "lease": str(lease),
                "outcome": outcome.outcome,
                "error_code": outcome.error_code,
                "retry_seconds": outcome.retry_seconds,
            })

        sendable = []
        for row in rows:
            topic = get_topic(str(row["topic"]))
            if topic is None or topic.trigger is not Trigger.MANUAL or topic.scope is not Scope.USER:
                await finish(row, Outcome("dropped", "unknown_topic"))
            elif not row["deliverable"] or not row["email"]:
                await finish(row, Outcome("dropped", "undeliverable"))
            elif topic.unsubscribable and row["subscribed"] is False:
                await finish(row, Outcome("dropped", "unsubscribed"))
            else:
                sendable.append((row, broadcast_message(
                    self._context,
                    topic=topic,
                    to=str(row["email"]),
                    user_id=UUID(str(row["user_id"])),
                    subject=str(row["subject"]),
                    html_body=str(row["html_body"]),
                    text_body=str(row["text_body"]),
                )))
        if sendable:
            await self._send_all(sendable, finish)
        return len(rows)

    # -- Issue email -------------------------------------------------------------------------

    async def _issue_round(self) -> int:
        lease = uuid4()
        rows = await self._execute(_CLAIM_ISSUES, self._claim_params(lease))
        if not rows:
            return 0

        async def finish(row: Mapping[str, Any], outcome: Outcome) -> None:
            await self._execute(_FINISH_ISSUE, {
                "delivery_id": str(row["delivery_id"]),
                "worker_id": self._worker_id,
                "lease": str(lease),
                "outcome": outcome.outcome,
                "error_code": outcome.error_code,
                "retry_seconds": outcome.retry_seconds,
            })

        sendable = []
        for row in rows:
            reasons = subscribed_reasons(row)
            if not row["deliverable"] or not row["email"]:
                await finish(row, Outcome("dropped", "undeliverable"))
            elif not row["is_member"]:
                await finish(row, Outcome("dropped", "not_a_member"))
            elif row["issue_archived"]:
                await finish(row, Outcome("dropped", "issue_archived"))
            elif not reasons:
                await finish(row, Outcome("dropped", "unsubscribed"))
            else:
                topic = get_topic(reasons[0].topic)
                assert topic is not None
                sendable.append((row, issue_message(
                    self._context,
                    topic=topic,
                    to=str(row["email"]),
                    user_id=UUID(str(row["user_id"])),
                    organization_id=UUID(str(row["org_id"])),
                    project_id=UUID(str(row["project_id"])),
                    project_name=str(row["project_name"]),
                    thread_id=UUID(str(row["thread_id"])),
                    issue_title=str(row["issue_title"]),
                    part_id=UUID(str(row["issue_part_id"])) if row.get("issue_part_id") else None,
                    reasons=reasons,
                )))
        if sendable:
            await self._send_all(sendable, finish)
        return len(rows)


@lru_cache(maxsize=1)
def get_durable_notification_worker() -> DurableNotificationWorker:
    from app.core.config import get_settings
    from app.core.notification_database import get_notification_database

    return DurableNotificationWorker(get_notification_database(), get_settings())
