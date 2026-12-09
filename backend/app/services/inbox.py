"""The Inbox: a person's own items in the active organization, and their read state (OpenSpec
change activity-inbox, design D6; spec activity-inbox).

Who may see what is decided here, by the policy engine, never by the database: every read and
every write first finds the projects of the organization the caller may read Issues in (the event
stream's rule, `domain_events._permitted_project_scopes`: a project the engine allows `project.read`
on whose capabilities hold `threads.read`), and the repository serves only items on those
(`repositories/inbox._VISIBLE`). An item outside them, anyone else's, or a read one past retention
answers 404 as a missing one does. Archived Issues and projects keep their items (decision Q1).

Marking changes read state only, so no receipt is kept (the `POST /me/reads` precedent): marking
twice is harmless and reports once. A `mentioned` item and its mention are read and unread together
("Clearing a mention and reading its `mentioned` item SHALL always change both"). Each change
reports `inbox.changed.v1` to the caller alone (`inbox_events`): on their aggregate for the Issue
for one item, on their own aggregate in the organization for mark-all-read. A mention is not a
Queue row (design D7), so clearing or unclearing one here tells no Queue.

Lock order, as an Issue read and a mention clear take it (`collaboration_catalog._inbox_lock`):
the Issue's row `for share`, the caller's `inbox:{user}:{thread}` advisory lock, the caller's
mention rows, their items. Mark-all-read first takes `inbox-read-all:{org}:{user}`, so one person's
mark-alls run one at a time on their aggregate, then each Issue's row and each Issue's lock in id
order before any mention or item row. The Issue's row is what keeps an Issue command, which holds
it `for update` and whose cascades lock mention rows and items in no order of ours, from
interleaving with those row locks.

Mark-all-read is bounded: one call reads the items on at most `READ_ALL_ISSUES` Issues, those with
the newest items, and answers `more` when some are left, for the app to send it again. Each Issue
it reads holds a row lock and an advisory lock until commit; advisory locks live in the server's
shared lock table, so an unbounded call by a person with unread items on thousands of Issues would
fill it ("out of shared memory", 53200) for every session and block Issue commands on all of those
Issues meanwhile. A 53200 that still happens is another session's doing and answers the retryable
503.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Any, TypeVar
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.exc import DBAPIError, NoResultFound
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.core.config import get_settings
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.repositories.inbox import (
    InboxCursorCodec,
    InboxCursorError,
    InboxKey,
    advisory_lock,
    inbox_page,
    inbox_unread_count,
    lock_items,
    lock_mentions,
    lock_threads,
    own_item,
    read_all_candidates,
    set_items_read,
    set_mentions_cleared,
)
from app.repositories.organization_project import OrganizationProjectRepository
from app.repositories.project_catalog import ProjectCatalogRepository
from app.schemas.inbox import (
    InboxFilter,
    InboxItemStateV1,
    InboxPageV1,
    InboxReadAllCommand,
    InboxReadAllV1,
)
from app.services.collaboration_catalog import _inbox_lock
from app.services.inbox_events import append_inbox_changed

T = TypeVar("T")

# A change that lost to a concurrent one: serialization, deadlock, a lock wait, a duplicate.
_RACE_SQLSTATES = frozenset({"40001", "40P01", "55P03", "23505"})
# The project capability an Inbox item needs (its Issue's read).
_READ_ISSUES = "threads.read"
# The most Issues one mark-all-read reads: each holds a row lock and an advisory lock or two until
# commit (see the module's docstring).
READ_ALL_ISSUES = 100


def _not_found() -> VersionedApiError:
    return VersionedApiError(404, "resource_not_found", "Resource not found.")


def _invalid_cursor(reason: str) -> VersionedApiError:
    return VersionedApiError(422, "validation_error", "The inbox cursor is invalid.", details={"reason": reason})


def _unavailable() -> VersionedApiError:
    return VersionedApiError(503, "inbox_unavailable", "The inbox is unavailable. Try again.")


def _read_all_lock(organization_id: UUID, user_id: UUID) -> str:
    """One person's mark-alls in one organization, one at a time: each appends to the person's
    own Inbox aggregate there (`inbox_events`)."""

    return f"inbox-read-all:{organization_id}:{user_id}"


class InboxService:
    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        cursor_secret: str | None = None,
        catalog: ProjectCatalogRepository | None = None,
        organization_projects: OrganizationProjectRepository | None = None,
        read_all_issues: int = READ_ALL_ISSUES,
    ) -> None:
        if read_all_issues < 1:
            raise ValueError("A mark-all-read reads at least one Issue.")
        self._database = database
        self._cursor_secret = cursor_secret
        self._read_all_issues = read_all_issues
        self._catalog = catalog or ProjectCatalogRepository()
        self._organization_projects = organization_projects or OrganizationProjectRepository()

    def _codec(self) -> InboxCursorCodec:
        secret = self._cursor_secret if self._cursor_secret is not None else get_settings().event_cursor_secret
        if len(secret) < 32:
            # The deployment's root secret signs the cursors (as the Queue's); without it the
            # Inbox cannot page.
            raise _unavailable()
        return InboxCursorCodec(secret)

    @staticmethod
    def _refuse_api_keys(principal: InteractiveUserPrincipal) -> None:
        # The routes never take a key (`require_supabase_user` answers 401 first); this keeps the
        # service closed to one whatever calls it.
        if principal.credential is not None:
            raise VersionedApiError(403, "API_KEY_NOT_ALLOWED", "The Inbox is not available to API keys.")

    async def _readable(self, session: AsyncSession, principal: InteractiveUserPrincipal) -> list[UUID]:
        """The organization's projects the caller may read Issues in right now: the visible
        projects' facts loaded set-wise and evaluated by the engine, once per request."""

        project_ids = [
            project.id
            for project in (
                await session.execute(self._organization_projects.visible_projects_statement(principal))
            ).scalars()
        ]
        if not project_ids:
            return []
        facts = await self._catalog.load_policy_facts(session, principal, project_ids)
        readable: list[UUID] = []
        for project_id in project_ids:
            capability = self._catalog.project_capability(facts, principal, project_id, "project.read")
            if capability.allowed and _READ_ISSUES in capability.capability_keys:
                readable.append(project_id)
        return sorted(readable)

    async def read(
        self,
        principal: InteractiveUserPrincipal,
        *,
        filter: InboxFilter = "all",
        cursor: str | None = None,
        limit: int = 50,
    ) -> InboxPageV1:
        """The caller's unread count and a page of their items, newest first, after `cursor`;
        `filter` unread lists unread items alone. `limit` 0 is the badge's read: the count alone.
        Read in one snapshot, so the count and the page agree."""

        self._refuse_api_keys(principal)
        organization_id = _active_org(principal)
        after: InboxKey | None = None
        if cursor is not None:
            try:
                after = self._codec().decode(
                    cursor, filter=filter, user_id=principal.user_id, org_id=organization_id
                )
            except InboxCursorError as error:
                raise _invalid_cursor(error.reason) from None
        codec = self._codec() if limit > 0 else None

        async def operation(session: AsyncSession) -> dict[str, Any]:
            readable = await self._readable(session, principal)
            scope = {"organization_id": organization_id, "user_id": principal.user_id, "readable": readable}
            unread = await inbox_unread_count(session, **scope)
            if codec is None:
                return {"unread_count": unread, "items": None, "next_cursor": None}
            items, last = await inbox_page(
                session, **scope, unread_only=filter == "unread", after=after, limit=limit
            )
            return {
                "unread_count": unread,
                "items": items,
                "next_cursor": (
                    codec.encode(filter=filter, user_id=principal.user_id, org_id=organization_id, key=last)
                    if last is not None
                    else None
                ),
            }

        return InboxPageV1.model_validate(await self._run(principal, operation, repeatable_read=True))

    async def mark_item(
        self,
        principal: InteractiveUserPrincipal,
        *,
        item_id: UUID,
        read: bool,
        operation_id: UUID,
    ) -> InboxItemStateV1:
        """Read or unread one of the caller's items, and with a `mentioned` item clear or unclear
        its mention. Answers the item's state and the unread count after; an item the caller
        cannot see is 404."""

        self._refuse_api_keys(principal)
        organization_id = _active_org(principal)
        user_id = principal.user_id

        async def operation(session: AsyncSession) -> InboxItemStateV1:
            readable = await self._readable(session, principal)
            seen = await own_item(
                session, organization_id=organization_id, user_id=user_id, item_id=item_id, readable=readable
            )
            if seen is None:
                raise _not_found()
            await activate_app_request_executor(session)
            threads = await lock_threads(session, organization_id=organization_id, thread_ids=[seen.thread_id])
            if not threads:
                raise _not_found()
            (thread,) = threads
            await advisory_lock(session, _inbox_lock(user_id, thread.id))
            await lock_mentions(
                session,
                organization_id=organization_id,
                user_id=user_id,
                mention_ids=[seen.mention_id] if seen.mention_id is not None else [],
            )
            locked = await lock_items(session, organization_id=organization_id, user_id=user_id, item_ids=[item_id])
            if not locked:
                # It went meanwhile, with its Issue, its project or the caller's membership.
                raise _not_found()
            (item,) = locked
            now = (await session.execute(select(func.clock_timestamp()))).scalar_one()
            changed = await set_items_read(
                session, organization_id=organization_id, user_id=user_id, item_ids=[item.id], read=read, now=now
            )
            if item.kind == "mentioned" and item.mention_id is not None:
                await set_mentions_cleared(
                    session,
                    organization_id=organization_id,
                    user_id=user_id,
                    mention_ids=[item.mention_id],
                    cleared=read,
                    now=now,
                )
            if changed:
                await append_inbox_changed(
                    session,
                    org_id=organization_id,
                    user_ids=[user_id],
                    thread_id=thread.id,
                    kind="read" if read else "unread",
                    actor_user_id=user_id,
                    operation_id=operation_id,
                )
            return InboxItemStateV1(
                id=item.id,
                read=read,
                unread_count=await inbox_unread_count(
                    session, organization_id=organization_id, user_id=user_id, readable=readable
                ),
            )

        return await self._run(principal, operation)

    async def read_all(
        self,
        principal: InteractiveUserPrincipal,
        *,
        command: InboxReadAllCommand,
        operation_id: UUID,
    ) -> InboxReadAllV1:
        """Read the caller's unread items up to `through_id`, the newest they were shown, so an
        item that arrives meanwhile stays unread; their mentions clear with them. One call reads
        those on the `read_all_issues` Issues with the newest of them, each Issue's all at once,
        and answers `more` when any are left on others: the app sends it again, with a new
        operation, until `more` is false. A `through_id` the caller cannot see (its Issue was
        deleted, say) is 404, and the app reads the list again (decision Q6)."""

        self._refuse_api_keys(principal)
        organization_id = _active_org(principal)
        user_id = principal.user_id

        async def operation(session: AsyncSession) -> InboxReadAllV1:
            readable = await self._readable(session, principal)
            scope = {"organization_id": organization_id, "user_id": user_id}
            through = await own_item(session, **scope, item_id=command.through_id, readable=readable)
            if through is None:
                raise _not_found()
            await activate_app_request_executor(session)
            await advisory_lock(session, _read_all_lock(organization_id, user_id))
            candidates, more = await read_all_candidates(
                session,
                **scope,
                readable=readable,
                through=InboxKey(through.created_at, through.id),
                issues=self._read_all_issues,
            )
            # Each Issue's row, then each Issue's lock, in id order, before any mention or item.
            threads = await lock_threads(
                session, organization_id=organization_id, thread_ids=[row.thread_id for row in candidates]
            )
            for thread in threads:
                await advisory_lock(session, _inbox_lock(user_id, thread.id))
            live = {thread.id for thread in threads}
            chosen = [row for row in candidates if row.thread_id in live]
            await lock_mentions(
                session,
                **scope,
                mention_ids=[row.mention_id for row in chosen if row.kind == "mentioned" and row.mention_id],
            )
            items = await lock_items(session, **scope, item_ids=[row.id for row in chosen])
            now = (await session.execute(select(func.clock_timestamp()))).scalar_one()
            marked = {
                row.id
                for row in await set_items_read(
                    session, **scope, item_ids=[item.id for item in items], read=True, now=now
                )
            }
            await set_mentions_cleared(
                session,
                **scope,
                mention_ids=[
                    item.mention_id
                    for item in items
                    if item.id in marked and item.kind == "mentioned" and item.mention_id is not None
                ],
                cleared=True,
                now=now,
            )
            if marked:
                await append_inbox_changed(
                    session,
                    org_id=organization_id,
                    user_ids=[user_id],
                    thread_id=None,
                    kind="read_all",
                    actor_user_id=user_id,
                    operation_id=operation_id,
                )
            return InboxReadAllV1(
                marked=len(marked),
                unread_count=await inbox_unread_count(session, **scope, readable=readable),
                more=more,
            )

        return await self._run(principal, operation)

    async def _run(
        self,
        principal: InteractiveUserPrincipal,
        operation: Callable[[AsyncSession], Awaitable[T]],
        *,
        repeatable_read: bool = False,
    ) -> T:
        """Database failures answer as the Queue's do: a change that lost a race is a coded 409 to
        retry; a timeout or a sick database the 503, and so does a full shared lock table (53200),
        which the bounded mark-all-read leaves to other sessions' load."""

        try:
            async with principal_transaction(self._database, principal, repeatable_read=repeatable_read) as session:
                return await operation(session)
        except VersionedApiError:
            raise
        except NoResultFound as error:
            raise _not_found() from error
        except RuntimeDatabaseError as error:
            raise _unavailable() from error
        except DBAPIError as error:
            if getattr(getattr(error, "orig", None), "sqlstate", None) in _RACE_SQLSTATES:
                raise VersionedApiError(
                    409, "inbox_conflict", "The inbox changed while it was read. Try again."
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
