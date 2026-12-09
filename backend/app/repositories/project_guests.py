"""Current guest grant facts, shared by catalogs, policies, and auth bootstrap.

An acceptance binds a verified account to one link. Its permission remains
dependent on that link: revocation, expiry, or a restricted audience that no
longer includes the accepted email stops access immediately. Independent links
are additive; anyone links still require account acceptance.
"""
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import DateTime, Text, and_, column, func, or_, select, table
from sqlalchemy.dialects.postgresql import JSONB, UUID as PostgresUUID

from app.models.project_guests import ProjectGuestAccess
from app.models.tenancy import Organization, Project


GUEST_REQUIRED_PROJECTS = "kyumi.guest_required_projects"
GUEST_REQUIRED_COMMENT_PROJECTS = "kyumi.guest_required_comment_projects"


def track_guest_project_authority(session, project_ids, *, comment=False) -> None:
    """Retain the resource scopes used by this transaction for its final check."""
    info = getattr(session, "info", None)
    if info is not None:
        info.setdefault(GUEST_REQUIRED_PROJECTS, set()).update(project_ids)
        if comment:
            info.setdefault(GUEST_REQUIRED_COMMENT_PROJECTS, set()).update(project_ids)


share_links = table("node_snapshot_share_links",
    column("id", PostgresUUID), column("org_id", PostgresUUID),
    column("project_id", PostgresUUID), column("access_mode", Text),
    column("audience", Text), column("role", Text), column("revoked_at", DateTime(timezone=True)),
    column("expires_at", DateTime(timezone=True)), column("recipient_grants", JSONB),
    schema="public")


def active_guest_access_statement(user_id: UUID, organization_id: UUID | None = None):
    statement = select(ProjectGuestAccess).join(share_links,
        (share_links.c.org_id == ProjectGuestAccess.org_id)
        & (share_links.c.id == ProjectGuestAccess.share_link_id)
        & (share_links.c.project_id == ProjectGuestAccess.project_id)
    ).join(Project, (Project.org_id == ProjectGuestAccess.org_id) & (Project.id == ProjectGuestAccess.project_id)
    ).join(Organization, Organization.id == ProjectGuestAccess.org_id).where(
        ProjectGuestAccess.user_id == user_id,
        share_links.c.access_mode == "project_guest",
        share_links.c.revoked_at.is_(None), share_links.c.expires_at > func.clock_timestamp(),
        or_(share_links.c.audience == "anyone", and_(
            share_links.c.audience == "restricted",
            share_links.c.recipient_grants.op("@>")(
                func.jsonb_build_array(func.jsonb_build_object("email", ProjectGuestAccess.accepted_email))),
        )),
        Project.status != "archived", Organization.lifecycle_state == "active",
    )
    if organization_id is not None:
        statement = statement.where(ProjectGuestAccess.org_id == organization_id)
    return statement


def guest_project_ids_statement(user_id: UUID, organization_id: UUID | None = None):
    return active_guest_access_statement(user_id, organization_id).with_only_columns(
        ProjectGuestAccess.project_id).distinct()


async def load_guest_project_ids(session, principal) -> frozenset[UUID]:
    return frozenset((await session.execute(
        guest_project_ids_statement(principal.user_id, principal.requested_org_id))).scalars())


async def load_guest_project_expiries(session, principal):
    """Independent invitations are additive, bounded by the latest active one."""
    rows = await session.execute(active_guest_access_statement(principal.user_id, principal.requested_org_id)
        .with_only_columns(ProjectGuestAccess.project_id, func.max(share_links.c.expires_at))
        .group_by(ProjectGuestAccess.project_id))
    return dict(rows.all())


async def load_guest_comment_project_expiries(session, principal, *, project_id=None, lock=False) -> dict[UUID, datetime]:
    """Interpret current link/recipient presets in FastAPI, within each project.

    A command locks its active source links before rechecking their roles.
    Changing recipients, audience, role or revocation cannot race that write.
    A longer View grant does not extend the life of a Comment grant. Carry the
    latest Comment deadline into policy evaluation after any later row locks.
    """
    statement = active_guest_access_statement(principal.user_id, principal.requested_org_id).with_only_columns(
        ProjectGuestAccess.project_id, ProjectGuestAccess.accepted_email,
        share_links.c.audience, share_links.c.role, share_links.c.recipient_grants,
        share_links.c.expires_at)
    if project_id is not None:
        statement = statement.where(ProjectGuestAccess.project_id == project_id)
    if lock:
        statement = statement.with_for_update(read=True, of=share_links)
    rows = (await session.execute(statement)).mappings()
    # PostgreSQL can evaluate the WHERE expiry before waiting on FOR SHARE.
    # An unchanged row may then be returned after its deadline has passed.
    now = datetime.now(UTC)
    expiries = {}
    for row in rows:
        role = row["role"] if row["audience"] == "anyone" else next((
            grant.get("role", "view") for grant in row["recipient_grants"]
            if grant.get("email") == row["accepted_email"]
        ), "view")
        if role == "comment" and row["expires_at"] > now:
            key = row["project_id"]
            expiries[key] = max(expiries.get(key, row["expires_at"]), row["expires_at"])
    return expiries
