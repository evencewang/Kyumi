from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping
from contextlib import suppress
from dataclasses import dataclass
from datetime import datetime
from typing import Any, TypeVar
from uuid import UUID

import anyio
from sqlalchemy import text

from app.api.contracts import VersionedApiError
from app.api.observability import note_stream_stop
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer
from app.core.observability import OperationalLogger
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import PrincipalContextError, principal_transaction
from app.repositories.organization_project import OrganizationProjectRepository
from app.repositories.project_catalog import ProjectCatalogRepository
from app.schemas.events import (
    DomainEventActor,
    DomainEventEnvelopeV1,
    StreamAccessRevokedV1,
    StreamReadyV1,
)


logger = OperationalLogger(__name__)

_Result = TypeVar("_Result")
_PROJECT_EVENT_PERMISSIONS = (
    "project.read",
    "files.read",
    "threads.read",
    "reviews.read",
)


def _require_member_event_scope(session: Any) -> None:
    # Both payloads and cursors describe the project/organization stream.
    # Refuse at bootstrap and every poll until delivery has a node scope.
    if (getattr(session, "info", None) or {}).get("kyumi.project_guest"):
        raise VersionedApiError(403, "event_scope_forbidden", "Events are unavailable for shared-node access.")


_CURRENT_PROJECT_SEQUENCE = text(
    """
    select coalesce(max(sequence), 0)
    from public.domain_event_outbox
    where project_id = cast(:project_id as uuid)
       or (
         scope_kind = 'self'
         and org_id = cast(:organization_id as uuid)
         and subject_user_id = cast(:recipient_user_id as uuid)
       )
    """
)
_CURRENT_ORGANIZATION_SEQUENCE = text(
    """
    select coalesce(max(sequence), 0)
    from public.domain_event_outbox
    where org_id = cast(:organization_id as uuid)
    """
)
# One organisation-context read. Every event still passes the actor's
# current permission on its own project: the scope pairs are recomputed for
# each poll, so a revoked grant stops delivery within one poll.
_READ_ORGANIZATION_EVENTS = text(
    """
    select
      sequence,
      event_id,
      dedupe_key,
      event_type,
      event_version,
      scope_kind,
      project_id,
      organization_id,
      subject_user_id,
      aggregate_type,
      aggregate_id,
      aggregate_revision,
      actor_user_id,
      operation_id,
      occurred_at,
      committed_at,
      payload
    from public.domain_event_outbox as outbox
    where outbox.org_id = cast(:organization_id as uuid)
      and outbox.sequence > :after_sequence
      and outbox.expires_at > clock_timestamp()
      and (
        (
          outbox.scope_kind = 'project'
          and exists (
            select 1
            from unnest(
              cast(:scope_project_ids as uuid[]),
              cast(:scope_permissions as text[])
            ) as scope(project_id, permission)
            join public.domain_event_catalog as catalog
              on catalog.scope_kind = 'project'
             and catalog.required_permission = scope.permission
            where scope.project_id = outbox.project_id
              and catalog.event_type = outbox.event_type
          )
        )
        -- The caller's own rows (queue.changed.v1 and the other self
        -- events), whatever project they concern.
        or (
          outbox.scope_kind = 'self'
          and outbox.subject_user_id = cast(:recipient_user_id as uuid)
        )
      )
      and (
        not (payload ? 'recipient_user_id')
        or payload ->> 'recipient_user_id' = cast(:recipient_user_id as text)
      )
    order by sequence
    limit :batch_size
    """
)
_READ_PROJECT_EVENTS = text(
    """
    select
      sequence,
      event_id,
      dedupe_key,
      event_type,
      event_version,
      scope_kind,
      project_id,
      organization_id,
      subject_user_id,
      aggregate_type,
      aggregate_id,
      aggregate_revision,
      actor_user_id,
      operation_id,
      occurred_at,
      committed_at,
      payload
    from public.domain_event_outbox
    where sequence > :after_sequence
      and expires_at > clock_timestamp()
      and (
        (
          project_id = cast(:project_id as uuid)
          and event_type in (
            select catalog.event_type
            from public.domain_event_catalog as catalog
            where catalog.scope_kind = 'project'
              and catalog.required_permission = any(
                cast(:allowed_permissions as text[])
              )
          )
        )
        -- The caller's own rows in this organisation, as on the
        -- organisation stream.
        or (
          scope_kind = 'self'
          and org_id = cast(:organization_id as uuid)
          and subject_user_id = cast(:recipient_user_id as uuid)
        )
      )
      and (
        not (payload ? 'recipient_user_id')
        or payload ->> 'recipient_user_id' = cast(:recipient_user_id as text)
      )
    order by sequence
    limit :batch_size
    """
)


