from __future__ import annotations

import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass

from sqlalchemy import bindparam, cast, select, text
from sqlalchemy.dialects.postgresql import UUID as PostgresUUID
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal, Principal, TenantContextMode
from app.core.product_analytics import send_deferred_product_events
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.models.tenancy import OrganizationMember
from app.repositories.project_guests import (
    GUEST_REQUIRED_COMMENT_PROJECTS,
    GUEST_REQUIRED_PROJECTS,
    active_guest_access_statement,
    load_guest_comment_project_expiries,
    load_guest_project_ids,
)


# Set on a session whose transaction serves an API key's request: it reads only,
# so it never enters the request executor, the role every write needs
# (kyumi-app#128).
_API_KEY_READ_ONLY = "kyumi.api_key_read_only"
_TEMPORARY_PRINCIPAL = "kyumi.temporary_principal"


class PrincipalContextError(RuntimeError):
    pass


class TenantContextError(PrincipalContextError):
    """Stable fail-closed tenant-selection failure surfaced at the API boundary."""

    status_code = 403
    code = "ORG_CONTEXT_NOT_AVAILABLE"
    message = "That organization is not available to this account."


@dataclass(frozen=True)
class AppliedPrincipalContext:
    backend_pid: int
    session_user: str
    current_user: str
    organization_id: str | None
    access_kind: str


_APPLY_IDENTITY_CONTEXT = text(
    """
    select
      pg_backend_pid() as backend_pid,
      session_user,
      current_user,
      set_config('request.jwt.claim.sub', :subject, true),
      set_config('request.jwt.claim.role', 'authenticated', true),
      set_config('request.jwt.claims', :claims, true),
      set_config('app.current_user_id', :subject, true),
      set_config('app.current_org_id', '', true),
      set_config('app.current_access_kind', 'context_bootstrap', true),
      set_config('app.current_grant_id', '', true)
    """
)

_RESOLVE_TENANT_CONTEXT = select(
    select(OrganizationMember.id).where(
        OrganizationMember.user_id == cast(bindparam("subject"), PostgresUUID),
        OrganizationMember.org_id == cast(bindparam("organization_id"), PostgresUUID),
    ).exists().label("is_member"),
    # Reuse the canonical current-grant predicate. A persisted acceptance is
    # historical evidence, not authority once its source expires or is revoked.
    active_guest_access_statement(
        cast(bindparam("subject"), PostgresUUID),
        cast(bindparam("organization_id"), PostgresUUID),
    ).exists().label("has_guest_binding"),
)

_APPLY_TENANT_CONTEXT = text(
    """
    select
      set_config('app.current_org_id', :organization_id, true),
      set_config('app.current_access_kind', :access_kind, true),
      set_config('app.current_grant_id', :grant_id, true)
    """
)


_ACTIVE_API_CREDENTIAL = text("""
    select exists (
      select 1 from public.org_api_keys k
      join public.org_api_key_sessions s on s.org_id=k.org_id and s.api_key_id=k.id
      where k.id=cast(:key_id as uuid) and s.id=cast(:session_id as uuid)
        and k.org_id=cast(:organization_id as uuid) and k.user_id=cast(:subject as uuid)
        and k.revoked_at is null
        and (k.expires_at is null or k.expires_at > clock_timestamp())
        and s.status='approved' and s.expires_at > clock_timestamp()
    )
""")


async def revalidate_api_credential(session: AsyncSession, principal: Principal) -> None:
    """Authentication may precede a database wait; verify the credential again."""
    credential = getattr(principal, "credential", None)
    if credential is None:
        return
    connection = await session.connection()
    active = (await connection.execute(_ACTIVE_API_CREDENTIAL, {
        "key_id": str(credential.key_id),
        "session_id": str(credential.session_id),
        "organization_id": str(principal.requested_org_id),
        "subject": str(principal.user_id),
    })).scalar_one()
    if not active:
        raise VersionedApiError(401, "API_KEY_INVALID", "That API key is not valid.")


def bounded_interactive_claims(principal: InteractiveUserPrincipal) -> dict[str, str]:
    claims = {
        "sub": str(principal.user_id),
        "role": "authenticated",
    }
    issuer = principal.claims.issuer
    if issuer is not None:
        if not issuer or len(issuer) > 255 or any(ord(char) < 32 for char in issuer):
            raise PrincipalContextError("The validated issuer claim is not usable.")
        claims["iss"] = issuer
    return claims


