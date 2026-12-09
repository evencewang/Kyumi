"""Durable logout intent and truthful provider outcomes, without storing tokens."""
from __future__ import annotations

import asyncio
from collections.abc import Mapping, Sequence
from hashlib import sha256
from typing import Protocol
from uuid import UUID

import httpx
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal, RequestCredentialContext, TenantContextMode
from app.core.runtime_database import RuntimeDatabase
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.schemas.auth_logout import AuthLogoutResult
from app.services.security_audit import append_security_audit_event


class LogoutGateway(Protocol):
    async def logout(self, credentials: RequestCredentialContext) -> bool: ...
    async def aclose(self) -> None: ...


class SupabaseLogoutGateway:
    """Only an explicit provider 2xx is confirmation. No upstream body is exposed."""

    def __init__(self, supabase_url: str, gateway_api_key: str, *, transport=None):
        self._url = f"{supabase_url.rstrip('/')}/auth/v1/logout"
        self._gateway_api_key = gateway_api_key
        self._client = httpx.AsyncClient(timeout=10, follow_redirects=False, transport=transport)

    async def logout(self, credentials: RequestCredentialContext) -> bool:
        try:
            # Bound the entire request, including all HTTP timeout phases, while
            # the receipt lock prevents a concurrent replay from calling Auth.
            async with asyncio.timeout(10):
                response = await self._client.post(
                    self._url, params={"scope": "global"},
                    headers={"apikey": self._gateway_api_key,
                             "Authorization": f"Bearer {credentials.bearer_token()}"},
                )
            return response.is_success
        except (httpx.HTTPError, TimeoutError):
            return False

    async def aclose(self) -> None:
        await self._client.aclose()


_ACCOUNT_LOCK = text("select pg_advisory_xact_lock(hashtextextended(:key, 0))")
_INSERT_OPERATION = text("""insert into private.auth_logout_operations
    (operation_id,user_id,provider_session_id,scope)
    values(cast(:operation as uuid),cast(:user as uuid),cast(:session as uuid),'global')
    on conflict (operation_id) do nothing returning operation_id""")
_OPERATION = text("""select user_id,provider_session_id,scope,status
    from private.auth_logout_operations where operation_id=cast(:operation as uuid) for update""")
_SNAPSHOT_TARGETS = text("""insert into private.auth_logout_targets
    (operation_id,org_id,provider_session_id,user_id,is_initiating)
    select cast(:operation as uuid),binding.org_id,binding.provider_session_id,binding.user_id,
      binding.provider_session_id=cast(:session as uuid)
    from private.auth_session_org_access binding
    join auth.sessions provider on provider.id=binding.provider_session_id and provider.user_id=binding.user_id
    where binding.user_id=cast(:user as uuid)
    on conflict (operation_id,org_id,provider_session_id) do nothing""")
_INITIATING_ACTIVE = text("""select exists(select 1 from auth.sessions
    where id=cast(:session as uuid) and user_id=cast(:user as uuid))""")
_TARGET_ACTIVE = text("""select exists(select 1 from private.auth_logout_targets target
    join auth.sessions provider on provider.id=target.provider_session_id and provider.user_id=target.user_id
    where target.operation_id=cast(:operation as uuid) and target.user_id=cast(:user as uuid))""")
_TARGETS = text("""select org_id,provider_session_id,is_initiating from private.auth_logout_targets
    where operation_id=cast(:operation as uuid) and user_id=cast(:user as uuid)
    order by org_id,provider_session_id""")
_LIVE_TARGETS = text("""select target.org_id,target.provider_session_id,target.is_initiating
    from private.auth_logout_targets target
    join auth.sessions provider on provider.id=target.provider_session_id and provider.user_id=target.user_id
    where target.operation_id=cast(:operation as uuid) and target.user_id=cast(:user as uuid)
    order by target.org_id,target.provider_session_id""")
_UPDATE_OPERATION = text("""update private.auth_logout_operations
    set status=:status,completed_at=clock_timestamp()
    where operation_id=cast(:operation as uuid) and user_id=cast(:user as uuid)""")
_BIND_ORGANIZATION = text("select set_config('app.current_org_id', :org, true)")
_ACTOR_NAME = text("select full_name from public.profiles where id=cast(:user as uuid)")
_ORGANIZATION_OPERATIONAL = text("select private.organization_is_operational(cast(:org as uuid))")


