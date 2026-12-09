from __future__ import annotations

import json
import secrets
import smtplib
import unicodedata
from datetime import UTC, datetime, timedelta
from typing import Any, Awaitable, Callable, TypeVar
from uuid import UUID, uuid4

from sqlalchemy import func, select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import (
    TransactionPolicyAuthorizer,
    require_allowed,
)
from app.authorization.projections import build_registry_projection
from app.authorization.registry import (
    AssignmentRule,
    DEFAULT_POLICY_REGISTRY,
    PolicyScope,
)
from app.core.observability import OperationalLogger
from app.core.product_analytics import (
    OrganizationCreated,
    OrgInviteSent,
    OrgMemberJoined,
    defer_product_event,
)
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import (
    activate_app_request_executor,
    principal_transaction,
)
from app.models.tenancy import (
    Organization,
    OrganizationInvite,
    OrganizationMember,
    Profile,
)
from app.repositories.drafts import DraftRepositoryError
from app.repositories.member_removal import removal_preview, remove_member_work
from app.repositories.organization_project import OrganizationProjectRepository
from app.repositories.project_guests import active_guest_access_statement, share_links
from app.repositories.invite_operations import (
    begin_invite_mail_attempt, finish_invite_mail_attempt, invite_mail_outcome,
    invite_receipt, invite_request_hash, store_invite_receipt,
)
from app.schemas.organizations import (
    AuthContextProjection,
    InviteLifetime,
    InviteResolutionProjection,
    MemberRemovalPreviewProjection,
    ProfileProjection,
)
from app.services.drafts import _RACE_SQLSTATES, draft_refusal
from app.services.invite_email import InviteMailer
from app.services.security_audit import append_security_audit_event, audit_display_name
from app.services.mailer import failure_code


_BOOTSTRAP_ORGANIZATION = text(
    "select private.bootstrap_organization(:name, :slug) as payload"
)
# The caller's own organization under a slug, in the shape the kernel answers.
_BOOTSTRAPPED_ORGANIZATION = text(
    """
    select to_jsonb(organization) as payload
    from public.organizations as organization
    join public.org_members as member on member.org_id = organization.id
    where member.user_id = cast(:user_id as uuid)
      and organization.slug = :slug
    """
)
_RESOLVE_INVITE = text(
    "select private.resolve_organization_invite(:token) as payload"
)
_ACCEPT_INVITE = text(
    """select private.accept_organization_invite(
      :token, cast(:expected_role_key as text), cast(:expected_inviter_user_id as uuid),
      cast(:expected_inviter_membership_id as uuid), cast(:expected_inviter_role_key as text)
    ) as payload"""
)
_LOCK_ORGANIZATION_OWNER = text(
    "select pg_advisory_xact_lock(hashtextextended(:key, 0))"
)
_INSERT_MEMBERSHIP_AUDIT = text(
    """
    insert into public.org_membership_audit (
      org_id, invite_id, actor_user_id, target_user_id, target_email,
      action, before_role_key, after_role_key
    ) values (
      cast(:org_id as uuid), cast(:invite_id as uuid), cast(:actor_user_id as uuid),
      cast(:target_user_id as uuid), cast(:target_email as text), :action,
      cast(:before_role_key as text), cast(:after_role_key as text)
    )
    returning id
    """
)

T = TypeVar("T")
# A removal that lost a race to a draft write or a send (contract section 6).
_REMOVAL_RACE = ("REMOVAL_STATE_CONFLICT", "The org changed. Try again.")

# An invite link lasts 1 week unless its inviter chose otherwise, from 1 hour
# to 30 days (kyumi-app#126).
_INVITE_LIFETIME_DEFAULT = timedelta(weeks=1)
_INVITE_LIFETIME_MIN = timedelta(hours=1)
_INVITE_LIFETIME_MAX = timedelta(days=30)

logger = OperationalLogger(__name__)


# Besides letters, digits and spaces, the punctuation company names carry:
# "Smith & Sons", "Acme Inc.", "O'Brien Machining", "Kyumi-Tech (EU)". ’ is
# the apostrophe phones and Macs type for '.
_ORGANIZATION_NAME_PUNCTUATION = frozenset("-&.',()\u2019")
# The most characters a name holds, counted after trimming and squeezing, so
# spaces that are squeezed away do not count against it.
ORGANIZATION_NAME_LIMIT = 200


def _joined_membership(raw: Any, member_of: set[UUID]) -> tuple[UUID, str] | None:
    """The organization and role an invite acceptance joined, or None when the person was
    already a member (or the kernel's answer cannot be read; the caller still answers as
    before)."""

    try:
        value = json.loads(raw) if isinstance(raw, str) else raw
        org_id = UUID(str(value["org_id"]))
        role_key = str(value["role_key"])
    except (TypeError, KeyError, ValueError):
        return None
    return None if org_id in member_of else (org_id, role_key)


def _created_organization(raw: Any) -> UUID | None:
    """The id of the organization the bootstrap kernel answered (its `id`), or None when the
    answer cannot be read; the caller still answers as before."""

    try:
        value = json.loads(raw) if isinstance(raw, str) else raw
        return UUID(str(value["id"]))
    except (TypeError, KeyError, ValueError):
        return None


