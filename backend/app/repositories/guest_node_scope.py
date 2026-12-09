"""Request-local, exact-node authority for accepted Guest links.

Live links follow their still-valid occurrence and its current descendants.
Historical links retain the captured subtree. Neither grants unrelated history,
incoming placements, project-wide collections, or another link's Comment role.
"""
from __future__ import annotations

from dataclasses import dataclass, replace
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import and_, event, false, or_, select, text
from sqlalchemy.orm import Session, with_loader_criteria

from app.api.contracts import VersionedApiError
from app.authorization.registry import DEFAULT_POLICY_REGISTRY
from app.core.observability import OperationalLogger

SCOPE_KEY = "kyumi.guest_node_scope"
logger = OperationalLogger(__name__)


@dataclass(frozen=True)
class GuestNodeGrant:
    link_id: UUID
    project_id: UUID
    part_id: UUID
    release_node_id: UUID
    draft_id: UUID | None
    role: str
    expires_at: datetime
    payload: dict
    files: tuple[dict, ...]
    captured_at: datetime | None = None

    def matches(self, *, part_id=None, release_node_id=None, draft_id=None,
                file_id=None, file_version_id=None):
        if self.expires_at <= datetime.now(UTC):
            return False
        if file_id is not None and not any(str(item["file_id"]) == str(file_id) for item in self.files):
            return False
        if file_version_id is not None and not any(str(item["file_version_id"]) == str(file_version_id) for item in self.files):
            return False
        if part_id is not None or release_node_id is not None or draft_id is not None:
            return any(
                (part_id is None or str(item["part_id"]) == str(part_id))
                and (release_node_id is None or (str(item["release_node_id"]) == str(release_node_id)
                     and (draft_id is not None or item.get("draft_id") is None)))
                and (draft_id is None or str(item.get("draft_id")) == str(draft_id))
                and (file_version_id is None or str(file_version_id) in item.get("file_version_ids", []))
                for item in self.payload.get("occurrences", [])
            )
        return True


@dataclass(frozen=True)
class GuestNodeScope:
    grants: tuple[GuestNodeGrant, ...]

    def for_project(self, project_id):
        return GuestNodeScope(tuple(item for item in self.grants if item.project_id == project_id))

    @property
    def active_grants(self):
        now = datetime.now(UTC)
        return tuple(item for item in self.grants if item.expires_at > now)

    @property
    def occurrences(self):
        return tuple(item for grant in self.active_grants for item in grant.payload.get("occurrences", []))

    @property
    def files(self):
        return tuple(item for grant in self.active_grants for item in grant.files)

    @property
    def part_ids(self):
        return frozenset(UUID(str(item["part_id"])) for item in self.occurrences)

    @property
    def release_ids(self):
        return frozenset(UUID(str(item["release_node_id"])) for item in self.occurrences)

    @property
    def draft_ids(self):
        return frozenset(UUID(str(item["draft_id"])) for item in self.occurrences if item.get("draft_id"))

    @property
    def file_ids(self):
        return frozenset(UUID(str(item["file_id"])) for item in self.files)

    @property
    def file_version_ids(self):
        return frozenset(UUID(str(item["file_version_id"])) for item in self.files)

    @property
    def roots(self):
        return [{"share_link_id": grant.link_id, "part_id": grant.part_id,
                 "release_node_id": grant.release_node_id, "draft_id": grant.draft_id}
                for grant in self.active_grants]

    @property
    def permissions(self):
        read = DEFAULT_POLICY_REGISTRY.role("org.guest").project_action_keys - {"reviews.read", "project.members.read"}
        grouped = {}
        for grant in self.active_grants:
            for occurrence in grant.payload.get("occurrences", []):
                key = (occurrence["part_id"], occurrence["release_node_id"], occurrence.get("draft_id"))
                grouped.setdefault(key, set(read)).update({"threads.comment"} if grant.role == "comment" else ())
        return [{"part_id": part, "release_node_id": release, "draft_id": draft, "permissions": sorted(keys)}
                for (part, release, draft), keys in grouped.items()]

    def expiry(self, *, comment=False, **target):
        values = [grant.expires_at for grant in self.active_grants
                  if (not comment or grant.role == "comment") and grant.matches(**target)]
        return max(values) if values else None

    def thread_clause(self, model):
        pairs = {(UUID(str(item["part_id"])), UUID(str(item["release_node_id"]))) for item in self.occurrences if item.get("draft_id") is None}
        return or_(false(), *(and_(model.part_id == part, model.release_node_id == release,
                                  model.review_session_id.is_(None)) for part, release in pairs))


def guest_scope(session):
    return (getattr(session, "info", None) or {}).get(SCOPE_KEY)


