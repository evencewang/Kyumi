"""Account review reminder (OpenSpec change add-product-analytics, design D6).

Kyumi staff set an optional review date on an organization (`organization_plan_facts.review_date`,
in the Supabase Table Editor). Every hour this loop claims the organizations whose review date is
between today and today plus ``ACCOUNT_REVIEW_ALERT_DAYS`` (UTC) and not yet reminded, through the
notification worker's login and `private.claim_due_account_reviews`, and sends one
`account_review_due` product event for each; PostHog turns it into a Slack message.

The claim marks each row in its own committed transaction before anything is sent, so several API
tasks never send the same reminder twice. A process that dies between the commit and the send
loses that reminder (at most once); staff re-arm it by clearing `review_alerted_for`.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date
from functools import partial
from uuid import UUID

from sqlalchemy import text

from app.core.config import Settings, get_settings
from app.core.notification_database import get_notification_database
from app.core.observability import OperationalLogger, observe_task_failure, operational_context
from app.core.product_analytics import AccountReviewDue, ProductAnalytics, get_product_analytics
from app.core.runtime_database import RuntimeDatabase

logger = OperationalLogger(__name__)

CHECK_SECONDS = 3600
BATCH_SIZE = 100

_CLAIM = text(
    "select org_id, org_name, review_date, days_until "
    "from private.claim_due_account_reviews(:days, :batch)"
)


@dataclass(frozen=True)
class DueReview:
    org_id: UUID
    org_name: str
    review_date: date
    days_until: int


class AccountReviewReminder:
    def __init__(
        self,
        database: RuntimeDatabase,
        settings: Settings,
        *,
        analytics: Callable[[], ProductAnalytics] = get_product_analytics,
        check_seconds: float = CHECK_SECONDS,
    ) -> None:
        self._database = database
        self._days = settings.account_review_alert_days
        self._analytics = analytics
        self._check_seconds = check_seconds
        self._stop = asyncio.Event()
        self._loop_task: asyncio.Task[None] | None = None
        self._logger = logger.bind(worker_kind="account_review_reminder")

    def start(self) -> None:
        with operational_context(inherit=False, **self._logger.extra):
            if not self._database.enabled or self._loop_task is not None:
                return
            self._stop.clear()
            self._loop_task = asyncio.create_task(self._run_loop(), name="account-review-reminder")
            self._loop_task.add_done_callback(
                partial(observe_task_failure, logger=self._logger, event="worker.loop_escaped")
            )
            self._logger.info("Worker started.", event="worker.started")

    async def stop(self) -> None:
        task = self._loop_task
        if task is None:
            return
        self._stop.set()
        # A round in progress may finish (its claim is already committed, so its sends must go);
        # the wait between rounds ends at once on the stop event.
        done, _ = await asyncio.wait({task}, timeout=5)
        if not done:
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        self._loop_task = None
        self._logger.info("Worker stopped.", event="worker.stopped")

    async def _run_loop(self) -> None:
        with operational_context(inherit=False, **self._logger.extra):
            while not self._stop.is_set():
                try:
                    await self.run_once()
                except asyncio.CancelledError:
                    raise
                except Exception as error:
                    self._logger.error(
                        "Account review round failed.",
                        event="account_review.round_failed",
                        error=error,
                    )
                try:
                    await asyncio.wait_for(self._stop.wait(), timeout=self._check_seconds)
                except TimeoutError:
                    pass

    async def run_once(self) -> int:
        """Claim and send every due reminder, a batch at a time. Returns how many were sent."""

        sent = 0
        while True:
            due = await self._claim()
            for review in due:
                self._send(review)
            sent += len(due)
            if len(due) < BATCH_SIZE:
                return sent

    async def _claim(self) -> list[DueReview]:
        # Committed before anything is sent: the mark, not the send, is what stops a repeat.
        async with self._database.session() as session, session.begin():
            rows = (await session.execute(_CLAIM, {"days": self._days, "batch": BATCH_SIZE})).all()
        due = [
            DueReview(
                org_id=row.org_id,
                org_name=row.org_name,
                review_date=row.review_date,
                days_until=row.days_until,
            )
            for row in rows
        ]
        if due:
            self._logger.info(
                "Account reviews claimed.",
                event="account_review.claimed",
                count=len(due),
                org_ids=",".join(str(review.org_id) for review in due),
            )
        return due

    def _send(self, review: DueReview) -> None:
        analytics = self._analytics()
        analytics.identify_organization(review.org_id, review.org_name)
        analytics.capture(
            AccountReviewDue(
                org_id=review.org_id,
                actor_user_id=None,
                org_name=review.org_name,
                review_date=review.review_date,
                days_until=review.days_until,
            )
        )


def get_account_review_reminder() -> AccountReviewReminder:
    return AccountReviewReminder(get_notification_database(), get_settings())