async def apply_transaction_principal(
    session: AsyncSession,
    principal: Principal,
) -> AppliedPrincipalContext:
    """Apply provider-compatible identity to this session's active transaction."""

    if not isinstance(principal, InteractiveUserPrincipal):
        raise PrincipalContextError(
            "This transaction requires an interactive user Principal."
        )
    if not session.in_transaction():
        raise PrincipalContextError("Principal context requires an active transaction.")

    if principal.tenant_context_mode is TenantContextMode.UNSPECIFIED:
        raise PrincipalContextError(
            "Interactive transactions require an explicit tenant-context mode."
        )
    if principal.credential is not None:
        session.info[_API_KEY_READ_ONLY] = True

    claims = json.dumps(
        bounded_interactive_claims(principal),
        sort_keys=True,
        separators=(",", ":"),
    )
    connection = await session.connection()
    try:
        identity_row = (
            await connection.execute(
                _APPLY_IDENTITY_CONTEXT,
                {"subject": str(principal.user_id), "claims": claims},
            )
        ).one()

        if principal.tenant_context_mode is TenantContextMode.BOOTSTRAP:
            return AppliedPrincipalContext(
                backend_pid=int(identity_row.backend_pid),
                session_user=str(identity_row.session_user),
                current_user=str(identity_row.current_user),
                organization_id=None,
                access_kind="context_bootstrap",
            )

        organization_id = principal.requested_org_id
        if organization_id is None:
            raise PrincipalContextError(
                "A tenant-scoped transaction requires an organization selector."
            )

        affiliation = (
            await connection.execute(
                _RESOLVE_TENANT_CONTEXT,
                {
                    "subject": str(principal.user_id),
                    "organization_id": str(organization_id),
                },
            )
        ).one()

        # Tenant containment requires current authority too. Project policy
        # further narrows which resources and operations the guest can access.
        is_member = bool(affiliation.is_member)
        if not is_member and not bool(affiliation.has_guest_binding):
            raise TenantContextError()
        access_kind = "member" if is_member else "project_guest"
        session.info["kyumi.project_guest"] = not is_member
        if not is_member:
            session.info[_TEMPORARY_PRINCIPAL] = principal
        grant_id = ""

        await connection.execute(
            _APPLY_TENANT_CONTEXT,
            {
                "organization_id": str(organization_id),
                "access_kind": access_kind,
                "grant_id": grant_id,
            },
        )
        await revalidate_api_credential(session, principal)
    except RuntimeDatabaseError:
        raise
    except TenantContextError:
        raise
    except PrincipalContextError:
        raise
    except VersionedApiError:
        raise
    except Exception as error:
        raise PrincipalContextError(
            "Unable to apply database Principal context."
        ) from error

    return AppliedPrincipalContext(
        backend_pid=int(identity_row.backend_pid),
        session_user=str(identity_row.session_user),
        current_user=str(identity_row.current_user),
        organization_id=str(organization_id),
        access_kind=access_kind,
    )


async def revalidate_temporary_tenant_context(session: AsyncSession) -> None:
    """Do not let an awaited operation outlive a temporary tenant affiliation."""

    principal = (getattr(session, "info", None) or {}).get(_TEMPORARY_PRINCIPAL)
    if principal is None:
        return
    connection = await session.connection()
    affiliation = (await connection.execute(_RESOLVE_TENANT_CONTEXT, {
        "subject": str(principal.user_id),
        "organization_id": str(principal.requested_org_id),
    })).one()
    if not affiliation.is_member and not affiliation.has_guest_binding:
        raise TenantContextError()
    if affiliation.is_member:
        return
    # A longer grant to project B must not keep a transaction on expired
    # project A alive. Recheck each temporary scope that its policies consumed.
    required_projects = session.info.get(GUEST_REQUIRED_PROJECTS, set())
    if required_projects and not required_projects.issubset(
        await load_guest_project_ids(session, principal)
    ):
        raise TenantContextError()
    required_comments = session.info.get(GUEST_REQUIRED_COMMENT_PROJECTS, set())
    if required_comments and not required_comments.issubset(
        await load_guest_comment_project_expiries(session, principal)
    ):
        raise TenantContextError()


async def activate_app_request_executor(session: AsyncSession) -> None:
    """Enter the NOLOGIN mutation role after backend policy allows a command."""

    if not session.in_transaction():
        raise PrincipalContextError("Request execution requires an active transaction.")
    if (getattr(session, "info", None) or {}).get(_API_KEY_READ_ONLY):
        raise VersionedApiError(403, "API_KEY_READ_ONLY", "An API key can only read.")
    await revalidate_temporary_tenant_context(session)
    await session.execute(text("set local role app_request_executor"))
    row = (await session.execute(text("select session_user, current_user"))).one()
    if row.session_user != "app_runtime" or row.current_user != "app_request_executor":
        raise PrincipalContextError("Database request executor is not active.")


