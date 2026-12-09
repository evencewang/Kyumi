from __future__ import annotations

import base64
import hashlib
import json
from collections import defaultdict
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import String, and_, case, cast, false, func, literal, or_, select, text, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.engine import PolicyEvaluator, PolicyRequest, ResourceFacts, ResourceKind
from app.authorization.registry import DEFAULT_POLICY_REGISTRY, PolicyRegistry
from app.models.collaboration import (
    Annotation,
    CollaborationCommandReceipt,
    DfmThreadDetail,
    Task,
    Thread,
    ThreadAttachment,
    ThreadMention,
    ThreadMessage,
)
from app.models.files import Checkin, CheckinFile, FileVersion, Node
from app.models.tenancy import OrganizationMember, Profile
from app.repositories.files import FileRepository
from app.repositories.content_owner import load_content_owner
from app.repositories.organization_project import (
    LoadedProjectPolicy,
    OrganizationProjectRepository,
)
from app.schemas.collaboration import (
    TASK_FIELDS_SERVED,
    TASK_FIELDS_SERVED_KEYS,
    CollaborationProjection,
    MessageProjection,
    TaskProjection,
    ThreadBucket,
    IssueListFilters,
    ThreadCounts,
    ThreadMessagePage,
    ThreadProjection,
    issue_kind,
)


# The commenters an Issue names on its tile (the limits report ruling).
PARTICIPANTS_SHOWN = 5


# An Issue's one pin (R168, R169, R325): on the revision's model a `pin_3d`
# row; on its drawing a 2D `pin` row that carries a severity, which a raise's
# own 2D annotation never does. Every reader of "the pin" asks this.
def issue_pin_filter() -> Any:
    return or_(
        Annotation.shape == "pin_3d",
        and_(Annotation.shape == "pin", Annotation.severity.is_not(None)),
    )


_PRIORITY_SEVERITY = {"critical": "crit", "high": "maj", "medium": "min", "low": "min"}


def effective_issue_severity(thread: Thread, pin: Annotation | None, detail: DfmThreadDetail | None) -> tuple[str | None, str]:
    """One non-destructive compatibility rule for projections and mutations."""
    if thread.severity is not None:
        return thread.severity, "issue"
    if pin is not None and pin.severity is not None:
        return pin.severity, "legacy_pin"
    priority = _PRIORITY_SEVERITY.get(detail.priority) if detail is not None else None
    return (priority, "legacy_dfm") if priority is not None else (None, "unknown_legacy")


def effective_issue_severity_expression() -> Any:
    """Correlated scalar lookups keep summaries/filters to one row per Issue."""
    pin = (select(Annotation.severity).where(
        Annotation.org_id == Thread.org_id, Annotation.thread_id == Thread.id,
        issue_pin_filter(),
    ).order_by(Annotation.created_at, Annotation.id).limit(1).correlate(Thread).scalar_subquery())
    priority = (select(case(*[(DfmThreadDetail.priority == priority, severity) for priority, severity in _PRIORITY_SEVERITY.items()])).where(
        DfmThreadDetail.org_id == Thread.org_id, DfmThreadDetail.thread_id == Thread.id,
    ).correlate(Thread).scalar_subquery())
    return func.coalesce(Thread.severity, pin, priority)


def pin_target(annotation: Annotation) -> str | None:
    """Which view an annotation is the Issue's pin on: `model`, `drawing`,
    or None when it is not the pin."""

    if annotation.shape == "pin_3d":
        return "model"
    if annotation.shape == "pin" and annotation.severity is not None:
        return "drawing"
    return None

# Each person's last comment on each Issue (a member by user id, a guest by
# visitor id, with the name that comment was written under), ranked newest
# first within the Issue and cut to the first `:shown`, each row carrying the
# Issue's count of commenters.
_COMMENTERS = text(
    """
    select ranked.thread_id, ranked.author_id, ranked.written_name, ranked.total
    from (
      select person.thread_id,
             person.author_id,
             person.written_name,
             row_number() over (
               partition by person.thread_id
               order by person.last_at desc, person.author_id, person.visitor_id
             ) as place,
             count(*) over (partition by person.thread_id) as total
      from (
        select distinct on (message.thread_id, message.author_id, message.visitor_id)
               message.thread_id,
               message.author_id,
               message.visitor_id,
               message.created_at as last_at,
               message.author_display_name as written_name
        from public.thread_messages as message
        where message.org_id = :organization_id
          and message.thread_id = any(:thread_ids)
          and message.message_type = 'comment'
          and (message.author_id is not null or message.visitor_id is not null)
        order by message.thread_id, message.author_id, message.visitor_id,
                 message.created_at desc, message.id desc
      ) as person
    ) as ranked
    where ranked.place <= :shown
    order by ranked.thread_id, ranked.place
    """
)


@dataclass(frozen=True)
class IssueListKey:
    """Rank, selected sort timestamp and stable ID. The historical updated_at
    member also carries creation or lifecycle time for their respective sorts."""

    rank: int
    updated_at: datetime
    thread_id: UUID


class IssueListCursorError(ValueError):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def issue_list_scope(**filters: Any) -> str:
    """The list read's filters, fingerprinted: a cursor reads only the list it
    came from."""

    canonical = json.dumps(
        {key: sorted(map(str, value)) if isinstance(value, (tuple, list)) else str(value)
         for key, value in sorted(filters.items())},
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode()).hexdigest()[:16]


def encode_issue_cursor(scope: str, key: IssueListKey) -> str:
    payload = {"v": 2, "s": scope, "r": key.rank, "u": key.updated_at.isoformat(), "i": str(key.thread_id)}
    return base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode()).decode().rstrip("=")


def decode_issue_cursor(token: str, scope: str) -> IssueListKey:
    """A cursor this list wrote, or `cursor_unreadable`; one from another
    list (another revision, bucket or filter) is `cursor_wrong_scope`. The
    cursor only places the page: the rows are still the caller's to read."""

    try:
        payload = json.loads(base64.urlsafe_b64decode(token + "=" * (-len(token) % 4)))
        if (
            not isinstance(payload, dict) or type(payload.get("v")) is not int
            or payload["v"] not in (1, 2) or type(payload.get("r")) is not int
        ):
            raise ValueError
        key = IssueListKey(
            rank=int(payload["r"]),
            updated_at=datetime.fromisoformat(payload["u"]),
            thread_id=UUID(payload["i"]),
        )
        found = payload["s"]
    except (ValueError, KeyError, TypeError):
        raise IssueListCursorError("cursor_unreadable") from None
    if key.rank not in ((0, 1) if payload["v"] == 1 else (0, 1, 2, 3)) or key.updated_at.tzinfo is None:
        raise IssueListCursorError("cursor_unreadable")
    if found != scope:
        raise IssueListCursorError("cursor_wrong_scope")
    return key


@dataclass(frozen=True, slots=True)
class LoadedThreadPolicy:
    thread: Thread | None
    file_id: UUID | None
    project_policy: LoadedProjectPolicy
    request: PolicyRequest