async def refresh_guest_grants(session, principal):
    """Recheck link validity/preset after waits without widening captured facts."""
    from app.repositories.project_guests import active_guest_access_statement, share_links
    from app.models.project_guests import ProjectGuestAccess
    scope = guest_scope(session)
    if scope is None:
        return None
    rows = (await session.execute(active_guest_access_statement(principal.user_id, principal.requested_org_id)
        .with_only_columns(ProjectGuestAccess.share_link_id, ProjectGuestAccess.accepted_email,
                           share_links.c.role, share_links.c.audience, share_links.c.recipient_grants,
                           share_links.c.expires_at))).mappings().all()
    authority = {}
    for row in rows:
        role = row["role"] if row["audience"] == "anyone" else next((item["role"] for item in row["recipient_grants"] if item["email"] == row["accepted_email"]), None)
        if role in {"view", "comment"}:
            authority[row["share_link_id"]] = (role, row["expires_at"])
    refreshed = GuestNodeScope(tuple(replace(grant, role=authority[grant.link_id][0], expires_at=authority[grant.link_id][1])
                                    for grant in scope.grants if grant.link_id in authority))
    session.info[SCOPE_KEY] = refreshed
    return refreshed


async def load_guest_node_scope(session, principal):
    from app.repositories.project_guests import active_guest_access_statement, share_links
    from app.models.project_guests import ProjectGuestAccess
    from app.repositories.share_snapshots import capture_share
    from app.schemas.share_links import CreateShareLinkCommand

    statement = active_guest_access_statement(principal.user_id, principal.requested_org_id).with_only_columns(
        ProjectGuestAccess.share_link_id, ProjectGuestAccess.accepted_email)
    ids = (await session.execute(statement)).all()
    grants = []
    for link_id, email in ids:
        row = (await session.execute(text("select * from public.node_snapshot_share_links where org_id=:org and id=:id"),
            {"org": principal.requested_org_id, "id": link_id})).mappings().one()
        if row["revoked_at"] is not None or row["expires_at"] <= datetime.now(UTC):
            continue
        role = row["role"] if row["audience"] == "anyone" else next((grant["role"] for grant in row["recipient_grants"] if grant["email"] == email), None)
        if role not in {"view", "comment"}:
            continue
        payload = row["snapshot_payload"] or {}
        navigation = payload.get("navigation") or {}
        captured_at = row["created_at"]
        if navigation.get("structure_mode", "live") == "live":
            try:
                payload, files = await capture_share(session, row["org_id"], row["project_id"], CreateShareLinkCommand(
                    part_id=row["part_id"], release_node_id=row["node_id"] if row["draft_id"] is None else None,
                    draft_id=row["draft_id"], occurrence_path=row["origin_occurrence_path"] or [],
                    expires_at=row["expires_at"]))
                captured_at = datetime.now(UTC)
            except VersionedApiError as error:
                # A moved, deleted, unavailable, or oversized subtree cannot
                # silently become a project grant or another placement. The
                # Guest loses this link, so operators need to see why.
                logger.warning(
                    "A live Guest link could not be resolved and grants nothing.",
                    event="guest_scope.live_link_dropped",
                    org_id=str(row["org_id"]),
                    project_id=str(row["project_id"]),
                    share_link_id=str(link_id),
                    code=error.code,
                    status_code=error.status_code,
                )
                continue
        else:
            files = (await session.execute(text("select * from public.node_snapshot_share_files where org_id=:org and share_link_id=:id"),
                {"org": principal.requested_org_id, "id": link_id})).mappings().all()
        if not payload.get("occurrences"):
            continue
        grants.append(GuestNodeGrant(link_id, row["project_id"], row["part_id"], row["node_id"], row["draft_id"],
                                     role, row["expires_at"], payload, tuple(dict(item) for item in files), captured_at))
    return GuestNodeScope(tuple(grants))


@event.listens_for(Session, "do_orm_execute")
def _restrict_guest_entities(execute_state):
    """Defense in depth for direct ORM lookups, joins and nested projections.

    Raw SQL collections must still explicitly opt in to a filtered guest read.
    The scope is absent during its own private capture and for full members.
    """
    scope = guest_scope(execute_state.session)
    if scope is None or not execute_state.is_select:
        return
    from app.models.files import Part, FileVersion, ProjectFile, Node
    from app.models.collaboration import Thread
    from app.models.drafts import Draft
    execute_state.statement = execute_state.statement.options(
        with_loader_criteria(Part, Part.id.in_(scope.part_ids), include_aliases=True),
        with_loader_criteria(Node, Node.id.in_(scope.release_ids), include_aliases=True),
        with_loader_criteria(Draft, Draft.id.in_(scope.draft_ids), include_aliases=True),
        with_loader_criteria(ProjectFile, ProjectFile.id.in_(scope.file_ids), include_aliases=True),
        with_loader_criteria(FileVersion, FileVersion.id.in_(scope.file_version_ids), include_aliases=True),
        with_loader_criteria(Thread, scope.thread_clause(Thread), include_aliases=True),
    )