async def _verify_guest_scope(session, principal, original_links, checks):
    from app.repositories.guest_node_scope import refresh_guest_grants
    scope = await refresh_guest_grants(session, principal)
    # Collections may contain data from several independent grants. A surviving
    # link cannot validate rows collected from a different source that ended.
    if original_links - {grant.link_id for grant in scope.active_grants}:
        raise VersionedApiError(403, "GUEST_ACCESS_ENDED", "Shared node access is no longer available.")
    for project_id, target, action in checks:
        if scope.for_project(project_id).expiry(comment=action == "threads.comment", **target) is None:
            raise VersionedApiError(403, "GUEST_ACCESS_ENDED", "Shared node access is no longer available.")
    if checks:
        session.info["kyumi.authorized_org_access"] = True


async def _record_session_access_if_applicable(session: AsyncSession, principal: Principal) -> None:
    if (
        isinstance(principal, InteractiveUserPrincipal)
        and principal.credential is None
        and principal.tenant_context_mode is TenantContextMode.REQUIRED
        and principal.claims.provider_session_id is not None
    ):
        from app.services.auth_audit import record_organization_session_access

        await record_organization_session_access(session, principal)


@asynccontextmanager
async def principal_transaction(
    database: RuntimeDatabase,
    principal: Principal,
    *,
    repeatable_read: bool = False,
) -> AsyncIterator[AsyncSession]:
    final_guest_read = None
    fresh_api_read = repeatable_read and getattr(principal, "credential", None) is not None
    async with database.session() as session:
        async with session.begin():
            if repeatable_read:
                # One multi-query catalog read sees one coherent data snapshot.
                await session.execute(text("set transaction isolation level repeatable read"))
            await apply_transaction_principal(session, principal)
            if repeatable_read and (fresh_api_read or session.info.get("kyumi.project_guest")):
                # The fresh authorization check happens after this snapshot
                # closes, so no business write may commit before that check.
                await session.execute(text("set transaction read only"))
            if session.info.get("kyumi.project_guest"):
                from app.repositories.guest_node_scope import SCOPE_KEY, load_guest_node_scope
                session.info[SCOPE_KEY] = await load_guest_node_scope(session, principal)
                original_guest_links = {grant.link_id for grant in session.info[SCOPE_KEY].active_grants}
            yield session
            # Expiry applies to every temporary tenant and API credential,
            # independently of the more specific shared-node boundary below.
            await revalidate_temporary_tenant_context(session)
            if session.info.get("kyumi.project_guest"):
                checks = tuple(session.info.get("kyumi.guest_node_checks", []))
                if repeatable_read:
                    final_guest_read = (
                        session.info[SCOPE_KEY],
                        original_guest_links,
                        checks,
                        bool(session.info.get("kyumi.authorized_org_access")),
                    )
                else:
                    await _verify_guest_scope(session, principal, original_guest_links, checks)
            if final_guest_read is None:
                await _record_session_access_if_applicable(session, principal)
                # Include any wait while establishing audit provenance. A deadline
                # passing during that wait invalidates the business work and its fact.
                await revalidate_temporary_tenant_context(session)
            await revalidate_api_credential(session, principal)
        # Reached only after a successful commit: a body exception or a failed commit skips it,
        # so rolled-back work sends no product events (add-product-analytics D3). A no-op when
        # nothing was queued, and it never raises.
        send_deferred_product_events(session)
    if final_guest_read is not None or fresh_api_read:
        # Repeatable-read cannot see later revocation. Close the read session
        # before borrowing a connection for fresh authorization, avoiding pool
        # deadlocks from nested sessions. No collected response leaves this
        # context until node grants and API credential validity are rechecked.
        async with database.session() as session:
            async with session.begin():
                await apply_transaction_principal(session, principal)
                if final_guest_read is not None:
                    scope, original_links, checks, authorized_org_access = final_guest_read
                    session.info[SCOPE_KEY] = scope
                    if authorized_org_access:
                        session.info["kyumi.authorized_org_access"] = True
                    await _verify_guest_scope(session, principal, original_links, checks)
                    await _record_session_access_if_applicable(session, principal)
                    await revalidate_temporary_tenant_context(session)
                await revalidate_api_credential(session, principal)