@dataclass(frozen=True)
class DomainEventCursor:
    subject_id: UUID
    sequence: int
    issued_at: int
    project_id: UUID | None = None
    organization_id: UUID | None = None


@dataclass(frozen=True)
class PreparedEventStream:
    after_sequence: int
    initial_cursor: str
    send_ready: bool
    # Exactly one scope: a project (v1 cursor) or the whole organisation the
    # actor may see (v2 cursor). Both bind the actor.
    project_id: UUID | None = None
    organization_id: UUID | None = None

    @property
    def scope_label(self) -> str:
        if self.project_id is not None:
            return str(self.project_id)
        return f"organization:{self.organization_id}"


class DomainEventCursorCodec:
    def __init__(self, secret: str, *, retention_seconds: int) -> None:
        self._secret = secret.encode("utf-8")
        self._retention_seconds = retention_seconds

    @property
    def configured(self) -> bool:
        return len(self._secret) >= 32

    def encode(
        self,
        *,
        subject_id: UUID,
        sequence: int,
        project_id: UUID | None = None,
        organization_id: UUID | None = None,
        issued_at: int | None = None,
    ) -> str:
        if not self.configured:
            raise RuntimeError("Domain-event cursor signing is not configured.")
        if (project_id is None) == (organization_id is None):
            raise ValueError("A cursor binds exactly one scope.")
        issued = issued_at if issued_at is not None else int(time.time())
        if project_id is not None:
            fields: dict[str, Any] = {
                "iat": issued,
                "project": str(project_id),
                "seq": sequence,
                "sub": str(subject_id),
                "v": 1,
            }
        else:
            fields = {
                "iat": issued,
                "org": str(organization_id),
                "scope": "organization",
                "seq": sequence,
                "sub": str(subject_id),
                "v": 2,
            }
        payload = json.dumps(fields, sort_keys=True, separators=(",", ":")).encode("utf-8")
        signature = hmac.new(self._secret, payload, hashlib.sha256).digest()
        return f"{_b64url(payload)}.{_b64url(signature)}"

    def decode(
        self,
        cursor: str,
        *,
        subject_id: UUID,
        project_id: UUID | None = None,
        organization_id: UUID | None = None,
    ) -> tuple[DomainEventCursor, bool]:
        if not self.configured or not cursor or len(cursor) > 512:
            raise _invalid_cursor()
        if (project_id is None) == (organization_id is None):
            raise _invalid_cursor()
        try:
            encoded_payload, encoded_signature = cursor.split(".", 1)
            payload = _b64url_decode(encoded_payload)
            signature = _b64url_decode(encoded_signature)
            expected = hmac.new(self._secret, payload, hashlib.sha256).digest()
            if not hmac.compare_digest(signature, expected):
                raise ValueError("signature mismatch")
            decoded = json.loads(payload)
            if project_id is not None:
                if set(decoded) != {"iat", "project", "seq", "sub", "v"} or decoded["v"] != 1:
                    raise ValueError("unexpected cursor fields")
                parsed = DomainEventCursor(
                    subject_id=UUID(decoded["sub"]),
                    project_id=UUID(decoded["project"]),
                    sequence=int(decoded["seq"]),
                    issued_at=int(decoded["iat"]),
                )
            else:
                if (
                    set(decoded) != {"iat", "org", "scope", "seq", "sub", "v"}
                    or decoded["v"] != 2
                    or decoded["scope"] != "organization"
                ):
                    raise ValueError("unexpected cursor fields")
                parsed = DomainEventCursor(
                    subject_id=UUID(decoded["sub"]),
                    organization_id=UUID(decoded["org"]),
                    sequence=int(decoded["seq"]),
                    issued_at=int(decoded["iat"]),
                )
            if parsed.sequence < 0 or parsed.issued_at <= 0:
                raise ValueError("unsupported cursor")
        except (KeyError, TypeError, ValueError, json.JSONDecodeError) as error:
            raise _invalid_cursor() from error
        if (
            parsed.subject_id != subject_id
            or parsed.project_id != project_id
            or parsed.organization_id != organization_id
        ):
            raise _invalid_cursor()
        expired = parsed.issued_at < int(time.time()) - self._retention_seconds
        return parsed, expired


