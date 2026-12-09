"""Product analytics (OpenSpec change add-product-analytics, design D2/D3).

It lives in core because the transaction owner (``app.core.unit_of_work.principal_transaction``)
sends the queue after commit.

Server facts reach PostHog as a small typed catalog of events: one frozen dataclass per event,
holding only internal IDs, enums, numbers and bools, so no email address, name, title, comment
text or file name can be sent by construction. The organization is a PostHog group keyed by its UUID.

Request code never sends directly. It calls ``defer_product_event(session, event)`` inside its
transaction, and ``principal_transaction`` hands the queue to the client only after the commit
succeeds: a rolled-back, failed or replayed command sends nothing. ``posthog-python`` only
enqueues (a background thread uploads), and every call here is guarded, so analytics can never
fail or slow a request. Without ``POSTHOG_API_KEY``, or on a local run (refine-product-analytics
D1), nothing is built and nothing is sent.

Every event also sets one person property, ``kyumi_staff`` (refine-product-analytics D3, D5): true
for the accounts in ``KYUMI_STAFF_USER_IDS`` and for ``kyumi-system``, false for everyone else, so a
chart can show customers only. The CAD worker's ``cad_import_finished`` is the one event captured
directly, after the worker's own accepted write (D11).
"""

from __future__ import annotations

import asyncio
import math
from dataclasses import dataclass, fields
from datetime import date, datetime
from typing import Any, ClassVar, Literal
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.constants import ErrorCode
from app.core.observability import OperationalLogger

logger = OperationalLogger(__name__)

# The person every system event (the account-review reminder, an import nobody is known to have
# asked for) is attributed to. It is tagged as staff, so the customers-only filter hides it.
SYSTEM_DISTINCT_ID = "kyumi-system"
STAFF_PROPERTY = "kyumi_staff"
ORGANIZATION_GROUP = "organization"
_SESSION_QUEUE = "kyumi.product_events"
_BYTES_PER_MB = 1024 * 1024  # the unit the app shows ("50.0 MB")

Severity = Literal["critical", "major", "minor", "unset"]
IssueType = Literal["question", "finding", "blocker", "note"]

_SEVERITY_LABELS: dict[str, Severity] = {"crit": "critical", "maj": "major", "min": "minor"}


def severity_label(value: str | None) -> Severity:
    """The catalog's severity for a thread's stored ``crit|maj|min`` (or none)."""

    return _SEVERITY_LABELS.get(value or "", "unset")


# Extensions sent as they are. Anything else is ``other``: an ``other`` upload may carry any
# extension a person typed, and that must not leave Kyumi as text.
_KNOWN_FILE_TYPES = frozenset({
    # 3D models (the model slot takes step, stp, iges, igs, stl, glb)
    "step", "stp", "iges", "igs", "stl", "glb", "gltf", "obj", "3mf", "x_t", "x_b",
    "sldprt", "sldasm", "slddrw", "ipt", "iam", "idw", "catpart", "catproduct", "prt", "asm",
    "f3d", "3dm", "jt", "par", "psm",
    # Drawings and images
    "pdf", "dwg", "dxf", "png", "jpg", "jpeg", "gif", "svg", "webp", "tif", "tiff", "bmp", "heic",
    # Documents and data
    "doc", "docx", "xls", "xlsx", "csv", "ppt", "pptx", "txt", "md", "rtf", "json", "xml", "zip",
})


def file_type_label(file_name: str) -> str:
    """Lower-case extension of a file name when it is a known type, else ``other``."""

    _, dot, extension = file_name.rpartition(".")
    extension = extension.lower()
    return extension if dot and extension in _KNOWN_FILE_TYPES else "other"


def megabytes(size_bytes: int) -> float:
    """Megabytes rounded down to 0.1, so a size reads 50.0 only once it has reached 50 MB and
    the size alert's "at or over, and under before" test crosses where the bytes do."""

    return math.floor(size_bytes * 10 / _BYTES_PER_MB) / 10


