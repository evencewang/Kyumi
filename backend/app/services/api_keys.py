"""The signed-in side of organization API keys (kyumi-app#128).

Every member creates, lists and revokes their own keys (`org.api_keys.create`);
the owner also sees and revokes every member's (`org.api_keys.manage`). Only the
sha256 of a key is stored: the create answer is the one time the key is sent,
and no receipt keeps it. Revoking keeps the row, revoked; a revoked key leaves
the list.

The approval page reads a pending API session by its user code and the key's
issuer approves or denies it. Only the issuer, not the owner: approving is
saying "this program is me". An approved session lasts one hour.
"""

from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any, TypeVar
from uuid import UUID

from sqlalchemy import Row, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession
from app.services.security_audit import append_security_audit_event

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.auth.api_keys import API_KEY_SCOPES, is_user_code, issue_api_key
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.repositories.organization_project import OrganizationProjectRepository
from app.schemas.api_keys import (
    ApiKeyList,
    ApiKeyProjection,
    ApiSessionRequestProjection,
    CreateApiKeyCommand,
    CreatedApiKeyProjection,
)
from app.services.api_key_access import SESSION_LIFETIME, session_status


CREATE_ACTION = "org.api_keys.create"
MANAGE_ACTION = "org.api_keys.manage"
NAME_MAX_LENGTH = 80

T = TypeVar("T")

_KEY_COLUMNS = """
    k.id, k.org_id, k.name, k.token_hint, k.scopes, k.created_at, k.expires_at,
    k.last_used_at, k.revoked_at, k.user_id,
    coalesce(nullif(p.full_name, ''), p.email) as user_name,
    (
      select max(s.expires_at) from public.org_api_key_sessions as s
      where s.org_id = k.org_id and s.api_key_id = k.id
        and s.status = 'approved' and s.expires_at > :now
    ) as session_expires_at
"""

_LIST_KEYS = text(
    f"""
    select {_KEY_COLUMNS}
    from public.org_api_keys as k
    left join public.profiles as p on p.id = k.user_id
    where k.org_id = :org_id and k.revoked_at is null
      and (:every_member or k.user_id = :user_id)
    order by k.created_at desc, k.id
    """
)

_SELECT_KEY = text(
    f"""
    select {_KEY_COLUMNS}
    from public.org_api_keys as k
    left join public.profiles as p on p.id = k.user_id
    where k.org_id = :org_id and k.id = :id
    """
)

_LOCK_KEY = text(
    "select id from public.org_api_keys where org_id = :org_id and id = :id for update"
)

_INSERT_KEY = text(
    """
    insert into public.org_api_keys
      (org_id, user_id, name, token_hash, token_hint, scopes, expires_at, created_at)
    values
      (:org_id, :user_id, :name, :token_hash, :token_hint, :scopes, :expires_at, :now)
    returning id
    """
)

_REVOKE_KEY = text(
    """
    update public.org_api_keys set revoked_at = :now, revoked_by = :user_id
    where org_id = :org_id and id = :id
    """
)

_SELECT_SESSION_REQUEST = text(
    """
    select s.id, s.user_code, s.status, s.requested_at, s.approve_by, s.requested_ip,
      s.requested_user_agent, s.expires_at,
      k.id as key_id, k.user_id, k.name, k.token_hint, k.scopes,
      k.revoked_at as key_revoked_at, k.expires_at as key_expires_at
    from public.org_api_key_sessions as s
    join public.org_api_keys as k on k.org_id = s.org_id and k.id = s.api_key_id
    where s.org_id = :org_id and s.user_code = :user_code
    order by s.requested_at desc
    limit 1
    """
)

_DECIDE_SESSION = text(
    """
    update public.org_api_key_sessions
    set status = :status, decided_at = :now, expires_at = :expires_at
    where org_id = :org_id and id = :id and status = 'pending'
    returning status, expires_at
    """
)