def _b64url(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def _b64url_decode(value: str) -> bytes:
    padding = "=" * (-len(value) % 4)
    return base64.b64decode(value + padding, altchars=b"-_", validate=True)


def _invalid_cursor() -> VersionedApiError:
    return VersionedApiError(
        422,
        "invalid_event_scope_or_cursor",
        "The event scope or cursor is invalid.",
    )


async def _finish_poll_before_cancel(
    operation: Callable[[], Awaitable[_Result]],
) -> _Result:
    async def run() -> _Result:
        with anyio.CancelScope(shield=True):
            return await operation()

    task = asyncio.create_task(run())
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        # A disconnected stream must not cancel asyncpg mid-query. Complete the
        # bounded poll so its transaction checks the connection back in, then
        # preserve the caller's cancellation.
        with anyio.CancelScope(shield=True):
            with suppress(Exception):
                await task
        raise


def _sse_frame(
    event: str,
    data: Mapping[str, Any],
    *,
    cursor: str | None = None,
    retry_ms: int | None = None,
) -> str:
    lines: list[str] = []
    if cursor is not None:
        lines.append(f"id: {cursor}")
    if retry_ms is not None:
        lines.append(f"retry: {retry_ms}")
    lines.extend(
        (
            f"event: {event}",
            f"data: {json.dumps(data, separators=(',', ':'), sort_keys=True)}",
            "",
            "",
        )
    )
    return "\n".join(lines)


class DomainEventService:
    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        cursor_secret: str,
        retention_seconds: int,
        batch_size: int,
        poll_seconds: float,
        heartbeat_seconds: float,
        organization_projects: OrganizationProjectRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
    ) -> None:
        self._database = database
        self._organization_projects = (
            organization_projects or OrganizationProjectRepository()
        )
        self._authorizer = authorizer or TransactionPolicyAuthorizer()
        self._catalog = ProjectCatalogRepository()
        self._cursor_codec = DomainEventCursorCodec(
            cursor_secret,
            retention_seconds=retention_seconds,
        )
        self._batch_size = batch_size
        self._poll_seconds = poll_seconds
        self._heartbeat_seconds = heartbeat_seconds

    async def prepare_stream(
        self,
        principal: InteractiveUserPrincipal,
        *,
        last_event_id: str | None,
        project_id: UUID | None = None,
        organization_id: UUID | None = None,
    ) -> PreparedEventStream:
        self._require_configured()
        if (project_id is None) == (organization_id is None):
            raise _invalid_cursor()
        if organization_id is not None and organization_id != principal.requested_org_id:
            # The organisation scope is the caller's active organisation, never
            # a third one named in the query.
            raise _invalid_cursor()
        parsed_cursor: DomainEventCursor | None = None
        expired = False
        if last_event_id is not None:
            parsed_cursor, expired = self._cursor_codec.decode(
                last_event_id,
                subject_id=principal.user_id,
                project_id=project_id,
                organization_id=organization_id,
            )

        try:
            current_sequence = await self._current_sequence(
                principal,
                project_id=project_id,
                organization_id=organization_id,
            )
        except RuntimeDatabaseError as error:
            raise _events_unavailable() from error

        current_cursor = self._cursor_codec.encode(
            subject_id=principal.user_id,
            project_id=project_id,
            organization_id=organization_id,
            sequence=current_sequence,
        )
        if expired:
            raise VersionedApiError(
                409,
                "resync_required",
                "The event cursor has expired; refetch before reconnecting.",
                {"current_cursor": current_cursor},
            )
        if parsed_cursor is None:
            return PreparedEventStream(
                project_id=project_id,
                organization_id=organization_id,
                after_sequence=current_sequence,
                initial_cursor=current_cursor,
                send_ready=True,
            )
        return PreparedEventStream(
            project_id=project_id,
            organization_id=organization_id,
            after_sequence=parsed_cursor.sequence,
            initial_cursor=last_event_id,
            send_ready=False,
        )

    async def stream(
        self,
        principal: InteractiveUserPrincipal,
        prepared: PreparedEventStream,
    ) -> AsyncIterator[str]:
        after_sequence = prepared.after_sequence
        if prepared.send_ready:
            ready = StreamReadyV1(cursor=prepared.initial_cursor)
            yield _sse_frame(
                "stream.ready.v1",
                ready.model_dump(mode="json"),
                cursor=prepared.initial_cursor,
                retry_ms=max(1000, int(self._poll_seconds * 1000)),
            )

        last_heartbeat = time.monotonic()
        while True:
            try:
                rows = await _finish_poll_before_cancel(
                    lambda: self._read_batch(
                        principal,
                        prepared=prepared,
                        after_sequence=after_sequence,
                    )
                )
            except (VersionedApiError, PrincipalContextError) as error:
                # A lost organisation context (a revoked collaborator grant)
                # is access revoked too, not a stream failure.
                if error.status_code == 403:
                    note_stream_stop("access_revoked")
                    logger.warning(
                        "Event stream stopped because access was revoked.",
                        event="http.stream_access_revoked",
                        project_id=prepared.scope_label,
                        error_code="permission_denied",
                    )
                    revoked = StreamAccessRevokedV1()
                    yield _sse_frame(
                        "stream.access-revoked.v1",
                        revoked.model_dump(mode="json"),
                    )
                else:
                    note_stream_stop("api_refusal")
                    logger.warning(
                        "Event stream stopped after an API refusal.",
                        event="http.stream_api_refused",
                        project_id=prepared.scope_label,
                        error_code=error.code,
                    )
                return
            except RuntimeDatabaseError as error:
                note_stream_stop("database_failure")
                logger.error(
                    "Event stream stopped because the database was unavailable.",
                    event="http.stream_database_failed",
                    project_id=prepared.scope_label,
                    error_code=error.code,
                    error=error,
                )
                return

            if rows:
                for row in rows:
                    sequence = int(row["sequence"])
                    cursor = self._cursor_codec.encode(
                        subject_id=principal.user_id,
                        project_id=prepared.project_id,
                        organization_id=prepared.organization_id,
                        sequence=sequence,
                    )
                    event = _event_from_row(row, cursor=cursor)
                    yield _sse_frame(
                        "domain-event",
                        event.model_dump(mode="json"),
                        cursor=cursor,
                    )
                    after_sequence = sequence
                last_heartbeat = time.monotonic()
                continue

            now = time.monotonic()
            if now - last_heartbeat >= self._heartbeat_seconds:
                yield ": heartbeat\n\n"
                last_heartbeat = now
            await asyncio.sleep(self._poll_seconds)

    async def _current_sequence(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID | None = None,
        organization_id: UUID | None = None,
    ) -> int:
        async with principal_transaction(self._database, principal) as session:
            _require_member_event_scope(session)
            if project_id is not None:
                await self._authorize_and_assume_runtime(
                    session,
                    principal,
                    project_id=project_id,
                )
                result = await session.execute(
                    _CURRENT_PROJECT_SEQUENCE,
                    {
                        "project_id": str(project_id),
                        "organization_id": str(principal.requested_org_id),
                        "recipient_user_id": str(principal.user_id),
                    },
                )
            else:
                await self._permitted_project_scopes(session, principal)
                result = await session.execute(
                    _CURRENT_ORGANIZATION_SEQUENCE,
                    {"organization_id": str(organization_id)},
                )
            return int(result.scalar_one())

    async def _read_batch(
        self,
        principal: InteractiveUserPrincipal,
        *,
        after_sequence: int,
        prepared: PreparedEventStream | None = None,
        project_id: UUID | None = None,
    ) -> list[Mapping[str, Any]]:
        if prepared is None:
            prepared = PreparedEventStream(
                after_sequence=after_sequence,
                initial_cursor="",
                send_ready=False,
                project_id=project_id,
            )
        async with principal_transaction(self._database, principal) as session:
            _require_member_event_scope(session)
            if prepared.project_id is not None:
                allowed_permissions = await self._authorize_and_assume_runtime(
                    session,
                    principal,
                    project_id=prepared.project_id,
                )
                result = await session.execute(
                    _READ_PROJECT_EVENTS,
                    {
                        "project_id": str(prepared.project_id),
                        "organization_id": str(principal.requested_org_id),
                        "after_sequence": after_sequence,
                        "batch_size": self._batch_size,
                        "recipient_user_id": str(principal.user_id),
                        "allowed_permissions": list(allowed_permissions),
                    },
                )
                return list(result.mappings().all())
            # With no project in scope the caller still receives their own
            # self rows.
            scopes = await self._permitted_project_scopes(session, principal)
            result = await session.execute(
                _READ_ORGANIZATION_EVENTS,
                {
                    "organization_id": str(prepared.organization_id),
                    "after_sequence": after_sequence,
                    "batch_size": self._batch_size,
                    "recipient_user_id": str(principal.user_id),
                    "scope_project_ids": [str(project_id) for project_id, _ in scopes],
                    "scope_permissions": [permission for _, permission in scopes],
                },
            )
            return list(result.mappings().all())

    async def _permitted_project_scopes(
        self,
        session: Any,
        principal: InteractiveUserPrincipal,
    ) -> list[tuple[UUID, str]]:
        """Every (project, event permission) pair the actor holds right now.

        Set-wise facts plus the pure engine, once per poll: the same decision
        the catalog makes, taken again at delivery. An actor with no visible
        project gets an empty scope, not a refusal; the organisation context
        itself is proven by the transaction.
        """

        project_ids = [
            project.id
            for project in (
                await session.execute(
                    self._organization_projects.visible_projects_statement(principal)
                )
            ).scalars()
        ]
        if not project_ids:
            return []
        facts = await self._catalog.load_policy_facts(session, principal, project_ids)
        scopes: list[tuple[UUID, str]] = []
        for project_id in project_ids:
            capability = self._catalog.project_capability(
                facts, principal, project_id, "project.read"
            )
            if not capability.allowed:
                continue
            held = set(capability.capability_keys)
            scopes.extend(
                (project_id, permission)
                for permission in _PROJECT_EVENT_PERMISSIONS
                if permission in held
            )
        return scopes

    async def _authorize_and_assume_runtime(
        self,
        session: Any,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
    ) -> tuple[str, ...]:
        allowed_permissions: list[str] = []
        for permission in _PROJECT_EVENT_PERMISSIONS:
            policy = await self._organization_projects.load_project_policy(
                session,
                principal,
                project_id,
                permission,
            )
            decision = await self._authorizer.evaluate_in_transaction(
                session,
                policy.request,
            )
            if decision.allowed:
                allowed_permissions.append(permission)
        if allowed_permissions:
            return tuple(allowed_permissions)
        raise VersionedApiError(
            403,
            "event_scope_forbidden",
            "You do not have access to this event scope.",
        )

    def _require_configured(self) -> None:
        if not self._cursor_codec.configured:
            raise _events_unavailable()