class AuthLogoutService:
    def __init__(self, database: RuntimeDatabase, gateway: LogoutGateway):
        self._database = database
        self._gateway = gateway

    async def aclose(self) -> None:
        await self._gateway.aclose()

    async def logout(self, principal: InteractiveUserPrincipal, credentials: RequestCredentialContext,
                     *, operation_id: UUID, scope: str) -> AuthLogoutResult:
        if principal.credential is not None:
            raise VersionedApiError(403, "API_KEY_NOT_ACCEPTED", "Sign out requires an interactive session.")
        if principal.tenant_context_mode is not TenantContextMode.BOOTSTRAP:
            raise VersionedApiError(400, "LOGOUT_CONTEXT_INVALID", "Sign out requires account context.")
        if principal.claims.provider_session_id is None:
            raise VersionedApiError(401, "LOGOUT_SESSION_REQUIRED", "A verified session is required to sign out.")
        if scope != "global":
            raise VersionedApiError(422, "LOGOUT_SCOPE_INVALID", "Only global sign out is supported.")
        parameters = {"operation": str(operation_id), "user": str(principal.user_id),
                      "session": str(principal.claims.provider_session_id)}

        # The provider can succeed after the process disappears. Persist its
        # intent and original known organization targets before making that call.
        async with principal_transaction(self._database, principal) as session:
            await activate_app_request_executor(session)
            await self._account_lock(session, principal.user_id)
            inserted = (await session.execute(_INSERT_OPERATION, parameters)).scalar_one_or_none()
            operation = (await session.execute(_OPERATION, parameters)).mappings().one_or_none()
            self._validate_operation(operation, principal, scope)
            if inserted is not None:
                await session.execute(_SNAPSHOT_TARGETS, parameters)

        outcome: AuthLogoutResult | None = None
        async with principal_transaction(self._database, principal) as session:
            await activate_app_request_executor(session)
            # Shared with first-organization access capture. The lock order is
            # account then receipt everywhere; runtime lock timeout bounds waits.
            await self._account_lock(session, principal.user_id)
            operation = (await session.execute(_OPERATION, parameters)).mappings().one_or_none()
            self._validate_operation(operation, principal, scope)
            if operation["status"] == "completed":
                outcome = AuthLogoutResult(outcome="provider_confirmed")
            elif operation["status"] == "ended":
                outcome = AuthLogoutResult(outcome="already_ended")
            else:
                initiating_active = bool((await session.execute(_INITIATING_ACTIVE, parameters)).scalar_one())
                if not initiating_active:
                    target_active = bool((await session.execute(_TARGET_ACTIVE, parameters)).scalar_one())
                    # Absence proves only that these sessions ended, never that
                    # our unobserved provider request was the cause.
                    await self._record_outcome(session, principal, parameters, status="unknown")
                    if not target_active:
                        await session.execute(_UPDATE_OPERATION, {**parameters, "status": "ended"})
                        outcome = AuthLogoutResult(outcome="already_ended")
                else:
                    # Capture bindings committed between the two transactions.
                    # First-access capture cannot commit another while this
                    # transaction holds the same account lock.
                    await session.execute(_SNAPSHOT_TARGETS, parameters)
                    live_targets = (await session.execute(_LIVE_TARGETS, parameters)).mappings().all()
                    confirmed = await self._gateway.logout(credentials)
                    await self._record_outcome(session, principal, parameters,
                                               status="completed" if confirmed else "unknown",
                                               confirmed_targets=live_targets if confirmed else None)
                    if confirmed:
                        outcome = AuthLogoutResult(outcome="provider_confirmed")
        if outcome is None:
            # Raise after committing the sanitized unknown receipt and events.
            raise VersionedApiError(503, "LOGOUT_UNCONFIRMED", "Could not confirm sign out. Please try again.",
                                    headers={"Retry-After": "1", "Cache-Control": "private, no-store"})
        return outcome

    @staticmethod
    async def _account_lock(session: AsyncSession, user_id: UUID) -> None:
        await session.execute(_ACCOUNT_LOCK, {"key": f"security-auth:{user_id}"})

    @staticmethod
    def _validate_operation(operation, principal: InteractiveUserPrincipal, scope: str) -> None:
        if operation is None or (operation["user_id"], operation["provider_session_id"], operation["scope"]) != (
            principal.user_id, principal.claims.provider_session_id, scope,
        ):
            raise VersionedApiError(409, "LOGOUT_OPERATION_CONFLICT", "This sign-out operation belongs to a different request.")

    @staticmethod
    async def _record_outcome(session: AsyncSession, principal: InteractiveUserPrincipal,
                              parameters: dict[str, str], *, status: str,
                              confirmed_targets: Sequence[Mapping] | None = None) -> None:
        await session.execute(_UPDATE_OPERATION, {**parameters, "status": status})
        targets = confirmed_targets if confirmed_targets is not None else (
            await session.execute(_TARGETS, parameters)).mappings().all()
        name = (await session.execute(_ACTOR_NAME, parameters)).scalar_one_or_none()
        display_name = "".join(char for char in name if ord(char) >= 32)[:200] if isinstance(name, str) else None
        for target in targets:
            org_id = target["org_id"]
            event_type = "auth_logout_unknown" if status != "completed" else (
                "auth_logout_completed" if target["is_initiating"] else "auth_session_revoked")
            # IDs are private correlation facts. Do not expose a provider session
            # ID as resource_id or metadata in an administrator's projection.
            source = sha256(f"{parameters['operation']}:{org_id}:{target['provider_session_id']}:{event_type}".encode()).hexdigest()
            await session.execute(_BIND_ORGANIZATION, {"org": str(org_id)})
            if not (await session.execute(_ORGANIZATION_OPERATIONAL, {"org": str(org_id)})).scalar_one():
                continue
            try:
                async with session.begin_nested():
                    await append_security_audit_event(
                        session, org_id=org_id, event_type=event_type, source_key=f"logout:{source}",
                        actor_user_id=principal.user_id, target_user_id=principal.user_id,
                        actor_display_name=display_name or None, target_display_name=display_name or None,
                        resource_type="session", operation_id=UUID(parameters["operation"]),
                        metadata={"logout_scope": "global", "operation_id": parameters["operation"]},
                    )
            except DBAPIError as error:
                # A target can retire or be erased after the provider snapshot.
                # Skip only a demonstrably obsolete organization after a row-wall
                # or FK refusal. Any other audit failure keeps the receipt pending.
                if getattr(error.orig, "sqlstate", None) not in {"42501", "23503"}:
                    raise
                if (await session.execute(_ORGANIZATION_OPERATIONAL, {"org": str(org_id)})).scalar_one():
                    raise