_LOCK_SESSION = text(
    "select id from public.org_api_key_sessions where org_id = :org_id and id = :id for update"
)

_INSERT_AUDIT = text(
    """
    insert into public.org_membership_audit (org_id, actor_user_id, target_user_id, action, metadata)
    values (:org_id, :actor_user_id, :target_user_id, :action, cast(:metadata as jsonb))
    returning id
    """
)


def _not_found(what: str = "API key") -> VersionedApiError:
    return VersionedApiError(404, "RESOURCE_NOT_FOUND", f"The {what} was not found.")


def _unavailable() -> VersionedApiError:
    return VersionedApiError(
        503,
        "API_KEYS_UNAVAILABLE",
        "API keys are temporarily unavailable.",
    )


def _key_status(row: Row, now: datetime) -> str:
    if row.revoked_at is not None:
        return "revoked"
    if row.expires_at is not None and row.expires_at <= now:
        return "expired"
    return "active"


class ApiKeyService:
    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        repository: OrganizationProjectRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self._database = database
        self._repository = repository or OrganizationProjectRepository()
        self._authorizer = authorizer or TransactionPolicyAuthorizer()
        self._clock = clock

    async def list_keys(
        self,
        principal: InteractiveUserPrincipal,
        organization_id: UUID,
    ) -> ApiKeyList:
        now = self._clock()

        async def operation(session: AsyncSession) -> ApiKeyList:
            manages = await self._authorize(session, principal, organization_id)
            rows = (
                await session.execute(
                    _LIST_KEYS,
                    {
                        "org_id": organization_id,
                        "user_id": principal.user_id,
                        "every_member": manages,
                        "now": now,
                    },
                )
            ).all()
            return ApiKeyList(
                keys=[self._projection(row, principal, manages, now) for row in rows],
                includes_every_member=manages,
            )

        return await self._run(principal, operation)

    async def create_key(
        self,
        principal: InteractiveUserPrincipal,
        organization_id: UUID,
        command: CreateApiKeyCommand,
    ) -> CreatedApiKeyProjection:
        """A key for the caller. Its name, scopes and expiry never change."""
        now = self._clock()
        name = command.name.strip()
        if not 1 <= len(name) <= NAME_MAX_LENGTH:
            raise VersionedApiError(
                422,
                "API_KEY_NAME_INVALID",
                f"Name the key in 1 to {NAME_MAX_LENGTH} characters.",
            )
        scopes = [scope for scope in API_KEY_SCOPES if scope in set(command.scopes)]
        if not scopes:
            raise VersionedApiError(422, "API_KEY_SCOPES_INVALID", "Choose at least one permission.")
        expires_at = command.expires_at
        if expires_at is not None:
            if expires_at.tzinfo is None:
                raise VersionedApiError(
                    422,
                    "API_KEY_EXPIRY_INVALID",
                    "The expiry needs a time zone.",
                )
            if expires_at <= now:
                raise VersionedApiError(
                    422,
                    "API_KEY_EXPIRY_INVALID",
                    "Choose an expiry in the future.",
                )
        issued = issue_api_key(organization_id, principal.user_id)

        async def operation(session: AsyncSession) -> CreatedApiKeyProjection:
            manages = await self._authorize(session, principal, organization_id)
            await activate_app_request_executor(session)
            key_id = (
                await session.execute(
                    _INSERT_KEY,
                    {
                        "org_id": organization_id,
                        "user_id": principal.user_id,
                        "name": name,
                        "token_hash": issued.token_hash,
                        "token_hint": issued.hint,
                        "scopes": scopes,
                        "expires_at": expires_at,
                        "now": now,
                    },
                )
            ).scalar_one()
            await self._audit(
                session,
                organization_id=organization_id,
                actor=principal.user_id,
                target=principal.user_id,
                action="api_key_created",
                metadata={
                    "api_key_id": str(key_id),
                    "name": name,
                    "scopes": scopes,
                    "expires_at": expires_at.isoformat() if expires_at else None,
                },
            )
            row = await self._key_row(session, organization_id, key_id, now)
            projection = self._projection(row, principal, manages, now)
            return CreatedApiKeyProjection(**projection.model_dump(), key=issued.value)

        return await self._run(principal, operation)

    async def revoke_key(
        self,
        principal: InteractiveUserPrincipal,
        organization_id: UUID,
        key_id: UUID,
    ) -> ApiKeyProjection:
        """The caller's own key, or any member's for the owner. A retry answers
        the revoked key; a key the caller cannot see is not found."""
        now = self._clock()

        async def operation(session: AsyncSession) -> ApiKeyProjection:
            manages = await self._authorize(session, principal, organization_id)
            # The row lock (`for update`) needs the request executor's grants.
            await activate_app_request_executor(session)
            params = {"org_id": organization_id, "id": key_id}
            if (await session.execute(_LOCK_KEY, params)).one_or_none() is None:
                raise _not_found()
            row = await self._key_row(session, organization_id, key_id, now)
            if row.user_id != principal.user_id and not manages:
                raise _not_found()
            if row.revoked_at is None:
                await session.execute(_REVOKE_KEY, {**params, "now": now, "user_id": principal.user_id})
                await self._audit(
                    session,
                    organization_id=organization_id,
                    actor=principal.user_id,
                    target=row.user_id,
                    action="api_key_revoked",
                    metadata={"api_key_id": str(key_id), "name": row.name},
                )
                row = await self._key_row(session, organization_id, key_id, now)
            return self._projection(row, principal, manages, now)

        return await self._run(principal, operation)

    async def session_request(
        self,
        principal: InteractiveUserPrincipal,
        organization_id: UUID,
        user_code: str,
    ) -> ApiSessionRequestProjection:
        """What the approval page shows, for the key's issuer only."""
        async def operation(session: AsyncSession) -> ApiSessionRequestProjection:
            await self._authorize(session, principal, organization_id)
            row = await self._session_request_row(session, principal, organization_id, user_code)
            return self._session_request_projection(row, self._clock())

        return await self._run(principal, operation)

    async def decide_session(
        self,
        principal: InteractiveUserPrincipal,
        organization_id: UUID,
        user_code: str,
        *,
        approve: bool,
    ) -> ApiSessionRequestProjection:
        """Approve (for one hour) or deny a pending session inside its
        10-minute window. The same decision again answers as it is; anything
        else is no longer pending."""
        async def operation(session: AsyncSession) -> ApiSessionRequestProjection:
            await self._authorize(session, principal, organization_id)
            row = await self._session_request_row(session, principal, organization_id, user_code)
            # The row lock (`for update`) needs the request executor's grants.
            await activate_app_request_executor(session)
            await session.execute(_LOCK_SESSION, {"org_id": organization_id, "id": row.id})
            row = await self._session_request_row(session, principal, organization_id, user_code)
            # Lock and query waits can consume the approval window or the
            # key's lifetime. Decide from the clock after both have finished.
            now = self._clock()
            wanted = "approved" if approve else "denied"
            status = session_status(row.status, row.approve_by, row.expires_at, now)
            if status == "pending":
                await session.execute(
                    _DECIDE_SESSION,
                    {
                        "org_id": organization_id,
                        "id": row.id,
                        "status": wanted,
                        "now": now,
                        "expires_at": now + SESSION_LIFETIME if approve else None,
                    },
                )
                await self._audit(
                    session,
                    organization_id=organization_id,
                    actor=principal.user_id,
                    target=principal.user_id,
                    action=f"api_session_{wanted}",
                    metadata={
                        "api_key_id": str(row.key_id),
                        "api_session_id": str(row.id),
                        "requested_ip": row.requested_ip,
                    },
                )
                row = await self._session_request_row(session, principal, organization_id, user_code)
            elif row.status != wanted:
                raise VersionedApiError(
                    409,
                    "API_SESSION_NOT_PENDING",
                    "That request is no longer waiting for approval.",
                )
            return self._session_request_projection(row, self._clock())

        return await self._run(principal, operation)

    async def _authorize(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        organization_id: UUID,
    ) -> bool:
        """Require `org.api_keys.create`; answer whether the caller also holds
        `org.api_keys.manage` (every member's keys)."""
        policy = await self._repository.load_organization_policy(
            session, principal, organization_id, CREATE_ACTION
        )
        decision = await self._authorizer.evaluate_in_transaction(session, policy.request)
        require_allowed(decision)
        return MANAGE_ACTION in decision.capability_keys

    @staticmethod
    async def _key_row(session: AsyncSession, organization_id: UUID, key_id: UUID, now: datetime) -> Row:
        row = (
            await session.execute(_SELECT_KEY, {"org_id": organization_id, "id": key_id, "now": now})
        ).one_or_none()
        if row is None:
            raise _not_found()
        return row

    async def _session_request_row(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        organization_id: UUID,
        user_code: str,
    ) -> Row:
        """The latest session with this code, if it is the caller's own key's
        and that key still works; otherwise not found, whoever is asking."""
        if not is_user_code(user_code):
            raise _not_found("API session request")
        row = (
            await session.execute(
                _SELECT_SESSION_REQUEST,
                {"org_id": organization_id, "user_code": user_code},
            )
        ).one_or_none()
        if (
            row is None
            or row.user_id != principal.user_id
            or row.key_revoked_at is not None
            or (row.key_expires_at is not None and row.key_expires_at <= self._clock())
        ):
            raise _not_found("API session request")
        return row

    @staticmethod
    def _projection(
        row: Row,
        principal: InteractiveUserPrincipal,
        manages: bool,
        now: datetime,
    ) -> ApiKeyProjection:
        status = _key_status(row, now)
        return ApiKeyProjection(
            id=row.id,
            org_id=row.org_id,
            name=row.name,
            token_hint=row.token_hint,
            scopes=list(row.scopes),
            status=status,
            created_at=row.created_at,
            expires_at=row.expires_at,
            last_used_at=row.last_used_at,
            user_id=row.user_id,
            user_name=row.user_name,
            session_expires_at=row.session_expires_at if status == "active" else None,
            can_revoke=status != "revoked" and (row.user_id == principal.user_id or manages),
        )

    @staticmethod
    def _session_request_projection(row: Row, now: datetime) -> ApiSessionRequestProjection:
        return ApiSessionRequestProjection(
            user_code=row.user_code,
            status=session_status(row.status, row.approve_by, row.expires_at, now),
            key_name=row.name,
            key_hint=row.token_hint,
            scopes=list(row.scopes),
            requested_at=row.requested_at,
            approve_by=row.approve_by,
            requested_ip=row.requested_ip,
            requested_user_agent=row.requested_user_agent,
            expires_at=row.expires_at,
        )

    @staticmethod
    async def _audit(
        session: AsyncSession,
        *,
        organization_id: UUID,
        actor: UUID,
        target: UUID,
        action: str,
        metadata: dict[str, Any],
    ) -> None:
        audit_id = (await session.execute(
            _INSERT_AUDIT,
            {
                "org_id": organization_id,
                "actor_user_id": actor,
                "target_user_id": target,
                "action": action,
                "metadata": json.dumps(metadata),
            },
        )).scalar_one()
        await append_security_audit_event(
            session, org_id=organization_id, actor_user_id=actor, target_user_id=target,
            event_type=action, source_key=f"org_membership_audit:{audit_id}", resource_type="api_key",
            resource_id=UUID(metadata["api_key_id"]) if metadata.get("api_key_id") else None,
        )

    async def _run(
        self,
        principal: InteractiveUserPrincipal,
        operation: Callable[[AsyncSession], Awaitable[T]],
    ) -> T:
        try:
            async with principal_transaction(self._database, principal) as session:
                return await operation(session)
        except VersionedApiError:
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise _unavailable() from error