def _defer_organization_created(session: AsyncSession, raw: Any, actor_user_id: UUID) -> None:
    """`organization_created` under the new organization, in the transaction that made it
    (refine-product-analytics D8)."""

    org_id = _created_organization(raw)
    if org_id is not None:
        defer_product_event(session, OrganizationCreated(org_id=org_id, actor_user_id=actor_user_id))


def _is_letter_or_digit(character: str) -> bool:
    category = unicodedata.category(character)
    return category.startswith("L") or category == "Nd"


def organization_name(raw: str) -> str:
    """The name an organization is made under: trimmed, each run of
    whitespace one space. It holds letters of any script (with their marks),
    digits, spaces and the punctuation above, holds at most
    ORGANIZATION_NAME_LIMIT characters once cleaned, and starts with a letter
    or a digit. Whether another organization has it is the database's to say."""
    name = " ".join(raw.split())
    if not name:
        raise VersionedApiError(422, "ORG_NAME_INVALID", "Enter an organization name.")
    if len(name) > ORGANIZATION_NAME_LIMIT:
        raise VersionedApiError(
            422, "ORG_NAME_INVALID", f"Use {ORGANIZATION_NAME_LIMIT} characters or fewer."
        )
    if not _is_letter_or_digit(name[0]):
        raise VersionedApiError(
            422, "ORG_NAME_INVALID", "Start the organization name with a letter or number."
        )
    for character in name:
        if not (
            _is_letter_or_digit(character)
            or unicodedata.category(character).startswith("M")
            or character == " "
            or character in _ORGANIZATION_NAME_PUNCTUATION
        ):
            raise VersionedApiError(
                422,
                "ORG_NAME_INVALID",
                "Use only letters, numbers, spaces and - & . ' ’ , ( ) in an organization name.",
            )
    return name


def _operation_slug(user_id: UUID, operation_id: UUID) -> str:
    """The slug of an organization created without one. It carries the
    operation, so a retried create finds the organization it already made."""
    return f"org-{user_id.hex[:8]}-{operation_id.hex[:16]}"


def invite_lifetime(expires_in: InviteLifetime | None) -> timedelta:
    """The lifetime an invite's link gets, or 422 INVITE_EXPIRY_INVALID outside
    1 hour to 30 days. The server's clock sets the expiry from it."""
    if expires_in is None:
        return _INVITE_LIFETIME_DEFAULT
    lifetime = timedelta(**{expires_in.unit: expires_in.value})
    if not _INVITE_LIFETIME_MIN <= lifetime <= _INVITE_LIFETIME_MAX:
        raise VersionedApiError(
            422,
            "INVITE_EXPIRY_INVALID",
            "An invite link can last from 1 hour to 30 days.",
        )
    return lifetime


