"""The Queue read (30-queue B1, B2; contract section 4.5; R19, R56, R97,
R145, R241).

Mentions left the Queue for the Inbox (activity-inbox D7). For one release the
read still answers the retired Mentions tab, always empty and counted 0, so an
app tab loaded before the Inbox keeps reading its Queue until it reloads; the
next release removes it."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.core.config import get_settings
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import principal_transaction
from app.repositories.queue import (
    QueueCursorCodec,
    QueueCursorError,
    QueueKey,
    queue_badge,
    queue_counts,
    queue_page,
)
from app.schemas.queue import QueueProjectionV1, QueueTab, QueueTabName

QUEUE_TABS: tuple[QueueTab, ...] = ("waiting_on_me", "i_asked_for")
# The retired tab: accepted and answered empty, counted 0, never read.
RETIRED_TAB: QueueTabName = "mentions"
# A read that lost to a concurrent write: serialization, deadlock, a lock wait.
_RACE_SQLSTATES = frozenset({"40001", "40P01", "55P03"})


def _invalid_cursor(reason: str) -> VersionedApiError:
    return VersionedApiError(
        422, "validation_error", "The queue cursor is invalid.", details={"reason": reason}
    )


def _unavailable() -> VersionedApiError:
    return VersionedApiError(503, "queue_unavailable", "The queue is unavailable. Try again.")


class QueueService:
    def __init__(self, database: RuntimeDatabase, *, cursor_secret: str | None = None) -> None:
        self._database = database
        self._cursor_secret = cursor_secret

    def _codec(self) -> QueueCursorCodec:
        secret = self._cursor_secret if self._cursor_secret is not None else get_settings().event_cursor_secret
        if len(secret) < 32:
            # The deployment's root secret signs the cursors (as the event
            # stream's); without it the Queue cannot page.
            raise _unavailable()
        return QueueCursorCodec(secret)

    async def read(
        self,
        principal: InteractiveUserPrincipal,
        *,
        tab: QueueTabName | None = None,
        cursor: str | None = None,
        limit: int = 50,
    ) -> QueueProjectionV1:
        """The caller's Queue in the active org: the counts, and each tab's
        first page, or only the named tab's page after `cursor`. `limit` 0 is
        the badge's read: `count` alone, in one statement."""

        organization_id = _active_org(principal)
        if cursor is not None and tab is None:
            raise _invalid_cursor("cursor_needs_tab")
        # The tabs this read pages: every tab, or the one named. The retired
        # tab pages none, so a cursor named with it is never read or refused:
        # its page never had a next one.
        reading = QUEUE_TABS if tab is None else tuple(name for name in QUEUE_TABS if name == tab)
        after: QueueKey | None = None
        if cursor is not None and reading:
            (named,) = reading
            try:
                after = self._codec().decode(
                    cursor, tab=named, user_id=principal.user_id, org_id=organization_id
                )
            except QueueCursorError as error:
                raise _invalid_cursor(error.reason) from None

        async def operation(session: AsyncSession) -> dict[str, Any]:
            if (getattr(session, "info", None) or {}).get("kyumi.project_guest"):
                # Guests do not participate in org assignments. In particular,
                # a former member's old queue must not expose unshared projects.
                return {
                    "count": 0,
                    "counts": None if limit == 0 else {name: 0 for name in (*QUEUE_TABS, RETIRED_TAB)},
                    **{name: {"rows": [], "next_cursor": None} if limit and tab in (None, name) else None
                       for name in (*QUEUE_TABS, RETIRED_TAB)},
                }
            if limit == 0:
                return {
                    "count": await queue_badge(
                        session, organization_id=organization_id, user_id=principal.user_id
                    ),
                    "counts": None,
                    **{name: None for name in QUEUE_TABS},
                    RETIRED_TAB: None,
                }
            counts = await queue_counts(
                session, organization_id=organization_id, user_id=principal.user_id
            )
            pages: dict[str, Any] = {name: None for name in QUEUE_TABS}
            pages[RETIRED_TAB] = (
                {"rows": [], "next_cursor": None} if tab in (None, RETIRED_TAB) else None
            )
            for name in reading:
                rows, last = await queue_page(
                    session,
                    organization_id=organization_id,
                    user_id=principal.user_id,
                    tab=name,
                    after=after,
                    limit=limit,
                )
                pages[name] = {
                    "rows": rows,
                    "next_cursor": (
                        self._codec().encode(
                            tab=name, user_id=principal.user_id, org_id=organization_id, key=last
                        )
                        if last is not None
                        else None
                    ),
                }
            return {
                "count": counts["waiting_on_me"],
                "counts": {**counts, RETIRED_TAB: 0},
                **pages,
            }

        return QueueProjectionV1.model_validate(await self._run(principal, operation))

    async def _run(self, principal: InteractiveUserPrincipal, operation: Any) -> Any:
        """Database failures answer as the other families' do (the fix card,
        item 4): a read that lost a race is a coded 409 to retry; a timeout or
        a sick database the 503."""

        try:
            async with principal_transaction(self._database, principal) as session:
                return await operation(session)
        except VersionedApiError:
            raise
        except RuntimeDatabaseError as error:
            raise _unavailable() from error
        except DBAPIError as error:
            if getattr(getattr(error, "orig", None), "sqlstate", None) in _RACE_SQLSTATES:
                raise VersionedApiError(
                    409, "queue_conflict", "The queue changed while it was read. Try again."
                ) from error
            raise _unavailable() from error


def _active_org(principal: InteractiveUserPrincipal) -> UUID:
    if principal.requested_org_id is None:
        raise VersionedApiError(
            403,
            "ORG_CONTEXT_NOT_AVAILABLE",
            "That organization is not available to this account.",
        )
    return principal.requested_org_id