# The catalog's `self` scope is delivered as `principal_self` (contract
# section 5): the row concerns the caller alone and names no project.
_DELIVERY_SCOPES = {
    "project": "project",
    "organization": "organization",
    "self": "principal_self",
}


def _event_from_row(
    row: Mapping[str, Any],
    *,
    cursor: str,
) -> DomainEventEnvelopeV1:
    actor_id = row["actor_user_id"]
    return DomainEventEnvelopeV1(
        event_id=row["event_id"],
        dedupe_id=str(row["dedupe_key"]),
        event_type=str(row["event_type"]),
        event_version=int(row["event_version"]),
        delivery_scope=_DELIVERY_SCOPES[str(row["scope_kind"])],
        project_id=row["project_id"],
        organization_id=row["organization_id"],
        subject_user_id=row["subject_user_id"],
        aggregate_type=str(row["aggregate_type"]),
        aggregate_id=row["aggregate_id"],
        aggregate_revision=int(row["aggregate_revision"]),
        actor=DomainEventActor(
            kind="interactive_user" if actor_id is not None else "system",
            id=actor_id,
        ),
        operation_id=row["operation_id"],
        occurred_at=_as_datetime(row["occurred_at"]),
        committed_at=_as_datetime(row["committed_at"]),
        cursor=cursor,
        payload=dict(row["payload"]),
    )


def _as_datetime(value: Any) -> datetime:
    if isinstance(value, datetime):
        return value
    return datetime.fromisoformat(str(value))


def _events_unavailable() -> VersionedApiError:
    return VersionedApiError(
        503,
        "event_delivery_unavailable",
        "Event delivery is temporarily unavailable.",
    )