class OrganizationService:
    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        repository: OrganizationProjectRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
        invite_mailer: InviteMailer | None = None,
    ) -> None:
        self._database = database
        self._repository = repository or OrganizationProjectRepository()
        self._authorizer = authorizer or TransactionPolicyAuthorizer()
        self._registry = DEFAULT_POLICY_REGISTRY
        self._invite_mailer = invite_mailer

    async def get_auth_context(
        self,
        principal: InteractiveUserPrincipal,
    ) -> AuthContextProjection:
        async def operation(session: AsyncSession) -> AuthContextProjection:
            profile = (
                await session.execute(
                    select(Profile).where(Profile.id == principal.user_id)
                )
            ).scalar_one_or_none()
            member_rows = (
                await session.execute(
                    select(OrganizationMember, Organization)
                    .join(Organization, Organization.id == OrganizationMember.org_id)
                    .where(OrganizationMember.user_id == principal.user_id)
                    .order_by(OrganizationMember.created_at, OrganizationMember.id)
                )
            ).all()
            org_memberships = []
            for membership, organization in member_rows:
                role = self._registry.role(membership.role_key)
                org_memberships.append(
                    {
                        "org_id": str(membership.org_id),
                        "org_name": organization.name,
                        "org_slug": organization.slug,
                        "role_key": role.key,
                        "permissions": sorted(role.action_keys),
                        "assignable_role_keys": self._assignable_org_role_keys(role.key),
                    }
                )

            # An accepted project share is an affiliation, not organization
            # membership. Recheck its live grant before exposing the org as a
            # usable workspace; ordinary member permissions still take priority.
            member_org_ids = {membership.org_id for membership, _ in member_rows}
            guest_organizations = (
                await session.execute(
                    active_guest_access_statement(principal.user_id)
                    .with_only_columns(
                        Organization.id, Organization.name, Organization.slug,
                        func.max(share_links.c.expires_at),
                    )
                    .group_by(Organization.id, Organization.name, Organization.slug)
                    .order_by(Organization.name, Organization.id)
                )
            ).all()
            guest_role = self._registry.role("org.guest")
            for org_id, name, slug, expires_at in guest_organizations:
                if org_id not in member_org_ids:
                    org_memberships.append(
                        {
                            "org_id": str(org_id),
                            "org_name": name,
                            "org_slug": slug,
                            "role_key": guest_role.key,
                            "guest_access_expires_at": expires_at.isoformat(),
                            "permissions": sorted(guest_role.action_keys),
                            "assignable_role_keys": [],
                        }
                    )

            has_no_organization = not org_memberships
            can_create_projects = has_no_organization or any(
                "project.create" in self._registry.role(membership.role_key).action_keys
                for membership, _ in member_rows
            )
            return AuthContextProjection.model_validate(
                {
                    "profile": None
                    if profile is None
                    else {
                        "full_name": profile.full_name,
                        "avatar_url": profile.avatar_url,
                    },
                    "org_memberships": org_memberships,
                    "capabilities": {
                        "canAccessProjects": True,
                        "canCreateProjects": can_create_projects,
                        "canAcceptInvites": True,
                        # Anyone signed in may create an organization,
                        # their first or another one.
                        "canBootstrapOrganization": True,
                    },
                    "policy_registry": build_registry_projection(),
                }
            )

        return await self._run(principal, operation)

    async def update_profile(
        self,
        principal: InteractiveUserPrincipal,
        *,
        full_name: str,
    ) -> ProfileProjection:
        async def operation(session: AsyncSession) -> ProfileProjection:
            # A person's own profile: the write targets only this principal,
            # and RLS enforces the same.
            await activate_app_request_executor(session)
            row = (
                await session.execute(
                    update(Profile)
                    .where(Profile.id == principal.user_id)
                    .values(full_name=full_name)
                    .returning(Profile.full_name, Profile.avatar_url)
                )
            ).one_or_none()
            if row is None:
                raise VersionedApiError(404, "PROFILE_NOT_FOUND", "Your profile was not found.")
            return ProfileProjection(full_name=row.full_name, avatar_url=row.avatar_url)

        return await self._run(principal, operation)

    async def bootstrap(
        self,
        principal: InteractiveUserPrincipal,
        *,
        name: str,
        slug: str | None,
        operation_id: UUID,
    ) -> dict[str, Any]:
        # Bootstrap is a narrow pre-affiliation atomic kernel. Normal
        # organization and project authorization below remains backend-owned.
        # Anyone signed in may create an organization, their first or another
        # one; the kernel no longer refuses an account that belongs to one.
        # The name is FastAPI's to check; the kernel refuses one another
        # organization already has (private.organization_names).
        name = organization_name(name)
        if slug is not None:
            # A slug the caller chose is its own guard: it is unique, so a retry
            # meets it and rolls back, its event with it.
            async def chosen(session: AsyncSession) -> Any:
                raw = (
                    await session.execute(
                        _BOOTSTRAP_ORGANIZATION, {"name": name, "slug": slug}
                    )
                ).scalar_one_or_none()
                _defer_organization_created(session, raw, principal.user_id)
                return raw

            return self._record(await self._run(principal, chosen))

        # A create whose answer was lost is retried under the same operation
        # id. Its slug comes from that id, so the retry answers the
        # organization the first attempt made instead of making a second; the
        # lock takes two attempts of one operation in turn.
        operation_slug = _operation_slug(principal.user_id, operation_id)

        async def operation(session: AsyncSession) -> Any:
            await session.execute(
                _LOCK_ORGANIZATION_OWNER,
                {"key": f"org_bootstrap:{principal.user_id}:{operation_id}"},
            )
            made = (
                await session.execute(
                    _BOOTSTRAPPED_ORGANIZATION,
                    {"user_id": str(principal.user_id), "slug": operation_slug},
                )
            ).scalar_one_or_none()
            if made is not None:
                # An earlier attempt's organization: no second `organization_created`.
                return made
            raw = (
                await session.execute(
                    _BOOTSTRAP_ORGANIZATION,
                    {"name": name, "slug": operation_slug},
                )
            ).scalar_one_or_none()
            _defer_organization_created(session, raw, principal.user_id)
            return raw

        return self._record(await self._run(principal, operation))

    async def list_members(
        self,
        principal: InteractiveUserPrincipal,
        organization_id: UUID,
    ) -> list[dict[str, Any]]:
        async def operation(session: AsyncSession) -> list[dict[str, Any]]:
            policy = await self._repository.load_organization_policy(
                session, principal, organization_id, "org.members.read"
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            rows = (
                await session.execute(
                    select(OrganizationMember, Profile)
                    .join(Profile, Profile.id == OrganizationMember.user_id, isouter=True)
                    .where(OrganizationMember.org_id == organization_id)
                    .order_by(OrganizationMember.created_at, OrganizationMember.id)
                )
            ).all()
            actor = policy.membership
            members = []
            for member, profile in rows:
                controls = self._member_controls(actor, member, principal.user_id)
                members.append(
                    {
                    "id": member.id,
                    "user_id": member.user_id,
                    "role_key": member.role_key,
                    "created_at": member.created_at,
                    "name": (
                        profile.full_name or profile.email or str(member.user_id)
                        if profile is not None
                        else str(member.user_id)
                    ),
                    "email": profile.email if profile is not None else "",
                    "avatar_url": profile.avatar_url if profile is not None else None,
                    **controls,
                }
                )
            return members

        return await self._run(principal, operation)

    async def list_invites(
        self,
        principal: InteractiveUserPrincipal,
        organization_id: UUID,
    ) -> list[dict[str, Any]]:
        async def operation(session: AsyncSession) -> list[dict[str, Any]]:
            policy = await self._repository.load_organization_policy(
                session, principal, organization_id, "org.members.invite"
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            rows = (
                await session.execute(
                    select(OrganizationInvite, Profile)
                    .join(Profile, Profile.id == OrganizationInvite.invited_by, isouter=True)
                    .where(OrganizationInvite.org_id == organization_id)
                    .order_by(OrganizationInvite.created_at.desc(), OrganizationInvite.id)
                )
            ).all()
            now = datetime.now(UTC)
            return [
                self._invite_projection(
                    invite,
                    inviter,
                    can_manage=(
                        invite.status == "pending"
                        and invite.expires_at > now
                        and policy.membership is not None
                        and invite.role_key in self._assignable_org_role_keys(policy.membership.role_key)
                    ),
                )
                for invite, inviter in rows
            ]

        return await self._run(principal, operation)

    async def create_invite(
        self,
        principal: InteractiveUserPrincipal,
        *,
        organization_id: UUID,
        email: str,
        role_key: str,
        expires_in: InviteLifetime | None = None,
        operation_id: UUID | None = None,
    ) -> dict[str, Any]:
        normalized_email = email.strip().lower()
        lifetime = invite_lifetime(expires_in)
        operation_id = operation_id or uuid4()
        request_hash = invite_request_hash(normalized_email, role_key, int(lifetime.total_seconds()))

        async def operation(session: AsyncSession) -> dict[str, Any]:
            policy = await self._repository.load_organization_policy(
                session,
                principal,
                organization_id,
                "org.members.invite",
                lock=True,
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            if policy.membership is None:
                raise VersionedApiError(403, "ORG_ACTION_FORBIDDEN", "That organization action is not available.")
            self._require_assignable_org_role(policy.membership.role_key, role_key)
            receipt = await invite_receipt(session, org_id=organization_id, actor_user_id=principal.user_id,
                                           operation_id=operation_id, request_hash=request_hash)
            if receipt is not None:
                invite = await session.get(OrganizationInvite, receipt["invite_id"])
                if invite is None or invite.org_id != organization_id:
                    raise VersionedApiError(409, "INVITE_OPERATION_UNAVAILABLE", "The original invitation is no longer available.")
                self._require_assignable_org_role(policy.membership.role_key, invite.role_key)
                inviter = await session.get(Profile, invite.invited_by) if invite.invited_by else None
                outcome = await invite_mail_outcome(session, org_id=organization_id, actor_user_id=principal.user_id, operation_id=operation_id)
                return {**self._invite_projection(invite, inviter, can_manage=invite.status == "pending" and invite.expires_at > datetime.now(UTC)),
                        "org_name": policy.organization.name if policy.organization else "", "_replayed": True,
                        "email_sent": outcome == "accepted", "email_status": outcome if outcome != "pending" else "unknown"}
            await session.execute(
                _LOCK_ORGANIZATION_OWNER,
                {"key": f"org_invite:{organization_id}:{normalized_email}"},
            )
            existing = (
                await session.execute(
                    select(OrganizationInvite)
                    .where(
                        OrganizationInvite.org_id == organization_id,
                        OrganizationInvite.email == normalized_email,
                        OrganizationInvite.status == "pending",
                    )
                )
            ).scalar_one_or_none()
            if existing is not None:
                self._require_assignable_org_role(policy.membership.role_key, existing.role_key)
            await activate_app_request_executor(session)
            now = datetime.now(UTC)
            before_state = {"role_key": existing.role_key, "expires_at": existing.expires_at} if existing is not None else {}
            if existing is None:
                invite = OrganizationInvite(
                    org_id=organization_id,
                    email=normalized_email,
                    role_key=role_key,
                    token=secrets.token_hex(32),
                    status="pending",
                    invited_by=principal.user_id,
                    expires_at=now + lifetime,
                    created_at=now,
                )
                session.add(invite)
            else:
                invite = existing
                invite.role_key = role_key
                invite.invited_by = principal.user_id
                invite.token = secrets.token_hex(32)
                invite.expires_at = now + lifetime
                invite.accepted_at = None
                invite.created_at = now
            await session.flush()
            await self._audit(
                session,
                org_id=organization_id,
                actor_user_id=principal.user_id,
                action="org_invite_resent" if existing is not None else "org_invite_created",
                invite_id=invite.id,
                target_email=normalized_email,
                after_role_key=role_key,
                before_state=before_state,
                after_state={"role_key": role_key, "expires_at": invite.expires_at},
            )
            await store_invite_receipt(session, org_id=organization_id, actor_user_id=principal.user_id,
                                       operation_id=operation_id, request_hash=request_hash, invite_id=invite.id)
            attempt_id = await begin_invite_mail_attempt(session, org_id=organization_id, actor_user_id=principal.user_id,
                operation_id=operation_id, invite_id=invite.id, email=normalized_email, resend=existing is not None)
            defer_product_event(
                session,
                OrgInviteSent(
                    org_id=organization_id,
                    actor_user_id=principal.user_id,
                    role_key=role_key,
                    resend=existing is not None,
                ),
            )
            inviter = await session.get(Profile, principal.user_id)
            organization = policy.organization
            return {
                **self._invite_projection(invite, inviter, can_manage=True),
                "org_name": organization.name if organization is not None else "",
                "_mail_attempt_id": attempt_id,
            }

        created = await self._run(principal, operation)
        # After the commit, so a delivery failure never takes the invite with it; the
        # inviter can still copy the link (#94).
        if created.pop("_replayed", False):
            return created
        attempt_id = created.pop("_mail_attempt_id", None)
        created["email_sent"] = await self._send_invite_email(created)
        outcome, error_code = created.pop("_email_outcome", "unknown"), created.pop("_email_error_code", None)
        created["email_status"] = outcome
        if attempt_id is not None:
            async def finish(session):
                await activate_app_request_executor(session)
                await finish_invite_mail_attempt(session, org_id=organization_id, actor_user_id=principal.user_id,
                    attempt_id=attempt_id, outcome=outcome, error_code=error_code)
            try:
                await self._run(principal, finish)
            except Exception:
                # The invitation committed and SMTP may have accepted it. A retry must
                # never send again merely because outcome persistence was interrupted.
                logger.warning("Invite email outcome could not be recorded.", event="org_invite.email_outcome_unknown")
                created["email_status"] = "unknown"
        return created

    async def withdraw_invite(
        self,
        principal: InteractiveUserPrincipal,
        *,
        organization_id: UUID,
        invite_id: UUID,
    ) -> dict[str, Any]:
        """Withdraw an invite for a currently assignable, lower-ranked role,
        while it is pending and unexpired. The row stays, revoked, so its link
        no longer resolves or accepts (the kernels answer only pending invites),
        and a retry answers the withdrawn invite as it is."""

        async def operation(session: AsyncSession) -> dict[str, Any]:
            policy = await self._repository.load_organization_policy(
                session,
                principal,
                organization_id,
                "org.members.invite",
                lock=True,
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            if policy.membership is None:
                raise VersionedApiError(403, "ORG_ACTION_FORBIDDEN", "That organization action is not available.")
            await activate_app_request_executor(session)
            invite = (
                await session.execute(
                    select(OrganizationInvite)
                    .where(
                        OrganizationInvite.org_id == organization_id,
                        OrganizationInvite.id == invite_id,
                    )
                    .with_for_update()
                )
            ).scalar_one_or_none()
            if invite is None:
                raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "The organization invite was not found.")
            self._require_assignable_org_role(policy.membership.role_key, invite.role_key)
            if invite.status != "revoked":
                if invite.status != "pending" or invite.expires_at <= datetime.now(UTC):
                    raise VersionedApiError(
                        409,
                        "INVITE_NOT_PENDING",
                        "That invite is no longer pending, so it cannot be withdrawn.",
                    )
                invite.status = "revoked"
                await session.flush()
                await self._audit(
                    session,
                    org_id=organization_id,
                    actor_user_id=principal.user_id,
                    action="org_invite_withdrawn",
                    invite_id=invite.id,
                    target_email=invite.email,
                    before_role_key=invite.role_key,
                )
            inviter = (
                await session.get(Profile, invite.invited_by)
                if invite.invited_by is not None
                else None
            )
            return self._invite_projection(invite, inviter, can_manage=False)

        return await self._run(principal, operation)

    async def _send_invite_email(self, invite: dict[str, Any]) -> bool:
        if self._invite_mailer is None:
            invite["_email_outcome"] = "failed"
            invite["_email_error_code"] = "mailer_disabled"
            return False
        try:
            await self._invite_mailer.send_invite(
                to=invite["email"],
                org_name=invite["org_name"],
                inviter_name=invite["invited_by_name"] or "",
                token=invite["token"],
                expires_at=invite["expires_at"],
            )
        except Exception as error:  # SMTP, TLS, DNS or timeout: the invite stands.
            # An explicit SMTP rejection is known; a disconnect/timeout may
            # happen after the provider accepted DATA, so preserve uncertainty.
            invite["_email_outcome"] = "failed" if isinstance(error, (smtplib.SMTPRecipientsRefused, smtplib.SMTPResponseException, ConnectionRefusedError)) else "unknown"
            invite["_email_error_code"] = failure_code(error)
            logger.warning(
                "Organization invite email failed.",
                event="org_invite.email_failed",
                invite_id=str(invite["id"]),
                org_id=str(invite["org_id"]),
                error_code=invite["_email_error_code"],
            )
            return False
        logger.info(
            "Organization invite email sent.",
            event="org_invite.email_sent",
            invite_id=str(invite["id"]),
            org_id=str(invite["org_id"]),
        )
        invite["_email_outcome"] = "accepted"
        return True

    async def resolve_invite(self, token: str) -> dict[str, Any] | None:
        try:
            async with self._database.session() as session:
                async with session.begin():
                    raw = (
                        await session.execute(_RESOLVE_INVITE, {"token": token})
                    ).scalar_one_or_none()
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise self._failure(error) from error
        if raw is None:
            return None
        facts = self._record(raw)
        if facts["status"] != "pending" or datetime.fromisoformat(str(facts["expires_at"]).replace("Z", "+00:00")) <= datetime.now(UTC):
            return None
        # The resolver's extra facts are private inputs for acceptance, never
        # information exposed to an anonymous token holder.
        return {key: facts[key] for key in InviteResolutionProjection.model_fields}

    async def accept_invite(
        self,
        principal: InteractiveUserPrincipal,
        token: str,
    ) -> dict[str, Any]:
        # Acceptance is the second narrow pre-affiliation atomic kernel. The kernel answers the
        # same for a join, an invite already accepted and a person already a member, so the
        # person's memberships are read first and only a new one is a join
        # (add-product-analytics D3).
        async def operation(session: AsyncSession) -> Any:
            member_of = set(
                (
                    await session.execute(
                        select(OrganizationMember.org_id).where(
                            OrganizationMember.user_id == principal.user_id
                        )
                    )
                ).scalars()
            )
            resolved = (await session.execute(_RESOLVE_INVITE, {"token": token})).scalar_one_or_none()
            expected: dict[str, Any] = {
                "token": token, "expected_role_key": None, "expected_inviter_user_id": None,
                "expected_inviter_membership_id": None, "expected_inviter_role_key": None,
            }
            if resolved is not None:
                facts = self._record(resolved)
                # Accepted retries and invitations for an existing member do
                # not grant new authority. The kernel preserves their role.
                if facts["status"] == "pending" and UUID(str(facts["org_id"])) not in member_of:
                    actor_role_key = facts.get("inviter_role_key")
                    actor_role = self._registry.roles.get(actor_role_key)
                    if actor_role is None or "org.members.invite" not in actor_role.action_keys:
                        raise VersionedApiError(403, "INVITE_AUTHORITY_REVOKED", "The inviter can no longer grant this organization role.")
                    self._require_assignable_org_role(actor_role_key, facts["role_key"])
                    expected.update(
                        expected_role_key=facts["role_key"],
                        expected_inviter_user_id=facts["invited_by"],
                        expected_inviter_membership_id=facts["inviter_membership_id"],
                        expected_inviter_role_key=actor_role_key,
                    )
            raw = (await session.execute(_ACCEPT_INVITE, expected)).scalar_one_or_none()
            joined = _joined_membership(raw, member_of)
            if joined is not None:
                org_id, role_key = joined
                defer_product_event(
                    session,
                    OrgMemberJoined(org_id=org_id, actor_user_id=principal.user_id, role_key=role_key),
                )
            return raw

        return self._record(await self._run(principal, operation))

    async def remove_member_preview(
        self,
        principal: InteractiveUserPrincipal,
        *,
        organization_id: UUID,
        user_id: UUID,
    ) -> MemberRemovalPreviewProjection:
        """What removing this person would take, for the owner's confirm
        (R102, R172, R237, R238; contract section 4.7): judged as the removal
        is, read under no lock."""

        async def operation(session: AsyncSession) -> MemberRemovalPreviewProjection:
            policy = await self._repository.load_organization_policy(
                session, principal, organization_id, "org.members.remove"
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            target = await self._removable_member(
                session, principal, policy.membership, organization_id, user_id
            )
            return MemberRemovalPreviewProjection.model_validate(
                await removal_preview(
                    session, organization_id=organization_id, user_id=target.user_id
                )
            )

        return await self._run(principal, operation)

    async def update_member_role(
        self,
        principal: InteractiveUserPrincipal,
        *,
        organization_id: UUID,
        user_id: UUID,
        role_key: str,
    ) -> dict[str, Any]:
        """Change a lower-ranked member without changing organization ownership.

        Guest access is managed through project grants, never this endpoint.
        """
        async def operation(session: AsyncSession) -> dict[str, Any]:
            policy = await self._repository.load_organization_policy(
                session, principal, organization_id, "org.members.manage", lock=True,
            )
            require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
            if policy.membership is None:
                raise VersionedApiError(403, "ORG_ACTION_FORBIDDEN", "That organization action is not available.")
            self._require_assignable_org_role(policy.membership.role_key, role_key)
            await session.execute(_LOCK_ORGANIZATION_OWNER, {"key": f"org_owner:{organization_id}"})
            await activate_app_request_executor(session)
            target = await self._removable_member(
                session, principal, policy.membership, organization_id, user_id, lock=True,
            )
            if target.role_key != role_key:
                before_role_key = target.role_key
                target.role_key = role_key
                await session.flush()
                await self._audit(
                    session, org_id=organization_id, actor_user_id=principal.user_id,
                    target_user_id=user_id, action="org_member_role_changed",
                    before_role_key=before_role_key, after_role_key=role_key,
                )
            return {"user_id": user_id, "role_key": target.role_key}

        return await self._run(principal, operation)

    async def remove_member(
        self,
        principal: InteractiveUserPrincipal,
        *,
        organization_id: UUID,
        user_id: UUID,
        operation_id: UUID,
    ) -> dict[str, Any]:
        """Remove a lower-ranked person. Before their membership goes,
        their drafts are deleted, the asks they sent withdrawn, the asks
        waiting on them sent back, their open tasks scrapped and their
        mention rows dropped, all under the one Operation-ID (R102, R160,
        R172, R237, R238; contract section 4.7)."""

        async def operation(session: AsyncSession) -> dict[str, Any]:
            policy = await self._repository.load_organization_policy(
                session, principal, organization_id, "org.members.remove", lock=True
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            await session.execute(
                _LOCK_ORGANIZATION_OWNER,
                {"key": f"org_owner:{organization_id}"},
            )
            await activate_app_request_executor(session)
            # Their membership first, `for update`: a draft start or a send
            # that relies on them reads it `for share`, so nothing new can
            # wait on them once the collect has run.
            target = await self._removable_member(
                session, principal, policy.membership, organization_id, user_id, lock=True
            )
            try:
                await remove_member_work(
                    session,
                    organization_id=organization_id,
                    user_id=user_id,
                    by=principal.user_id,
                    now=datetime.now(UTC),
                    operation_id=operation_id,
                )
            except DBAPIError as error:
                if getattr(error.orig, "sqlstate", None) in _RACE_SQLSTATES:
                    raise
                # A fault in the drafts internals is the API's 500, as on the
                # draft routes, never an org refusal read off its text.
                raise RuntimeError("The member removal failed.") from error
            await session.delete(target)
            await self._audit(
                session,
                org_id=organization_id,
                actor_user_id=principal.user_id,
                target_user_id=user_id,
                action="org_member_removed",
                before_role_key=target.role_key,
            )
            return {"organization_id": organization_id, "user_id": user_id, "removed": True}

        return await self._run(principal, operation, race=_REMOVAL_RACE)

    async def _removable_member(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        actor: OrganizationMember | None,
        organization_id: UUID,
        user_id: UUID,
        *,
        lock: bool = False,
    ) -> OrganizationMember:
        """The member to remove: never the caller, who transfers ownership
        first, and only someone ranked below them; their row `for update`
        when the removal runs."""

        if actor is None or user_id == principal.user_id:
            raise VersionedApiError(403, "ORG_ACTION_FORBIDDEN", "Use ownership transfer before removing your own organization membership.")
        statement = select(OrganizationMember).where(
            OrganizationMember.org_id == organization_id,
            OrganizationMember.user_id == user_id,
        )
        if lock:
            statement = statement.with_for_update().execution_options(populate_existing=True)
        target = (await session.execute(statement)).scalar_one_or_none()
        if target is None:
            raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "The organization member was not found.")
        self._require_actor_above_target(actor, target)
        return target

    async def transfer_ownership(
        self,
        principal: InteractiveUserPrincipal,
        *,
        organization_id: UUID,
        user_id: UUID,
    ) -> dict[str, Any]:
        async def operation(session: AsyncSession) -> dict[str, Any]:
            policy = await self._repository.load_organization_policy(
                session,
                principal,
                organization_id,
                "org.ownership.transfer",
                lock=True,
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            if user_id == principal.user_id:
                raise VersionedApiError(422, "ORG_REQUEST_INVALID", "Choose a different member for ownership transfer.")
            await session.execute(
                _LOCK_ORGANIZATION_OWNER,
                {"key": f"org_owner:{organization_id}"},
            )
            target = (
                await session.execute(
                    select(OrganizationMember)
                    .where(
                        OrganizationMember.org_id == organization_id,
                        OrganizationMember.user_id == user_id,
                    )
                )
            ).scalar_one_or_none()
            if target is None:
                raise VersionedApiError(422, "ORG_REQUEST_INVALID", "The new owner must already be an organization member.")
            before_target = target.role_key
            await activate_app_request_executor(session)
            await session.execute(
                update(OrganizationMember)
                .where(
                    OrganizationMember.org_id == organization_id,
                    OrganizationMember.role_key == "org.owner",
                    OrganizationMember.user_id != user_id,
                )
                .values(role_key="org.admin")
            )
            target.role_key = "org.owner"
            await self._audit(
                session,
                org_id=organization_id,
                actor_user_id=principal.user_id,
                target_user_id=principal.user_id,
                action="org_ownership_transferred_from",
                before_role_key="org.owner",
                after_role_key="org.admin",
            )
            await self._audit(
                session,
                org_id=organization_id,
                actor_user_id=principal.user_id,
                target_user_id=user_id,
                action="org_ownership_transferred_to",
                before_role_key=before_target,
                after_role_key="org.owner",
            )
            return {
                "org_id": organization_id,
                "new_owner_user_id": user_id,
                "previous_owner_user_id": principal.user_id,
            }

        return await self._run(principal, operation)

    async def _run(
        self,
        principal: InteractiveUserPrincipal,
        operation: Callable[[AsyncSession], Awaitable[T]],
        *,
        race: tuple[str, str] | None = None,
    ) -> T:
        """`race` names the 409 a lost race answers, for a command that takes
        the drafts' rows (a person's removal); the drafts internals' own
        refusals keep their words."""
        try:
            async with principal_transaction(self._database, principal) as session:
                return await operation(session)
        except VersionedApiError:
            raise
        except DraftRepositoryError as error:
            raise draft_refusal(error) from error
        except (RuntimeDatabaseError, DBAPIError, ValueError) as error:
            if (
                race is not None
                and isinstance(error, DBAPIError)
                and getattr(error.orig, "sqlstate", None) in _RACE_SQLSTATES
            ):
                raise VersionedApiError(409, *race) from error
            raise self._failure(error) from error

    def _require_assignable_org_role(self, actor_role_key: str, role_key: str) -> None:
        try:
            self._registry.role(role_key)
        except Exception as error:
            raise VersionedApiError(422, "ORG_ROLE_INVALID", "That organization role is not available.") from error
        if role_key not in self._assignable_org_role_keys(actor_role_key):
            raise VersionedApiError(403, "ORG_ACTION_FORBIDDEN", "That organization role cannot be assigned.")

    def _assignable_org_role_keys(self, actor_role_key: str) -> list[str]:
        actor = self._registry.role(actor_role_key)
        return [
            role.key
            for role in self._registry.roles_for_scope(PolicyScope.ORGANIZATION)
            if role.assignment_rule is AssignmentRule.STANDARD and actor.rank > role.rank
        ]

    def _member_controls(
        self,
        actor: OrganizationMember | None,
        target: OrganizationMember,
        actor_user_id: UUID,
    ) -> dict[str, Any]:
        if actor is None:
            return {
                "available_role_keys": [],
                "can_change_role": False,
                "can_remove": False,
                "can_transfer_ownership": False,
                "control_reason": "Your organization role has read-only member access.",
            }

        is_self = target.user_id == actor_user_id
        actor_role = self._registry.role(actor.role_key)
        target_role = self._registry.role(target.role_key)
        can_manage_target = not is_self and actor_role.rank > target_role.rank
        available_role_keys = (
            self._assignable_org_role_keys(actor.role_key)
            if can_manage_target and "org.members.manage" in actor_role.action_keys else []
        )
        can_change_role = any(key != target.role_key for key in available_role_keys)
        can_transfer = (
            not is_self
            and actor.role_key == "org.owner"
            and target.role_key != "org.owner"
        )
        if is_self:
            reason = "Use ownership transfer or another administrator to change your own membership."
        elif actor_role.rank <= target_role.rank:
            reason = "Members at your rank or above cannot be changed."
        elif not can_change_role:
            reason = "No alternate lower-ranked role is available."
        else:
            reason = None
        return {
            "available_role_keys": available_role_keys,
            "can_change_role": can_change_role,
            "can_remove": can_manage_target and "org.members.remove" in actor_role.action_keys,
            "can_transfer_ownership": can_transfer,
            "control_reason": reason,
        }

    def _require_actor_above_target(
        self,
        actor: OrganizationMember,
        target: OrganizationMember,
    ) -> None:
        if self._registry.role(actor.role_key).rank <= self._registry.role(target.role_key).rank:
            raise VersionedApiError(403, "ORG_ACTION_FORBIDDEN", "That organization member cannot be changed.")

    @staticmethod
    async def _audit(
        session: AsyncSession,
        *,
        org_id: UUID,
        actor_user_id: UUID,
        action: str,
        invite_id: UUID | None = None,
        target_user_id: UUID | None = None,
        target_email: str | None = None,
        before_role_key: str | None = None,
        after_role_key: str | None = None,
        before_state: dict[str, Any] | None = None,
        after_state: dict[str, Any] | None = None,
    ) -> None:
        audit_id = (await session.execute(
            _INSERT_MEMBERSHIP_AUDIT,
            {
                "org_id": org_id,
                "invite_id": invite_id,
                "actor_user_id": actor_user_id,
                "target_user_id": target_user_id,
                "target_email": target_email,
                "action": action,
                "before_role_key": before_role_key,
                "after_role_key": after_role_key,
            },
        )).scalar_one()
        actor = await session.get(Profile, actor_user_id)
        target = await session.get(Profile, target_user_id) if target_user_id else None
        await append_security_audit_event(
            session, org_id=org_id, event_type=action, source_key=f"org_membership_audit:{audit_id}",
            actor_user_id=actor_user_id, target_user_id=target_user_id, target_email=target_email,
            actor_display_name=audit_display_name(actor.full_name) if actor else None,
            target_display_name=audit_display_name(target.full_name) if target else None,
            resource_type="organization_invite" if invite_id else "member",
            resource_id=invite_id or target_user_id,
            before_state=before_state if before_state is not None else ({"role_key": before_role_key} if before_role_key else {}),
            after_state=after_state if after_state is not None else ({"role_key": after_role_key} if after_role_key else {}),
        )

    @staticmethod
    def _invite_projection(
        invite: OrganizationInvite,
        inviter: Profile | None,
        *,
        can_manage: bool,
    ) -> dict[str, Any]:
        """Only an authorized manager of this invite's role sees its link."""
        return {
            "id": invite.id,
            "org_id": invite.org_id,
            "email": invite.email,
            "role_key": invite.role_key,
            "token": invite.token if can_manage else None,
            "can_copy_link": can_manage,
            "can_withdraw": can_manage,
            "invited_by": invite.invited_by,
            "invited_by_name": (
                (inviter.full_name or inviter.email) if inviter is not None else None
            ),
            "status": invite.status,
            "created_at": invite.created_at,
            "expires_at": invite.expires_at,
            "accepted_at": invite.accepted_at,
        }

    @staticmethod
    def _value(raw: Any) -> Any:
        if isinstance(raw, str):
            try:
                return json.loads(raw)
            except json.JSONDecodeError as error:
                raise VersionedApiError(
                    502,
                    "ORGANIZATION_RESPONSE_INVALID",
                    "The organization response could not be reconciled.",
                ) from error
        return raw

    @classmethod
    def _record(cls, raw: Any) -> dict[str, Any]:
        value = cls._value(raw)
        if not isinstance(value, dict):
            raise VersionedApiError(
                502,
                "ORGANIZATION_RESPONSE_INVALID",
                "The organization response could not be reconciled.",
            )
        return value

    @staticmethod
    def _failure(error: Exception) -> VersionedApiError:
        message = str(getattr(error, "orig", None) or error).lower()
        if "organization invite authority changed" in message:
            return VersionedApiError(409, "INVITE_AUTHORITY_CHANGED", "The invitation changed. Open it again before accepting.")
        if "organization_names_normalized_name_key" in message:
            return VersionedApiError(
                409,
                "ORG_NAME_TAKEN",
                "That name is taken. Choose another.",
            )
        if "permission" in message or "rank" in message or "owner" in message:
            return VersionedApiError(403, "ORG_ACTION_FORBIDDEN", "That organization action is not available.")
        if "not found" in message:
            return VersionedApiError(404, "RESOURCE_NOT_FOUND", "The organization resource was not found.")
        if "invalid" in message or "required" in message or "expired" in message or "already been accepted" in message:
            return VersionedApiError(422, "ORG_REQUEST_INVALID", "The organization request is invalid.")
        return VersionedApiError(503, "ORGANIZATION_RUNTIME_UNAVAILABLE", "Organization services are temporarily unavailable.")