def whole_seconds(start: datetime, end: datetime) -> int:
    """The whole seconds from ``start`` to ``end``, never below 0."""

    return max(0, int((end - start).total_seconds()))


_ERROR_CODES = frozenset(code.value for code in ErrorCode)


def error_code_label(code: str | None) -> str:
    """A failure's code when it is one of the backend's own ``ErrorCode`` values, else ``other``:
    never a message, and never text taken from a file."""

    return code if code in _ERROR_CODES else "other"


@dataclass(frozen=True)
class ProductEvent:
    """One catalog event. Subclasses add only ID, enum, number and bool fields; a field that is
    None is left out of the event (a property that is absent when unknown)."""

    name: ClassVar[str]

    org_id: UUID
    actor_user_id: UUID | None

    @property
    def distinct_id(self) -> str:
        return str(self.actor_user_id) if self.actor_user_id else SYSTEM_DISTINCT_ID

    def properties(self) -> dict[str, Any]:
        return {
            field.name: _wire(value)
            for field in fields(self)
            if field.name not in {"org_id", "actor_user_id"}
            and (value := getattr(self, field.name)) is not None
        }


def _wire(value: object) -> object:
    if isinstance(value, (UUID, date)):
        return str(value)
    return value


@dataclass(frozen=True)
class ProjectCreated(ProductEvent):
    name: ClassVar[str] = "project_created"
    project_id: UUID


@dataclass(frozen=True)
class FileUploaded(ProductEvent):
    name: ClassVar[str] = "file_uploaded"
    project_id: UUID
    kind: Literal["initial", "revision"]
    # `new_project` for the new-project wizard and an import, `project` for every other upload
    # (refine-product-analytics D6).
    source: Literal["new_project", "project"]
    file_type: str
    file_mb: float
    project_file_count: int
    project_mb: float
    project_mb_before: float


@dataclass(frozen=True)
class IssueRaised(ProductEvent):
    name: ClassVar[str] = "issue_raised"
    project_id: UUID
    issue_id: UUID
    issue_type: IssueType
    severity: Severity


@dataclass(frozen=True)
class IssueClosed(ProductEvent):
    name: ClassVar[str] = "issue_closed"
    project_id: UUID
    issue_id: UUID
    issue_type: IssueType
    severity: Severity
    open_seconds: int
    was_reopened: bool


@dataclass(frozen=True)
class IssueReopened(ProductEvent):
    name: ClassVar[str] = "issue_reopened"
    project_id: UUID
    issue_id: UUID
    issue_type: IssueType
    severity: Severity


@dataclass(frozen=True)
class CommentAdded(ProductEvent):
    name: ClassVar[str] = "comment_added"
    project_id: UUID
    issue_id: UUID


@dataclass(frozen=True)
class OrgInviteSent(ProductEvent):
    name: ClassVar[str] = "org_invite_sent"
    role_key: str
    resend: bool


@dataclass(frozen=True)
class OrgMemberJoined(ProductEvent):
    name: ClassVar[str] = "org_member_joined"
    role_key: str


@dataclass(frozen=True)
class ReportCreated(ProductEvent):
    name: ClassVar[str] = "report_created"
    project_id: UUID
    report_type: Literal["fai", "timeline"]


@dataclass(frozen=True)
class AccountReviewDue(ProductEvent):
    """Sent by the reminder as ``kyumi-system``; the organization name is staff-facing."""

    name: ClassVar[str] = "account_review_due"
    org_name: str
    review_date: date
    days_until: int


# The up-rev approval loop (refine-product-analytics D7). `request_id` is the ask's id, and
# `seconds_since_sent` runs from the ask being sent to the event's decision.


@dataclass(frozen=True)
class RevisionSentForApproval(ProductEvent):
    """An up-rev sent to one or more approvers; `resend` when the draft's last ask was sent back."""

    name: ClassVar[str] = "revision_sent_for_approval"
    project_id: UUID
    request_id: UUID
    approver_count: int
    resend: bool


