"""Record only server-authorized, committed session access to an organization."""
from __future__ import annotations

from hashlib import sha256

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer
from app.core.unit_of_work import activate_app_request_executor
from app.repositories.organization_project import OrganizationProjectRepository
from app.services.security_audit import append_security_audit_event, audit_display_name


_EXISTS = text("""select 1 from private.auth_session_org_access
    where org_id=cast(:org as uuid) and provider_session_id=cast(:session as uuid)
      and user_id=cast(:user as uuid)""")
_INSERT = text("""insert into private.auth_session_org_access
    (org_id,provider_session_id,user_id,authentication_method,authenticated_at)
    values(cast(:org as uuid),cast(:session as uuid),cast(:user as uuid),:method,:authenticated_at)
    on conflict (org_id,provider_session_id) do nothing returning first_accessed_at""")


async def record_organization_session_access(session: AsyncSession, principal: InteractiveUserPrincipal) -> None:
    """Called after successful policy evaluation, before the final expiry check.

    Bindings and their public facts commit together. In a repeatable-read query,
    another tab may win the unique binding insert after our snapshot. PostgreSQL
    then raises 40001 for that INSERT; its winner has already committed both
    records. Roll back only that insert savepoint and keep the authorized read.
    All other failures, including failure to append the fact, abort the request.
    """
    if principal.requested_org_id is None or principal.claims.provider_session_id is None:
        return
    parameters = {"org": str(principal.requested_org_id),
                  "session": str(principal.claims.provider_session_id), "user": str(principal.user_id),
                  "method": principal.claims.authentication_method,
                  "authenticated_at": principal.claims.authenticated_at}
    if (await session.execute(_EXISTS, parameters)).scalar_one_or_none() is not None:
        return
    if not session.info.get("kyumi.authorized_org_access"):
        # Successful tenant reads can use a policy-derived SQL scope without
        # calling a per-row authorizer (including empty catalog pages). Confirm
        # the existing organization read policy; never infer it from membership.
        # This hook runs only after the operation returned successfully.
        policy = await OrganizationProjectRepository().load_organization_policy(
            session, principal, principal.requested_org_id, "org.read"
        )
        decision = await TransactionPolicyAuthorizer().evaluate_in_transaction(session, policy.request)
        if not decision.allowed:
            return
    await activate_app_request_executor(session)
    # Serialize first-access persistence with the logout target snapshot. A
    # later valid JWT access is a new observation, never a retroactive logout.
    await session.execute(text("select pg_advisory_xact_lock(hashtextextended(:key,0))"),
                          {"key": f"security-auth:{principal.user_id}"})
    try:
        async with session.begin_nested():
            occurred_at = (await session.execute(_INSERT, parameters)).scalar_one_or_none()
    except DBAPIError as exc:
        if getattr(exc.orig, "sqlstate", None) == "40001":
            return
        raise
    if occurred_at is None:
        return
    name = (await session.execute(text("select full_name from public.profiles where id=cast(:user as uuid)"),
                                  {"user": str(principal.user_id)})).scalar_one_or_none()
    snapshot = audit_display_name(name) if isinstance(name, str) else None
    source = sha256(f"{parameters['org']}:{parameters['session']}".encode()).hexdigest()
    await append_security_audit_event(
        session, org_id=principal.requested_org_id, event_type="org_session_access_started",
        actor_user_id=principal.user_id, actor_display_name=snapshot or None,
        target_user_id=principal.user_id, target_display_name=snapshot or None,
        resource_type="session", source_key=f"session-org:{source}", occurred_at=occurred_at,
        metadata={"authentication_method": principal.claims.authentication_method,
                  "authenticated_at": principal.claims.authenticated_at},
    )