class CollaborationRepository:
    """Tenant-scoped collaboration facts, projections, and receipt persistence."""

    def __init__(
        self,
        organization_projects: OrganizationProjectRepository | None = None,
        files: FileRepository | None = None,
        registry: PolicyRegistry = DEFAULT_POLICY_REGISTRY,
    ) -> None:
        self._organization_projects = (
            organization_projects or OrganizationProjectRepository(registry)
        )
        self._files = files or FileRepository(self._organization_projects, registry)
        self._registry = registry

    @staticmethod
    async def advisory_lock(session: AsyncSession, key: str) -> None:
        await session.execute(
            text("select pg_advisory_xact_lock(hashtextextended(:key, 0))"),
            {"key": key},
        )

    async def load_thread_policy(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        thread_id: UUID,
        action_key: str,
        *,
        lock: bool = False,
    ) -> LoadedThreadPolicy:
        organization_id = principal.requested_org_id
        if organization_id is None:
            raise ValueError("An active organization is required for collaboration.")
        statement = select(Thread).where(
            Thread.org_id == organization_id,
            Thread.id == thread_id,
        )
        thread = (await session.execute(statement)).scalar_one_or_none()
        project_id = thread.project_id if thread is not None else UUID(int=0)
        owner = await load_content_owner(
            session,
            principal,
            project_id=project_id,
            quick_review_item_id=thread.quick_review_item_id if thread is not None else None,
            action_key=action_key,
            lock=lock,
            organization_projects=self._organization_projects,
            guest_scope={"part_id": thread.part_id, "release_node_id": thread.release_node_id}
                if thread is not None and thread.part_id is not None else False,
        )
        project_policy = owner.project_policy
        # The caller evaluates this scoped policy before projecting content or
        # executing a command. A guest may read a granted project's threads.
        if lock:
            # The item lock precedes child locks, matching assignment/expiry.
            # Refresh after waiting rather than retaining initial ORM state.
            thread = (await session.execute(
                statement.with_for_update().execution_options(populate_existing=True)
            )).scalar_one_or_none()
            project_id = thread.project_id if thread is not None else UUID(int=0)
        file_id: UUID | None = None
        request = replace(
            project_policy.request,
            resource=ResourceFacts(
                organization_id=organization_id,
                kind=ResourceKind.PROJECT,
                project_id=project_id,
                resource_id=thread_id,
                visible=thread is not None and project_policy.request.resource.visible,
            ),
        )
        if thread is not None and thread.file_version_id is not None and not (getattr(session, "info", None) or {}).get("kyumi.project_guest"):
            file_id = (
                await session.execute(
                    select(FileVersion.file_id).where(
                        FileVersion.org_id == organization_id,
                        FileVersion.id == thread.file_version_id,
                    )
                )
            ).scalar_one_or_none()
            if file_id is not None:
                file_policy = await self._files.load_file_policy(
                    session,
                    principal,
                    file_id,
                    action_key,
                    lock=lock,
                    include_deleted=True,
                )
                project_policy = file_policy.project_policy
                request = replace(
                    file_policy.request,
                    resource=ResourceFacts(
                        organization_id=organization_id,
                        kind=ResourceKind.FILE,
                        project_id=project_id,
                        resource_id=file_id,
                        visible=thread is not None and file_policy.request.resource.visible,
                    ),
                )
        return LoadedThreadPolicy(thread, file_id, project_policy, request)

    @staticmethod
    def _thread_bucket_case() -> Any:
        """Archived uses the archive marker and keeps the original status."""
        return case(
            (Thread.archived_at.is_not(None), "archived"),
            (Thread.status.in_(("resolved", "closed")), "closed"),
            else_="open",
        )

    @staticmethod
    def _pin_exists(file_version_id: UUID | None = None, dimension: str | None = None) -> Any:
        predicate = select(Annotation.id).where(
            Annotation.org_id == Thread.org_id, Annotation.thread_id == Thread.id, issue_pin_filter(),
        )
        if file_version_id is not None:
            predicate = predicate.where(Annotation.file_version_id == file_version_id)
        if dimension is not None:
            predicate = predicate.where(Annotation.shape == ("pin_3d" if dimension == "3d" else "pin"))
        return predicate.correlate(Thread).exists()

    @staticmethod
    def _older_revision_versions(org_id: UUID, part_id: UUID, release_node_id: UUID, dimension: str | None) -> Any:
        """The file versions an older revision of the part holds in the viewer's role: the model
        for a 3D viewer, the drawing for a 2D one (cad-lab-port-v2 3.11b; Z1b A). Older means a
        release of the part with a lower revision number than the one read. The organisation is
        bound, not read off the thread: two levels down SQLAlchemy would not correlate it and the
        set would be built once per thread of the organisation (3.11e review)."""
        current = select(Node.revision_number).where(Node.id == release_node_id).scalar_subquery()
        role = "drawing" if dimension == "2d" else "model"
        return (
            select(CheckinFile.file_version_id)
            .join(Checkin, and_(Checkin.org_id == CheckinFile.org_id, Checkin.id == CheckinFile.checkin_id))
            .join(Node, and_(Node.org_id == Checkin.org_id, Node.promoted_checkin_id == Checkin.id))
            .where(
                Node.org_id == org_id, Node.part_id == part_id, Node.kind == "release",
                Node.revision_number < current, CheckinFile.role == role,
            )
        )

    def _pin_on_older_revision(self, org_id: UUID, part_id: UUID, release_node_id: UUID, dimension: str | None) -> Any:
        predicate = select(Annotation.id).where(
            Annotation.org_id == Thread.org_id, Annotation.thread_id == Thread.id, issue_pin_filter(),
            Annotation.shape == ("pin" if dimension == "2d" else "pin_3d"),
            Annotation.file_version_id.in_(self._older_revision_versions(org_id, part_id, release_node_id, dimension)),
        )
        return predicate.correlate(Thread).exists()

    @staticmethod
    def _revision_drawing_versions(org_id: UUID, release_node_id: UUID) -> Any:
        """The file versions this revision holds as its drawing (cad-lab-port-v2 3.11e; 47.4 PK5,
        49 8A): the "On 2D" row of the 3D list is the revision's Issues pinned on them. The
        organisation is bound for the same reason as in `_older_revision_versions`."""
        return (
            select(CheckinFile.file_version_id)
            .join(Checkin, and_(Checkin.org_id == CheckinFile.org_id, Checkin.id == CheckinFile.checkin_id))
            .join(Node, and_(Node.org_id == Checkin.org_id, Node.promoted_checkin_id == Checkin.id))
            .where(Node.org_id == org_id, Node.id == release_node_id, CheckinFile.role == "drawing")
        )

    def _pin_on_drawing(self, org_id: UUID, release_node_id: UUID) -> Any:
        predicate = select(Annotation.id).where(
            Annotation.org_id == Thread.org_id, Annotation.thread_id == Thread.id, issue_pin_filter(),
            Annotation.shape == "pin",
            Annotation.file_version_id.in_(self._revision_drawing_versions(org_id, release_node_id)),
        )
        return predicate.correlate(Thread).exists()

    @staticmethod
    def _earlier_file_versions(file_version_id: UUID) -> Any:
        """The earlier versions of a project file (cad-lab-port-v2 3.11d): a pin of this version's
        Issue that sits on one of them reads "Pinned on version N" (20.6B lets a pin move to any
        version of the Issue's own file)."""
        file_id = select(FileVersion.file_id).where(FileVersion.id == file_version_id).scalar_subquery()
        number = select(FileVersion.version_number).where(FileVersion.id == file_version_id).scalar_subquery()
        return select(FileVersion.id).where(
            FileVersion.org_id == Thread.org_id, FileVersion.file_id == file_id, FileVersion.version_number < number)

    def _pin_on_older_version(self, file_version_id: UUID, dimension: str | None) -> Any:
        predicate = select(Annotation.id).where(
            Annotation.org_id == Thread.org_id, Annotation.thread_id == Thread.id, issue_pin_filter(),
            Annotation.file_version_id.in_(self._earlier_file_versions(file_version_id)),
        )
        if dimension is not None:
            predicate = predicate.where(Annotation.shape == ("pin" if dimension == "2d" else "pin_3d"))
        return predicate.correlate(Thread).exists()

    async def pinned_on_versions(
        self, session: AsyncSession, *, organization_id: UUID, file_version_ids: tuple[UUID, ...],
    ) -> dict[UUID, int]:
        """The version number of each file version ("Pinned on version N", 3.11d; PK3 A)."""
        if not file_version_ids:
            return {}
        rows = (await session.execute(
            select(FileVersion.id, FileVersion.version_number)
            .where(FileVersion.org_id == organization_id, FileVersion.id.in_(file_version_ids))
        )).all()
        return {UUID(str(version)): int(number) for version, number in rows}

    async def pinned_on_revisions(
        self, session: AsyncSession, *, organization_id: UUID, part_id: UUID, file_version_ids: tuple[UUID, ...],
    ) -> dict[UUID, int]:
        """For file versions held by the part's releases: the highest revision number holding
        each ("Pinned on rev N", 3.11b)."""
        if not file_version_ids:
            return {}
        rows = (await session.execute(
            select(CheckinFile.file_version_id, func.max(Node.revision_number))
            .join(Checkin, and_(Checkin.org_id == CheckinFile.org_id, Checkin.id == CheckinFile.checkin_id))
            .join(Node, and_(Node.org_id == Checkin.org_id, Node.promoted_checkin_id == Checkin.id))
            .where(CheckinFile.org_id == organization_id, Node.part_id == part_id, Node.kind == "release",
                   CheckinFile.file_version_id.in_(file_version_ids))
            .group_by(CheckinFile.file_version_id)
        )).all()
        return {UUID(str(version)): int(number) for version, number in rows if number is not None}

    def _visible_thread_statement(
        self,
        principal: InteractiveUserPrincipal,
        project_policy: LoadedProjectPolicy,
        *,
        file_version_id: UUID | None,
        part_id: UUID | None,
        release_node_id: UUID | None,
        review_session_id: UUID | None,
        exclude_review_session_ids: tuple[UUID, ...],
        exclude_all_review_sessions: bool,
        include_snapshot_threads: bool,
        snapshot_file_version_ids: tuple[UUID, ...] | None = None,
        thread_bucket: ThreadBucket | None = None,
        counting: bool = False,
        filters: IssueListFilters | None = None,
    ) -> Any:
        """Filtered `select(Thread)` for one visible collaboration scope.

        `thread_bucket` is applied only to the returned statement — bucket
        counts pass `counting=True` so no archive filter hides any bucket.
        """
        filters = filters or IssueListFilters()
        project = project_policy.project
        if project is None:
            return None
        statement = select(Thread).where(
            Thread.org_id == project.org_id,
            Thread.project_id == project.id,
        )
        if filters.exact_pin_file and part_id is None:
            # A project file's viewer list (3.11d; PK3 A, 20.6B, R189, 28.7A): this version's own
            # Issues (the page's and the plain read's list), in the same three sets: `pinned` on
            # this version, `older_revision` those whose pin sits on an earlier version of the file
            # ("Pinned on version N"), `unpinned` the rest; `all` the tab counts.
            assert file_version_id is not None
            statement = statement.where(
                Thread.part_id.is_(None), Thread.review_session_id.is_(None),
                Thread.file_version_id == file_version_id,
            )
            on_this_version = self._pin_exists(file_version_id, filters.dimension)
            on_older_version = self._pin_on_older_version(file_version_id, filters.dimension)
            if filters.pin_scope == "pinned":
                statement = statement.where(on_this_version)
            elif filters.pin_scope == "older_revision":
                statement = statement.where(~on_this_version, on_older_version)
            elif filters.pin_scope == "unpinned":
                statement = statement.where(~on_this_version, ~on_older_version)
        elif filters.exact_pin_file:
            # The viewer's list of one revision on one file (3.11b; Z1B, Z1b A, PK5 A): `pinned`
            # holds the Issues pinned on this file, `older_revision` those pinned on an older
            # revision's model instead, `on_drawing` (3.11e; 47.4 PK5, 49 8A: the 3D list's "On 2D"
            # row) those pinned on this revision's drawing instead, `unpinned` the rest (a pin on
            # a draft's file or nowhere); `all` (the tab counts) every Issue of the revision.
            statement = statement.where(
                Thread.part_id == part_id, Thread.release_node_id == release_node_id,
                Thread.review_session_id.is_(None),
            )
            on_this_file = self._pin_exists(file_version_id, filters.dimension)
            if filters.pin_scope == "pinned":
                statement = statement.where(on_this_file)
            elif filters.pin_scope == "older_revision":
                assert part_id is not None and release_node_id is not None
                statement = statement.where(
                    ~on_this_file, self._pin_on_older_revision(project.org_id, part_id, release_node_id, filters.dimension))
            elif filters.pin_scope == "on_drawing":
                assert part_id is not None and release_node_id is not None
                statement = statement.where(
                    ~on_this_file, ~self._pin_on_older_revision(project.org_id, part_id, release_node_id, filters.dimension),
                    self._pin_on_drawing(project.org_id, release_node_id))
            elif filters.pin_scope == "unpinned":
                assert part_id is not None and release_node_id is not None
                statement = statement.where(
                    ~on_this_file, ~self._pin_on_older_revision(project.org_id, part_id, release_node_id, filters.dimension))
                if filters.dimension != "2d":
                    # The 3D list's fold leaves the "On 2D" row's Issues out (3.11e); a 2D read
                    # has no such row (its drawing pins are `pinned`).
                    statement = statement.where(~self._pin_on_drawing(project.org_id, release_node_id))
        elif snapshot_file_version_ids is not None:
            # Exact revision read: an Issue belongs to its revision (R189),
            # a row written before keyed by its backfilled release node.
            # File-independent Issues are visible to project authority even
            # when the revision holds no eligible file (an empty Rev 1,
            # R163); the member-file filter keeps only authorized member
            # versions. A specific-file read (caller passes a single
            # file_version_id) excludes them. A carried Issue belongs to the
            # revision it was carried to whatever file it was raised on (R38,
            # R189), so it stays although that file is an earlier revision's.
            statement = statement.where(
                Thread.part_id == part_id,
                Thread.release_node_id == release_node_id,
                Thread.review_session_id.is_(None),
                or_(
                    Thread.file_version_id.is_(None),
                    Thread.file_version_id.in_(snapshot_file_version_ids),
                    Thread.from_release_node_id.is_not(None),
                ),
            )
        else:
            if file_version_id is not None:
                statement = statement.where(Thread.file_version_id == file_version_id)
            if not include_snapshot_threads:
                if part_id is not None and release_node_id is not None:
                    statement = statement.where(
                        or_(
                            and_(
                                Thread.part_id == part_id,
                                Thread.release_node_id == release_node_id,
                            ),
                            Thread.part_id.is_(None),
                        )
                    )
                else:
                    statement = statement.where(Thread.part_id.is_(None))
        if exclude_all_review_sessions:
            statement = statement.where(Thread.review_session_id.is_(None))
        elif review_session_id is not None:
            statement = statement.where(Thread.review_session_id == review_session_id)
        elif exclude_review_session_ids:
            statement = statement.where(
                or_(
                    Thread.review_session_id.is_(None),
                    Thread.review_session_id.not_in(exclude_review_session_ids),
                )
            )
        if filters.pin_scope != "all" and not filters.exact_pin_file:
            pinned = self._pin_exists()
            statement = statement.where(pinned if filters.pin_scope == "pinned" else ~pinned)
        if filters.kinds:
            kind = cast(Thread.thread_type, String)
            canonical_kind = case(
                (kind.in_(("finding", "question", "blocker", "note")), kind),
                (kind == "issue", "finding"), (kind == "signoff_request", "blocker"),
                (kind == "design_question", "question"), else_="note",
            )
            statement = statement.where(canonical_kind.in_(filters.kinds))
        if filters.severities:
            statement = statement.where(effective_issue_severity_expression().in_(filters.severities))
        if filters.title_query:
            statement = statement.where(Thread.title.icontains(filters.title_query, autoescape=True))
        if project_policy.membership is None and not PolicyEvaluator(self._registry).evaluate(
            replace(project_policy.request, action_key="threads.read")
        ).allowed:
            statement = statement.where(false())
        if thread_bucket == "archived":
            statement = statement.where(Thread.archived_at.is_not(None))
        elif counting:
            # Bucket counts must see every bucket — no archive filter here.
            pass
        else:
            # Ordinary reads and the open/closed buckets exclude archived
            # rows; the archived rows keep their original status and stay
            # reachable through the explicit archived bucket.
            statement = statement.where(Thread.archived_at.is_(None))
            if thread_bucket == "closed":
                statement = statement.where(
                    Thread.status.in_(("resolved", "closed"))
                )
            elif thread_bucket == "open":
                statement = statement.where(
                    Thread.status.in_(("open", "in_progress"))
                )
        return statement

    async def visible_threads(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        project_policy: LoadedProjectPolicy,
        *,
        file_version_id: UUID | None,
        part_id: UUID | None,
        release_node_id: UUID | None,
        review_session_id: UUID | None,
        exclude_review_session_ids: tuple[UUID, ...],
        exclude_all_review_sessions: bool,
        include_snapshot_threads: bool,
        snapshot_file_version_ids: tuple[UUID, ...] | None = None,
        thread_bucket: ThreadBucket | None = None,
        limit: int,
        after: IssueListKey | None = None,
        filters: IssueListFilters | None = None,
    ) -> tuple[list[Thread], IssueListKey | None]:
        """One page in the selected stable order, and its continuation key.
        Default Open uses Blocker/activity; Closed/Archived use transition time;
        Newest/Oldest use creation, Severity uses assessment then activity.
        The list is live, not a snapshot: a walk may repeat
        or miss an Issue whose activity changed; the caller drops repeats by
        id and refetches on `issue.changed.v1`."""
        statement = self._visible_thread_statement(
            principal,
            project_policy,
            file_version_id=file_version_id,
            part_id=part_id,
            release_node_id=release_node_id,
            review_session_id=review_session_id,
            exclude_review_session_ids=exclude_review_session_ids,
            exclude_all_review_sessions=exclude_all_review_sessions,
            include_snapshot_threads=include_snapshot_threads,
            snapshot_file_version_ids=snapshot_file_version_ids,
            filters=filters,
            thread_bucket=thread_bucket,
        )
        if statement is None:
            return [], None
        filters = filters or IssueListFilters()
        rank = literal(0)
        order_time = Thread.updated_at
        ascending = filters.sort == "oldest"
        if filters.sort in ("newest", "oldest"):
            order_time = Thread.created_at
        elif filters.sort == "severity":
            severity = effective_issue_severity_expression()
            rank = case((severity == "crit", 0), (severity == "maj", 1), (severity == "min", 2), else_=3)
        elif thread_bucket == "closed":
            order_time = func.coalesce(Thread.closed_at, Thread.resolved_at, Thread.updated_at)
        elif thread_bucket == "archived":
            order_time = func.coalesce(Thread.archived_at, Thread.updated_at)
        else:
            rank = self._blocker_rank()
        if after is not None:
            row_key = tuple_(order_time, Thread.id)
            cursor_key = tuple_(after.updated_at, after.thread_id)
            statement = statement.where(or_(
                rank > after.rank,
                and_(rank == after.rank, row_key > cursor_key if ascending else row_key < cursor_key),
            ))
        rows = list((await session.execute(
            statement.add_columns(rank, order_time)
            .order_by(rank, order_time.asc() if ascending else order_time.desc(),
                      Thread.id.asc() if ascending else Thread.id.desc())
            .limit(limit + 1)
        )).all())
        page = rows[:limit]
        if len(rows) <= limit or not page:
            return [thread for thread, _rank, _time in page], None
        last, last_rank, last_time = page[-1]
        return [thread for thread, _rank, _time in page], IssueListKey(int(last_rank), last_time, last.id)

    @staticmethod
    def _blocker_rank() -> Any:
        """0 for an open Blocker (open or in progress, not archived), else 1."""

        return case(
            (
                and_(
                    Thread.thread_type == "blocker",
                    Thread.status.in_(("open", "in_progress")),
                    Thread.archived_at.is_(None),
                ),
                0,
            ),
            else_=1,
        )

    async def thread_bucket_counts(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        project_policy: LoadedProjectPolicy,
        *,
        file_version_id: UUID | None,
        part_id: UUID | None,
        release_node_id: UUID | None,
        review_session_id: UUID | None,
        exclude_review_session_ids: tuple[UUID, ...],
        exclude_all_review_sessions: bool,
        include_snapshot_threads: bool,
        snapshot_file_version_ids: tuple[UUID, ...] | None = None,
        filters: IssueListFilters | None = None,
    ) -> ThreadCounts:
        """Set-based status buckets, computed after authorization and
        exact-snapshot filtering and before any bucket filtering."""
        counts = {"open": 0, "closed": 0, "archived": 0}
        statement = self._visible_thread_statement(
            principal,
            project_policy,
            file_version_id=file_version_id,
            part_id=part_id,
            release_node_id=release_node_id,
            review_session_id=review_session_id,
            exclude_review_session_ids=exclude_review_session_ids,
            exclude_all_review_sessions=exclude_all_review_sessions,
            include_snapshot_threads=include_snapshot_threads,
            snapshot_file_version_ids=snapshot_file_version_ids,
            filters=filters,
            counting=True,
        )
        if statement is None:
            return ThreadCounts(**counts)
        bucket = self._thread_bucket_case()
        rows = (
            await session.execute(
                statement.with_only_columns(bucket, func.count()).group_by(bucket)
            )
        ).all()
        for label, total in rows:
            counts[str(label)] = int(total)
        return ThreadCounts(**counts)

    async def project_collaboration_projection(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        project_policy: LoadedProjectPolicy,
        *,
        file_version_id: UUID | None,
        part_id: UUID | None,
        release_node_id: UUID | None,
        review_session_id: UUID | None,
        exclude_review_session_ids: tuple[UUID, ...],
        exclude_all_review_sessions: bool,
        include_snapshot_threads: bool,
        snapshot_file_version_ids: tuple[UUID, ...] | None = None,
        thread_bucket: ThreadBucket | None = None,
        thread_limit: int,
        message_limit: int,
        attachment_limit: int,
        after: IssueListKey | None = None,
        filters: IssueListFilters | None = None,
        bucket_counts_filters: IssueListFilters | None = None,
    ) -> tuple[CollaborationProjection, IssueListKey | None]:
        project = project_policy.project
        if project is None:
            raise ValueError("A visible project is required for collaboration.")
        # The viewer list's tab counts (3.11b): the revision's Issues per bucket, whatever the
        # pin scope and filters of this page.
        bucket_counts = None
        if bucket_counts_filters is not None:
            bucket_counts = await self.thread_bucket_counts(
                session, principal, project_policy, file_version_id=file_version_id, part_id=part_id,
                release_node_id=release_node_id, review_session_id=review_session_id,
                exclude_review_session_ids=exclude_review_session_ids,
                exclude_all_review_sessions=exclude_all_review_sessions,
                include_snapshot_threads=include_snapshot_threads,
                snapshot_file_version_ids=snapshot_file_version_ids, filters=bucket_counts_filters,
            )
        # Buckets are counted after authorization and exact-snapshot
        # filtering and before the requested bucket narrows the rows.
        thread_counts = await self.thread_bucket_counts(
            session,
            principal,
            project_policy,
            file_version_id=file_version_id,
            part_id=part_id,
            release_node_id=release_node_id,
            review_session_id=review_session_id,
            exclude_review_session_ids=exclude_review_session_ids,
            exclude_all_review_sessions=exclude_all_review_sessions,
            include_snapshot_threads=include_snapshot_threads,
            snapshot_file_version_ids=snapshot_file_version_ids,
            filters=filters,
        )
        threads, next_key = await self.visible_threads(
            session,
            principal,
            project_policy,
            file_version_id=file_version_id,
            part_id=part_id,
            release_node_id=release_node_id,
            review_session_id=review_session_id,
            exclude_review_session_ids=exclude_review_session_ids,
            exclude_all_review_sessions=exclude_all_review_sessions,
            include_snapshot_threads=include_snapshot_threads,
            snapshot_file_version_ids=snapshot_file_version_ids,
            filters=filters,
            thread_bucket=thread_bucket,
            limit=thread_limit,
            after=after,
        )
        projections = await self.issue_projections(
            session,
            project.id,
            threads,
            message_limit=message_limit,
            attachment_limit=attachment_limit,
        )
        if filters is not None and filters.exact_pin_file and filters.pin_scope == "older_revision":
            # "Pinned on rev N" (Z1b A): the revision whose model holds each Issue's pin, read from
            # the pin row itself (the thread's pinned_file_version_id is not kept by every pin path).
            # On a project file (3.11d) it is the version number holding the pin ("Pinned on version N").
            shapes = ("pin", "pin_3d") if filters.dimension is None else (("pin",) if filters.dimension == "2d" else ("pin_3d",))
            pin_versions = {
                row.id: next((pin.file_version_id for pin in row.annotations if pin.shape in shapes), None)
                for row in projections
            }
            pinned_versions = tuple({version for version in pin_versions.values() if version is not None})
            if part_id is not None:
                revisions = await self.pinned_on_revisions(
                    session, organization_id=project.org_id, part_id=part_id, file_version_ids=pinned_versions)
                for row in projections:
                    version = pin_versions.get(row.id)
                    if version is not None:
                        row.pinned_on_revision = revisions.get(version)
            else:
                numbers = await self.pinned_on_versions(
                    session, organization_id=project.org_id, file_version_ids=pinned_versions)
                for row in projections:
                    version = pin_versions.get(row.id)
                    if version is not None:
                        row.pinned_on_version = numbers.get(version)
        standalone = [
            annotation
            for thread in projections
            if thread.dfm_detail is None
            for annotation in thread.annotations
        ]
        return CollaborationProjection(
            project_id=project.id,
            thread_bucket=thread_bucket,
            thread_counts=thread_counts,
            matching_counts=thread_counts,
            bucket_counts=bucket_counts,
            threads=projections,
            standalone_annotations=standalone,
        ), next_key

    async def issue_projection(
        self,
        session: AsyncSession,
        thread: Thread,
        *,
        message_limit: int = 200,
        attachment_limit: int = 100,
    ) -> ThreadProjection:
        """One Issue, with its tasks: the single read and every command's
        answer. Its `messages` are the newest `message_limit` messages
        (comments, system and decision lines), oldest first;
        `messages_truncated` says older ones read on `/comments`."""

        return (
            await self.issue_projections(
                session,
                thread.project_id,
                [thread],
                message_limit=message_limit,
                attachment_limit=attachment_limit,
                with_tasks=True,
                newest_messages=True,
            )
        )[0]

    async def issue_projections(
        self,
        session: AsyncSession,
        project_id: UUID | None,
        threads: list[Thread],
        *,
        message_limit: int,
        attachment_limit: int,
        with_tasks: bool = False,
        newest_messages: bool = False,
    ) -> list[ThreadProjection]:
        """The Issues as list rows: `tasks` null, their counts and soonest
        open due date served (21-issues-tasks G2 fix, item 13); with
        `with_tasks`, each Issue's tasks as well. Each Issue carries at most
        `message_limit` of its messages, cut in SQL: the first ones, or with
        `newest_messages` the newest ones, served oldest first either way;
        `message_limit` 0 loads none and still counts them."""
        if not threads:
            return []
        organization_id = threads[0].org_id
        thread_ids = [thread.id for thread in threads]
        messages, message_totals = await self._messages_cut(
            session, organization_id, thread_ids, limit=message_limit, newest=newest_messages
        )
        commenters = await self._commenters(session, organization_id, thread_ids)
        annotations = list(
            (
                await session.execute(
                    select(Annotation)
                    .where(
                        Annotation.org_id == organization_id,
                        Annotation.thread_id.in_(thread_ids),
                    )
                    .order_by(Annotation.created_at, Annotation.id)
                )
            ).scalars()
        )
        details = {
            row.thread_id: row
            for row in (
                await session.execute(
                    select(DfmThreadDetail).where(
                        DfmThreadDetail.org_id == organization_id,
                        DfmThreadDetail.thread_id.in_(thread_ids),
                    )
                )
            ).scalars()
        }
        attachments = list(
            (
                await session.execute(
                    select(ThreadAttachment)
                    .where(
                        ThreadAttachment.org_id == organization_id,
                        ThreadAttachment.thread_id.in_(thread_ids),
                        ThreadAttachment.status == "ready",
                    )
                    .order_by(ThreadAttachment.created_at, ThreadAttachment.id)
                )
            ).scalars()
        )
        mentions_by_message, mentions_by_thread = await self.mention_rows(
            session, organization_id, thread_ids=thread_ids
        )
        tasks = list(
            (
                await session.execute(
                    select(Task)
                    .where(Task.org_id == organization_id, Task.thread_id.in_(thread_ids))
                    .order_by(Task.made_at, Task.id)
                )
            ).scalars()
        )
        unread = await self.unread(session, organization_id, thread_ids)
        following = await self.following(session, organization_id, thread_ids)
        left_from = {thread.from_release_node_id for thread in threads} - {None}
        from_revisions = {
            node_id: number
            for node_id, number in (
                await session.execute(
                    select(Node.id, Node.revision_number).where(
                        Node.org_id == organization_id, Node.id.in_(left_from)
                    )
                )
            ).all()
        } if left_from else {}

        profile_ids = {
            value
            for value in (
                *(thread.created_by for thread in threads),
                *(thread.archived_by for thread in threads),
                *(thread.resolved_by for thread in threads),
                *(message.author_id for message in messages),
                *(person for people, _count in commenters.values() for person, _written in people),
                *(
                    person
                    for task in tasks
                    for person in (task.owner_id, task.made_by, task.done_by, task.reopened_by)
                ),
                *(person for people in mentions_by_message.values() for person in people),
                *(person for people in mentions_by_thread.values() for person in people),
            )
            if value is not None
        }
        profiles = {
            row.id: row
            for row in (
                await session.execute(select(Profile).where(Profile.id.in_(profile_ids)))
            ).scalars()
        } if profile_ids else {}
        org_roles = {
            row.user_id: row.role_key
            for row in (
                await session.execute(
                    select(OrganizationMember).where(
                        OrganizationMember.org_id == organization_id,
                        OrganizationMember.user_id.in_(profile_ids),
                    )
                )
            ).scalars()
        } if profile_ids else {}
        def user_payload(user_id: UUID | None) -> dict[str, Any] | None:
            profile = profiles.get(user_id) if user_id is not None else None
            if profile is None:
                return None
            return {
                "id": profile.id,
                "email": profile.email,
                "full_name": profile.full_name.strip() or profile.email,
                "avatar_url": profile.avatar_url,
                "created_at": profile.created_at,
                # Project roles do not exist in the flat org (R17, R88).
                "project_role_key": None,
                "organization_role_key": org_roles.get(profile.id),
            }

        def name(user_id: UUID | None) -> str | None:
            # The null rule: a blank name is no name (20-uprev's `_names`).
            profile = profiles.get(user_id) if user_id is not None else None
            return (profile.full_name or "").strip() or None if profile is not None else None

        tasks_by_thread: dict[UUID, list[dict[str, Any]]] = defaultdict(list)
        for task in tasks:
            tasks_by_thread[task.thread_id].append(self.task_payload(task, name))

        messages_by_thread: dict[UUID, list[ThreadMessage]] = defaultdict(list)
        annotations_by_thread: dict[UUID, list[Annotation]] = defaultdict(list)
        attachments_by_thread: dict[UUID, list[ThreadAttachment]] = defaultdict(list)
        attachments_by_message: dict[UUID, list[ThreadAttachment]] = defaultdict(list)
        for message in messages:
            messages_by_thread[message.thread_id].append(message)
        for annotation in annotations:
            annotations_by_thread[annotation.thread_id].append(annotation)
        for attachment in attachments:
            if attachment.message_id is None:
                attachments_by_thread[attachment.thread_id].append(attachment)
            else:
                attachments_by_message[attachment.message_id].append(attachment)

        output: list[ThreadProjection] = []
        for thread in threads:
            thread_messages = messages_by_thread[thread.id]
            # The Issue's one pin, the first as the pin commands read it.
            pin = next(
                (annotation for annotation in annotations_by_thread[thread.id] if pin_target(annotation)),
                None,
            )
            detail = details.get(thread.id)
            severity, severity_source = effective_issue_severity(thread, pin, detail)
            output.append(
                ThreadProjection.model_validate(
                    {
                        "id": thread.id,
                        "project_id": thread.project_id,
                        "quick_review_item_id": thread.quick_review_item_id,
                        "review_session_id": thread.review_session_id,
                        "file_version_id": thread.file_version_id,
                        "part_id": thread.part_id,
                        "checkin_id": thread.checkin_id,
                        "created_by": thread.created_by,
                        # A row the ground migration did not reach still
                        # reads as one of the four kinds (R120).
                        "thread_type": issue_kind(thread.thread_type),
                        "title": thread.title,
                        "body": thread.body,
                        "status": thread.status,
                        "resolved_by": thread.resolved_by,
                        "resolved_by_name": name(thread.resolved_by),
                        "resolved_at": thread.resolved_at,
                        "archived_at": thread.archived_at,
                        "archived_by": thread.archived_by,
                        "archived_by_user": user_payload(thread.archived_by),
                        "created_at": thread.created_at,
                        "updated_at": thread.updated_at,
                        "author": user_payload(thread.created_by),
                        "body_edited_at": thread.body_edited_at,
                        "body_edited_by": thread.body_edited_by_user_id,
                        "body_editor_display_name": thread.body_editor_display_name,
                        "release_node_id": thread.release_node_id,
                        "from_release_node_id": thread.from_release_node_id,
                        "from_revision": from_revisions.get(thread.from_release_node_id),
                        "draft_label": thread.draft_label,
                        "born_as_task": thread.born_as_task,
                        "author_display_name": thread.author_display_name,
                        "outcome": thread.outcome,
                        "reopened": thread.reopened,
                        "carry": thread.carry,
                        "tasks": tasks_by_thread[thread.id] if with_tasks else None,
                        "task_counts": {
                            state: sum(
                                1 for task in tasks_by_thread[thread.id] if task["state"] == state
                            )
                            for state in ("open", "completed", "scrapped")
                        },
                        "severity": severity,
                        "severity_source": severity_source,
                        "pin_severity": severity if pin is not None else None,
                        # Which view the pin sits on (R325): the model or the
                        # drawing; null with no pin.
                        "pin_target": pin_target(pin) if pin is not None else None,
                        "pinned_file_version_id": thread.pinned_file_version_id,
                        # The pin's own draft tag, kept on its annotation row
                        # (21-issues-tasks G2 fix, item 9).
                        "pin_draft_label": pin.draft_label if pin is not None else None,
                        "unread": unread.get(thread.id, True),
                        "following": following.get(thread.id, False),
                        "mentions": [
                            {"user_id": person, "name": name(person)}
                            for person in mentions_by_thread[thread.id]
                        ],
                        "next_due": min(
                            (
                                task["due"]
                                for task in tasks_by_thread[thread.id]
                                if task["state"] == "open" and task["due"] is not None
                            ),
                            default=None,
                        ),
                        "dfm_detail": None
                        if detail is None
                        else {
                            "thread_id": detail.thread_id,
                            "category": detail.category,
                            "location_label": detail.location_label,
                            "pin_number": detail.pin_number,
                            "workflow_status": detail.workflow_status,
                            "priority": detail.priority,
                            "tags": detail.tags,
                            "created_at": detail.created_at,
                            "updated_at": detail.updated_at,
                        },
                        "messages": [
                            self.message_payload(
                                message,
                                user_payload(message.author_id),
                                [
                                    self.attachment_payload(attachment)
                                    for attachment in attachments_by_message[
                                        message.id
                                    ][:attachment_limit]
                                ],
                                [
                                    {"user_id": person, "name": name(person)}
                                    for person in mentions_by_message[message.id]
                                ],
                            )
                            for message in thread_messages
                        ],
                        # Comments only: "n comments" and Delete's confirm
                        # count what people wrote, not system lines.
                        "participants": [
                            {
                                "kind": "member",
                                "user_id": person,
                                "name": name(person),
                                "avatar_url": getattr(profiles.get(person), "avatar_url", None),
                            }
                            if person is not None
                            else {
                                "kind": "visitor",
                                "user_id": None,
                                "name": (written or "").strip() or None,
                                "avatar_url": None,
                            }
                            for person, written in commenters.get(thread.id, ([], 0))[0]
                        ],
                        "participant_count": commenters.get(thread.id, ([], 0))[1],
                        "message_count": message_totals.get(thread.id, (0, 0))[1],
                        # Like with like: every message against the limit.
                        "messages_truncated": message_totals.get(thread.id, (0, 0))[0] > message_limit,
                        "annotations": [
                            {**self.annotation_payload(annotation),
                             "severity": severity if pin_target(annotation) else annotation.severity}
                            for annotation in annotations_by_thread[thread.id]
                        ],
                        "attachments": [
                            self.attachment_payload(attachment)
                            for attachment in attachments_by_thread[thread.id][
                                :attachment_limit
                            ]
                        ],
                    }
                )
            )
        from app.repositories.guest_node_scope import guest_scope
        scope = guest_scope(session)
        if scope is not None:
            for item in output:
                # Carried issues can still refer to an old revision/model.
                # Their discussion remains readable, but those resource
                # references do not inherit the destination node's grant.
                if item.file_version_id not in scope.file_version_ids:
                    item.file_version_id = None
                    item.checkin_id = None
                if item.from_release_node_id not in scope.release_ids:
                    item.from_release_node_id = item.from_revision = None
                item.annotations = [annotation for annotation in item.annotations
                    if annotation.file_version_id in scope.file_version_ids]
                if item.pinned_file_version_id not in scope.file_version_ids:
                    item.pinned_file_version_id = None
                    item.pin_draft_label = item.pin_target = item.pin_severity = None
        return output

    @staticmethod
    async def _messages_cut(
        session: AsyncSession,
        organization_id: UUID,
        thread_ids: list[UUID],
        *,
        limit: int,
        newest: bool,
    ) -> tuple[list[ThreadMessage], dict[UUID, tuple[int, int]]]:
        """Each Issue's first (or newest) `limit` messages of every type
        (comments, system and decision lines, as served at 2965c8d; DFM draws
        all three), oldest first, and each Issue's (messages, comments)
        totals: two statements, whatever the Issues hold (the stress run,
        limits-report.md section 4)."""

        totals = {
            thread_id: (int(total), int(comments))
            for thread_id, total, comments in (
                await session.execute(
                    select(
                        ThreadMessage.thread_id,
                        func.count(),
                        func.count().filter(ThreadMessage.message_type == "comment"),
                    )
                    .where(
                        ThreadMessage.org_id == organization_id,
                        ThreadMessage.thread_id.in_(thread_ids),
                    )
                    .group_by(ThreadMessage.thread_id)
                )
            ).all()
        }
        if limit <= 0:
            # The statement count stays the same whatever the Issues hold.
            return [], totals
        order = (
            (ThreadMessage.created_at.desc(), ThreadMessage.id.desc())
            if newest
            else (ThreadMessage.created_at, ThreadMessage.id)
        )
        ranked = (
            select(
                ThreadMessage.id.label("message_id"),
                func.row_number()
                .over(partition_by=ThreadMessage.thread_id, order_by=order)
                .label("place"),
            )
            .where(
                ThreadMessage.org_id == organization_id,
                ThreadMessage.thread_id.in_(thread_ids),
            )
            .subquery("ranked")
        )
        messages = list(
            (
                await session.execute(
                    select(ThreadMessage)
                    .join(ranked, ranked.c.message_id == ThreadMessage.id)
                    .where(ThreadMessage.org_id == organization_id, ranked.c.place <= limit)
                    .order_by(ThreadMessage.created_at, ThreadMessage.id)
                )
            ).scalars()
        )
        return messages, totals

    @staticmethod
    async def _commenters(
        session: AsyncSession, organization_id: UUID, thread_ids: list[UUID]
    ) -> dict[UUID, tuple[list[tuple[UUID | None, str | None]], int]]:
        """Each Issue's first five commenters, the one whose last comment is
        newest first, and how many commented: a member as (user id, None), a
        guest as (None, the name on their last comment). One statement, cut
        in SQL: five rows an Issue whatever its history (the wave 2 prep
        review fix, item 6)."""

        rows = await session.execute(
            _COMMENTERS,
            {
                "organization_id": organization_id,
                "thread_ids": list(thread_ids),
                "shown": PARTICIPANTS_SHOWN,
            },
        )
        by_thread: dict[UUID, tuple[list[tuple[UUID | None, str | None]], int]] = {}
        for thread_id, author_id, name, total in rows.all():
            people, _ = by_thread.get(thread_id, ([], 0))
            people.append((author_id, None) if author_id is not None else (None, name))
            by_thread[thread_id] = (people, int(total))
        return by_thread

    async def issue_comments_page(
        self,
        session: AsyncSession,
        thread: Thread,
        *,
        after_message_id: UUID | None,
        limit: int,
    ) -> ThreadMessagePage:
        statement = select(ThreadMessage).where(
            ThreadMessage.org_id == thread.org_id,
            ThreadMessage.thread_id == thread.id,
        )
        if after_message_id is not None:
            cursor = (
                await session.execute(
                    select(ThreadMessage).where(
                        ThreadMessage.org_id == thread.org_id,
                        ThreadMessage.thread_id == thread.id,
                        ThreadMessage.id == after_message_id,
                    )
                )
            ).scalar_one_or_none()
            if cursor is not None:
                statement = statement.where(
                    or_(
                        ThreadMessage.created_at > cursor.created_at,
                        and_(
                            ThreadMessage.created_at == cursor.created_at,
                            ThreadMessage.id > cursor.id,
                        ),
                    )
                )
        rows = list(
            (
                await session.execute(
                    statement.order_by(ThreadMessage.created_at, ThreadMessage.id).limit(
                        limit + 1
                    )
                )
            ).scalars()
        )
        page = rows[:limit]
        profile_ids = {row.author_id for row in page if row.author_id is not None}
        profiles = {
            row.id: row
            for row in (
                await session.execute(select(Profile).where(Profile.id.in_(profile_ids)))
            ).scalars()
        } if profile_ids else {}
        # Message-owned ready attachments arrive in one set-based read.
        message_ids = [row.id for row in page]
        attachments_by_message: dict[UUID, list[ThreadAttachment]] = defaultdict(list)
        if message_ids:
            for attachment in (
                await session.execute(
                    select(ThreadAttachment)
                    .where(
                        ThreadAttachment.org_id == thread.org_id,
                        ThreadAttachment.thread_id == thread.id,
                        ThreadAttachment.message_id.in_(message_ids),
                        ThreadAttachment.status == "ready",
                    )
                    .order_by(ThreadAttachment.created_at, ThreadAttachment.id)
                )
            ).scalars():
                attachments_by_message[attachment.message_id].append(attachment)
        mentions_by_message, _ = await self.mention_rows(
            session, thread.org_id, thread_ids=[thread.id]
        )
        mentioned = await self.person_names(
            session, {person for people in mentions_by_message.values() for person in people}
        )
        messages = []
        for row in page:
            profile = profiles.get(row.author_id) if row.author_id is not None else None
            author = None if profile is None else {
                "id": profile.id,
                "email": profile.email,
                "full_name": profile.full_name.strip() or profile.email,
                "avatar_url": profile.avatar_url,
                "created_at": profile.created_at,
                "project_role_key": None,
                "organization_role_key": None,
            }
            messages.append(
                MessageProjection.model_validate(
                    self.message_payload(
                        row,
                        author,
                        [
                            self.attachment_payload(attachment)
                            for attachment in attachments_by_message[row.id]
                        ],
                        [
                            {"user_id": person, "name": mentioned.get(person)}
                            for person in mentions_by_message[row.id]
                        ],
                    )
                )
            )
        return ThreadMessagePage(
            thread_id=thread.id,
            messages=messages,
            next_cursor=page[-1].id if len(rows) > limit else None,
        )

    @staticmethod
    async def receipt(
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        command_kind: str,
        operation_id: UUID,
    ) -> CollaborationCommandReceipt | None:
        return (
            await session.execute(
                select(CollaborationCommandReceipt).where(
                    CollaborationCommandReceipt.org_id == principal.requested_org_id,
                    CollaborationCommandReceipt.actor_user_id == principal.user_id,
                    CollaborationCommandReceipt.command_kind == command_kind,
                    CollaborationCommandReceipt.operation_id == operation_id,
                )
            )
        ).scalar_one_or_none()

    @staticmethod
    def add_receipt(
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        *,
        command_kind: str,
        operation_id: UUID,
        request_hash: str,
        project_id: UUID | None,
        result: dict[str, Any],
        quick_review_item_id: UUID | None = None,
    ) -> None:
        if principal.requested_org_id is None:
            raise ValueError("An active organization is required for receipts.")
        session.add(
            CollaborationCommandReceipt(
                actor_user_id=principal.user_id,
                command_kind=command_kind,
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=project_id,
                quick_review_item_id=quick_review_item_id,
                result=result,
                org_id=principal.requested_org_id,
            )
        )

    @staticmethod
    def message_payload(
        message: ThreadMessage,
        author: dict[str, Any] | None,
        attachments: list[dict[str, Any]] | None = None,
        mentions: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        return {
            "id": message.id,
            "thread_id": message.thread_id,
            "author_id": message.author_id,
            "body": message.body,
            "message_type": message.message_type,
            "activity": message.activity,
            "created_at": message.created_at,
            "updated_at": message.updated_at,
            "author": author,
            "attachments": attachments or [],
            "edited_at": message.edited_at,
            "mentions": mentions or [],
        }

    @staticmethod
    async def unread(
        session: AsyncSession, organization_id: UUID, thread_ids: list[UUID]
    ) -> dict[UUID, bool]:
        """Each Issue's unread mark for the caller, the transaction's user, in
        one statement for the whole list (contract section 4.5; R123, R290):
        no read of theirs, or one older than the newest of the Issue's raise
        and its comments not written by them."""

        rows = await session.execute(
            text(
                """
                select thread.id,
                       reading.last_read_at is null
                       or reading.last_read_at < greatest(
                         thread.created_at,
                         coalesce(
                           (
                             select max(message.created_at)
                             from public.thread_messages as message
                             where message.org_id = thread.org_id
                               and message.thread_id = thread.id
                               and message.message_type = 'comment'
                               and message.author_id is distinct from viewer.id
                           ),
                           thread.created_at
                         )
                       ) as unread
                from public.threads as thread
                cross join (
                  select nullif(current_setting('app.current_user_id', true), '')::uuid as id
                ) as viewer
                left join public.thread_reads as reading
                  on reading.org_id = thread.org_id
                 and reading.thread_id = thread.id
                 and reading.user_id = viewer.id
                where thread.org_id = :organization_id
                  and thread.id = any(:thread_ids)
                """
            ),
            {"organization_id": organization_id, "thread_ids": list(thread_ids)},
        )
        return {thread_id: bool(value) for thread_id, value in rows.all()}

    @staticmethod
    async def following(
        session: AsyncSession, organization_id: UUID, thread_ids: list[UUID]
    ) -> dict[UUID, bool]:
        """Whether the caller, the transaction's user, follows each Issue
        (activity-inbox D4), in one statement for the whole list. An Issue
        missing from the answer has no row of theirs: they do not follow it."""

        rows = await session.execute(
            text(
                """
                select follower.thread_id, follower.following
                from public.issue_followers as follower
                where follower.org_id = :organization_id
                  and follower.thread_id = any(:thread_ids)
                  and follower.user_id = nullif(current_setting('app.current_user_id', true), '')::uuid
                """
            ),
            {"organization_id": organization_id, "thread_ids": list(thread_ids)},
        )
        return {thread_id: bool(value) for thread_id, value in rows.all()}

    @staticmethod
    def task_payload(task: Task, name: Any) -> dict[str, Any]:
        stored = dict(task.fields or {})
        scrap_reason = stored.pop("scrap_reason", None)
        # Every key of the task's type, null when empty; a stored key of no
        # type is not served.
        fields = TASK_FIELDS_SERVED[task.type].model_validate(
            {key: stored.get(key) for key in TASK_FIELDS_SERVED_KEYS[task.type]}
        )
        return {
            "id": task.id,
            "thread_id": task.thread_id,
            "type": task.type,
            "title": task.title,
            "owner_id": task.owner_id,
            "owner_name": name(task.owner_id),
            "due": task.due,
            "state": task.state,
            "fields": fields,
            "scrap_reason": scrap_reason if task.state == "scrapped" else None,
            "made_by": task.made_by,
            "made_by_name": name(task.made_by),
            "made_at": task.made_at,
            "done_by": task.done_by,
            "done_by_name": name(task.done_by),
            "done_at": task.done_at,
            "reopened_by": task.reopened_by,
            "reopened_by_name": name(task.reopened_by),
            "reopened_at": task.reopened_at,
        }

    async def task_projection(self, session: AsyncSession, task: Task) -> TaskProjection:
        people = {task.owner_id, task.made_by, task.done_by, task.reopened_by} - {None}
        names = {
            user_id: (full_name or "").strip() or None
            for user_id, full_name in (
                await session.execute(
                    select(Profile.id, Profile.full_name).where(Profile.id.in_(people))
                )
            ).all()
        }
        return TaskProjection.model_validate(self.task_payload(task, names.get))

    @staticmethod
    async def mention_rows(
        session: AsyncSession,
        organization_id: UUID,
        *,
        thread_ids: list[UUID] | None = None,
        message_ids: list[UUID] | None = None,
    ) -> tuple[dict[UUID, list[UUID]], dict[UUID, list[UUID]]]:
        """The people each comment names, and each Issue's own text, by their
        mention rows, oldest first. A name removed after its row was opened
        keeps the row, and stays listed (R248: only an unopened row goes)."""

        statement = select(
            ThreadMention.thread_id, ThreadMention.message_id, ThreadMention.mentioned_user_id
        ).where(ThreadMention.org_id == organization_id)
        if thread_ids is not None:
            statement = statement.where(ThreadMention.thread_id.in_(thread_ids))
        if message_ids is not None:
            statement = statement.where(ThreadMention.message_id.in_(message_ids))
        by_message: dict[UUID, list[UUID]] = defaultdict(list)
        by_thread: dict[UUID, list[UUID]] = defaultdict(list)
        for thread_id, message_id, user_id in (
            await session.execute(
                statement.order_by(ThreadMention.created_at, ThreadMention.id)
            )
        ).all():
            people = by_thread[thread_id] if message_id is None else by_message[message_id]
            if user_id not in people:
                people.append(user_id)
        return by_message, by_thread

    @staticmethod
    async def person_names(session: AsyncSession, user_ids: set[UUID]) -> dict[UUID, str | None]:
        """Each person's name under the null rule: a blank name reads null."""

        if not user_ids:
            return {}
        return {
            user_id: (full_name or "").strip() or None
            for user_id, full_name in (
                await session.execute(
                    select(Profile.id, Profile.full_name).where(Profile.id.in_(user_ids))
                )
            ).all()
        }

    @staticmethod
    def annotation_payload(annotation: Annotation) -> dict[str, Any]:
        return {
            "id": annotation.id,
            "thread_id": annotation.thread_id,
            "file_version_id": annotation.file_version_id,
            "created_by": annotation.created_by,
            "page_number": annotation.page_number,
            "shape": annotation.shape,
            "x_percent": float(annotation.x_percent)
            if annotation.x_percent is not None
            else None,
            "y_percent": float(annotation.y_percent)
            if annotation.y_percent is not None
            else None,
            "geometry": annotation.geometry,
            "severity": annotation.severity,
            "created_at": annotation.created_at,
            "updated_at": annotation.updated_at,
        }

    @staticmethod
    def attachment_payload(attachment: ThreadAttachment) -> dict[str, Any]:
        return {
            "attachment_id": attachment.id,
            "thread_id": attachment.thread_id,
            "message_id": attachment.message_id,
            "file_name": attachment.file_name,
            "content_type": attachment.mime_type,
            "size_bytes": attachment.size_bytes,
            "uploaded_by": attachment.uploaded_by,
            "created_at": attachment.created_at,
            "ready_at": attachment.ready_at,
            "state": "ready",
        }

    @staticmethod
    def now() -> datetime:
        return datetime.now(UTC)