@dataclass(frozen=True)
class RevisionApproved(ProductEvent):
    """One approver's approval; `final` when it releases the revision."""

    name: ClassVar[str] = "revision_approved"
    project_id: UUID
    request_id: UUID
    final: bool
    seconds_since_sent: int


@dataclass(frozen=True)
class RevisionSentBack(ProductEvent):
    name: ClassVar[str] = "revision_sent_back"
    project_id: UUID
    request_id: UUID
    cause: Literal["approver", "member_removed"]
    seconds_since_sent: int


@dataclass(frozen=True)
class RevisionWithdrawn(ProductEvent):
    """Attributed to whoever withdrew it; `by_sender` when that person sent the ask."""

    name: ClassVar[str] = "revision_withdrawn"
    project_id: UUID
    request_id: UUID
    by_sender: bool
    seconds_since_sent: int


@dataclass(frozen=True)
class RevisionReleased(ProductEvent):
    """By the last approval, or at once with no approvers (`approver_count` 0, 0 seconds)."""

    name: ClassVar[str] = "revision_released"
    project_id: UUID
    request_id: UUID
    revision_number: int
    approver_count: int
    seconds_since_sent: int


@dataclass(frozen=True)
class OrganizationCreated(ProductEvent):
    """Only the organization (refine-product-analytics D8)."""

    name: ClassVar[str] = "organization_created"


@dataclass(frozen=True)
class ProjectArchived(ProductEvent):
    name: ClassVar[str] = "project_archived"
    project_id: UUID


@dataclass(frozen=True)
class ProjectRestored(ProductEvent):
    name: ClassVar[str] = "project_restored"
    project_id: UUID


@dataclass(frozen=True)
class PlanLimitReached(ProductEvent):
    """A project creation that left the organization at its plan's limit (D10). Keys come from
    the policy registry."""

    name: ClassVar[str] = "plan_limit_reached"
    limit_key: str
    limit: int
    plan_key: str


@dataclass(frozen=True)
class CadImportFinished(ProductEvent):
    """A CAD import's final outcome, sent by the worker after its accepted write (D11).
    `wait_seconds` is absent when the post-claim read failed, `error_code` unless it failed."""

    name: ClassVar[str] = "cad_import_finished"
    project_id: UUID
    file_version_id: UUID
    outcome: Literal["ready", "failed"]
    job_kind: Literal["first", "rebuild"]
    file_type: str
    seconds: int
    wait_seconds: int | None
    attempt: int
    error_code: str | None

    def __post_init__(self) -> None:
        # The privacy rule is the type's own: whatever a caller passes, only one of the backend's
        # `ErrorCode` values, else `other`, can leave Kyumi (never a message or text from a file).
        if self.error_code is not None:
            object.__setattr__(self, "error_code", error_code_label(self.error_code))


class ProductAnalytics:
    """Sends catalog events through an optional posthog client; ``None`` means off."""

    def __init__(self, client: Any | None = None, staff_user_ids: frozenset[UUID] = frozenset()) -> None:
        self._client = client
        self._staff_user_ids = staff_user_ids

    @property
    def enabled(self) -> bool:
        return self._client is not None

    def _is_staff(self, actor_user_id: UUID | None) -> bool:
        """`kyumi-system` is staff; a person is staff while listed. Setting false for everyone
        else keeps it right once someone leaves the list. An id given as text compares as its
        UUID; one that is not a UUID is not staff."""

        if actor_user_id is None:
            return True
        try:
            return UUID(str(actor_user_id)) in self._staff_user_ids
        except ValueError:
            return False

    def capture(self, event: ProductEvent) -> None:
        if self._client is None:
            return
        try:
            self._client.capture(
                event.name,
                distinct_id=event.distinct_id,
                # `$set` inside the capture tags the person without an event of its own.
                properties={
                    **event.properties(),
                    "$set": {STAFF_PROPERTY: self._is_staff(event.actor_user_id)},
                },
                groups={ORGANIZATION_GROUP: str(event.org_id)},
            )
        except Exception as error:  # analytics must never fail the caller
            logger.warning(
                "Product event was not queued.",
                event="product_analytics.capture_failed",
                product_event=event.name,
                error=error,
            )

    def capture_many(self, events: list[ProductEvent]) -> None:
        for event in events:
            self.capture(event)

    def identify_organization(self, org_id: UUID, name: str) -> None:
        """Set the organization group's name (used by the reminder; the browser sets it too)."""

        if self._client is None:
            return
        try:
            self._client.group_identify(
                ORGANIZATION_GROUP,
                str(org_id),
                {"name": name},
                distinct_id=SYSTEM_DISTINCT_ID,
            )
        except Exception as error:
            logger.warning(
                "Organization group was not queued.",
                event="product_analytics.group_failed",
                error=error,
            )

    def shutdown(self) -> None:
        """Blocking: flush what is queued, giving up after 2.5 s (the sender threads are daemons
        and posthog's own exit hook flushes again, briefly). Call off the event loop."""

        if self._client is None:
            return
        try:
            self._client.flush(timeout_seconds=2.5)
        except Exception as error:
            logger.warning(
                "Product analytics did not shut down cleanly.",
                event="product_analytics.shutdown_failed",
                error=error,
            )


def build_product_analytics(settings: Settings) -> ProductAnalytics:
    # No key, or a local run (no app URL, or one on a local host) without POSTHOG_ALLOW_LOCAL,
    # builds no client (refine-product-analytics D1; `Settings.product_analytics_enabled`).
    if not settings.product_analytics_enabled:
        return ProductAnalytics()
    from posthog import Posthog  # only a configured process starts the client's threads

    return ProductAnalytics(
        Posthog(
            settings.posthog_api_key,
            host=settings.posthog_host,
            timeout=3,
            max_retries=1,
            disable_geoip=True,
        ),
        staff_user_ids=settings.staff_user_ids,
    )


_analytics: ProductAnalytics | None = None


def get_product_analytics() -> ProductAnalytics:
    global _analytics
    if _analytics is None:
        from app.core.config import get_settings

        _analytics = build_product_analytics(get_settings())
    return _analytics


async def shutdown_product_analytics(deadline_seconds: float = 3.0) -> None:
    """Flush queued events at process shutdown, off the event loop and within a deadline, so a
    PostHog outage during a deploy cannot hold the drain. Builds nothing if nothing was sent."""

    analytics = _analytics
    if analytics is None or not analytics.enabled:
        return
    try:
        await asyncio.wait_for(asyncio.to_thread(analytics.shutdown), deadline_seconds)
    except TimeoutError:
        logger.warning(
            "Product analytics flush ran past its shutdown deadline.",
            event="product_analytics.shutdown_timeout",
        )


def configure_product_analytics(analytics: ProductAnalytics | None) -> None:
    """Replace the process-wide instance (tests); ``None`` rebuilds it from settings on next use."""

    global _analytics
    _analytics = analytics


def defer_product_event(session: AsyncSession, event: ProductEvent) -> None:
    """Queue an event on this transaction's session; it is sent only if the transaction commits."""

    session.info.setdefault(_SESSION_QUEUE, []).append(event)


def send_deferred_product_events(session: AsyncSession) -> None:
    """Hand a committed transaction's queued events to the client. Never raises: the commit has
    already happened, so a failure here must not turn a successful command into an error."""

    events = session.info.pop(_SESSION_QUEUE, None)
    if not events:
        return
    try:
        get_product_analytics().capture_many(events)
    except Exception as error:
        logger.warning(
            "Product events were not sent.",
            event="product_analytics.send_failed",
            error=error,
        )
