from __future__ import annotations

import json

from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic_core import to_jsonable_python
from sqlalchemy import and_, case, func, literal, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.repositories.structure_captures import snapshot_states

from app.models.files import (
    AssemblyRevisionUsage,
    Checkin,
    CheckinFile,
    RevisionChild,
    FileVersion,
    FileVersionViewerPreference,
    PartViewerPreference,
    Node,
    Part,
    PartMember,
    ProjectFile,
    ProjectProductRoot,
    RelatedFileAssociation,
)
from app.models.tenancy import Profile
from app.repositories.command_receipts import IdempotencyConflict, command_replay
from app.services.change_states import TERMINAL_CHANGE_STATES
from app.repositories.product_structure_kernel import (
    load_structure_state,
    snapshot_ineligibility,
)
from app.services.product_structure.compatibility import (
    compatibility_parent_by_child,
)
from app.services.product_structure.authority import (
    ProductStructureAuthorityError,
    load_product_structure_authority,
)
from app.services.product_structure.graph import StructureGraph, build_graph
from app.services.product_structure.types import StructureState
from app.services.part_tree import build_tree


_CHANGE_STATUS: dict[str, str] = {
    "draft": "in_work",
    "request_submitted": "in_work",
    "request_approved": "in_work",
    "checked_out": "in_work",
    "checked_in": "in_work",
    "in_review": "in_review",
    "approved": "released",
    "rejected": "in_work",
    "released": "merged",
    "request_rejected": "abandoned",
    "withdrawn": "abandoned",
    "abandoned": "abandoned",
}


def _node_state_expression(node: Any) -> Any:
    """A release is current when the Part points at it; otherwise superseded.

    `nodes.release_state` was deleted — `parts.current_release_id` is the single
    source of truth, so the state is derived rather than stored. Every query
    using this must already have `Part` joined.
    """
    return case(
        (
            node.kind == "release",
            case(
                (Part.current_release_id == node.id, literal("current")),
                else_=literal("superseded"),
            ),
        ),
        else_=node.change_state,
    )


def release_display_label(revision_number: int | None) -> str:
    """The one revision label: Revision N, everywhere."""
    return f"Revision {revision_number}" if revision_number is not None else "Revision"


@dataclass(frozen=True, slots=True)
class PartLockTarget:
    part_id: UUID
    project_id: UUID


@dataclass(frozen=True, slots=True)
class HistoricalFileVersionTarget:
    project_id: UUID
    file: ProjectFile
    version: FileVersion


@dataclass(frozen=True, slots=True)
class PartSnapshotFileTarget:
    part_id: UUID
    project_id: UUID
    checkin_id: UUID
    file: ProjectFile
    version: FileVersion


@dataclass(frozen=True, slots=True)
class RelatedSnapshotFileTarget:
    """The Related twin of `PartSnapshotFileTarget` (#64).

    Resolved through the *active association* — never through native
    `checkin_files` membership, which answers a different question and must
    not be reused as Related authorization. A soft-removed association stops
    resolving here, exactly like the Files region stops listing it.
    """

    part_id: UUID
    project_id: UUID
    checkin_id: UUID
    file: ProjectFile
    version: FileVersion
    association_id: UUID
    classification: str


@dataclass(frozen=True, slots=True)
class PartSnapshotMember:
    file_id: UUID
    file_version_id: UUID


@dataclass(frozen=True, slots=True)
class PartSnapshotTarget:
    part_id: UUID
    project_id: UUID
    checkin_id: UUID
    members: tuple[PartSnapshotMember, ...]


def _context_value(row: object, name: str) -> object:
    if isinstance(row, dict):
        return row[name]
    mapping = getattr(row, "_mapping", None)
    if mapping is not None:
        return mapping[name]
    return getattr(row, name)


def part_file_version_context_payloads(
    owner_rows: Sequence[object],
    promoter_rows: Sequence[object],
) -> list[dict[str, object]]:
    """Build concise, user-visible contexts without exposing folded fast Changes."""

    promoted_checkins = {_context_value(row, "checkin_id") for row in promoter_rows}
    candidates: list[object] = []
    for row in owner_rows:
        folded = (
            _context_value(row, "node_kind") == "change"
            and _context_value(row, "node_path") == "fast"
            and _context_value(row, "node_state") in {"approved", "released"}
            and _context_value(row, "checkin_id") in promoted_checkins
        )
        if not folded:
            candidates.append(row)
    candidates.extend(promoter_rows)

    output: list[dict[str, object]] = []
    seen: set[tuple[object, object]] = set()
    for row in candidates:
        key = (
            _context_value(row, "node_id"),
            _context_value(row, "checkin_id"),
        )
        if key in seen:
            continue
        seen.add(key)
        output.append(
            {
                "part_id": _context_value(row, "part_id"),
                "part_name": _context_value(row, "part_name"),
                "node_id": key[0],
                "node_kind": _context_value(row, "node_kind"),
                "node_label": _context_value(row, "node_label"),
                "node_state": _context_value(row, "node_state"),
                "checkin_id": key[1],
                "checkin_seq": _context_value(row, "checkin_seq"),
                "checkin_note": _context_value(row, "checkin_note"),
                "checked_in_at": _context_value(row, "checked_in_at"),
            }
        )
    return output


class PartLockRepositoryError(RuntimeError):
    def __init__(
        self,
        code: str,
        *,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(code)
        self.code = code
        self.details = details or {}


@dataclass(frozen=True, slots=True)
class _NormalizedVersionRead:
    state: StructureState
    graph: StructureGraph


async def _latched_read_state(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
) -> _NormalizedVersionRead | None:
    """Return normalized serving state only after the irreversible latch.

    Projects without the explicit root association predate the normalized
    backfill and retain the compatibility projection. Once latched, a missing or
    invalid normalized graph is unavailable: callers may not recover by
    consulting ``parent_part_id`` or ``revision_children``.
    """
    try:
        authority = await load_product_structure_authority(
            session,
            organization_id=organization_id,
            project_id=project_id,
        )
    except ProductStructureAuthorityError as error:
        raise PartLockRepositoryError("product_structure_unavailable") from error
    if authority is None or not authority.normalized_only:
        return None
    snapshot = await load_structure_state(
        session,
        organization_id=organization_id,
        project_id=project_id,
    )
    if snapshot is None or snapshot.state is None:
        raise PartLockRepositoryError("product_structure_unavailable")
    if snapshot_ineligibility(snapshot, normalized_only=True) is not None:
        raise PartLockRepositoryError("product_structure_unavailable")
    validation = build_graph(snapshot.state)
    if validation.graph is None:
        raise PartLockRepositoryError("product_structure_unavailable")
    return _NormalizedVersionRead(snapshot.state, validation.graph)


_MERGE_CAD_VIEWER_PREFERENCES = text(
    """
    insert into public.file_version_viewer_preferences (org_id, user_id, file_version_id, viewer_prefs)
    values (cast(:org_id as uuid), cast(:user_id as uuid), cast(:file_version_id as uuid),
            jsonb_build_object('cad', cast(:cad as jsonb)))
    on conflict (user_id, file_version_id)
    do update set viewer_prefs = public.file_version_viewer_preferences.viewer_prefs
                    || jsonb_build_object('cad', (coalesce(public.file_version_viewer_preferences.viewer_prefs -> 'cad',
                                                           '{}'::jsonb) || cast(:cad as jsonb)) - cast(:clear as text[])),
                  updated_at = now()
    returning viewer_prefs
    """
)


class VersionRepository:
    """Temporary compatibility reads over the Rev B Part aggregate.

    Ticket 06 replaces the legacy graph projection.  Until then these adapters
    keep file history and version identity usable without retaining any mutable
    graph command machinery.
    """

    @staticmethod
    async def historical_file_version_target(
        session: AsyncSession,
        organization_id: UUID,
        file_version_id: UUID,
    ) -> HistoricalFileVersionTarget | None:
        row = (
            await session.execute(
                select(ProjectFile, FileVersion)
                .join(
                    FileVersion,
                    and_(
                        FileVersion.org_id == ProjectFile.org_id,
                        FileVersion.file_id == ProjectFile.id,
                    ),
                )
                .where(
                    ProjectFile.org_id == organization_id,
                    FileVersion.org_id == organization_id,
                    FileVersion.id == file_version_id,
                )
            )
        ).one_or_none()
        if row is None:
            return None
        file, version = row
        return HistoricalFileVersionTarget(file.project_id, file, version)

    @staticmethod
    async def snapshot_file_target(
        session: AsyncSession,
        organization_id: UUID,
        *,
        part_id: UUID,
        checkin_id: UUID,
        file_version_id: UUID,
    ) -> PartSnapshotFileTarget | None:
        row = (
            await session.execute(
                select(Part, Checkin, ProjectFile, FileVersion)
                .join(
                    Node,
                    and_(Node.org_id == Part.org_id, Node.part_id == Part.id),
                )
                .join(
                    Checkin,
                    and_(Checkin.org_id == Node.org_id, Checkin.node_id == Node.id),
                )
                .join(
                    CheckinFile,
                    and_(
                        CheckinFile.org_id == Checkin.org_id,
                        CheckinFile.checkin_id == Checkin.id,
                    ),
                )
                .join(
                    FileVersion,
                    and_(
                        FileVersion.org_id == CheckinFile.org_id,
                        FileVersion.id == CheckinFile.file_version_id,
                    ),
                )
                .join(
                    ProjectFile,
                    and_(
                        ProjectFile.org_id == FileVersion.org_id,
                        ProjectFile.id == FileVersion.file_id,
                        ProjectFile.project_id == Part.project_id,
                    ),
                )
                .where(
                    Part.org_id == organization_id,
                    Part.id == part_id,
                    Part.component_ref.is_(None),
                    Checkin.id == checkin_id,
                    FileVersion.id == file_version_id,
                )
            )
        ).one_or_none()
        if row is None:
            return None
        part, checkin, file, version = row
        return PartSnapshotFileTarget(
            part_id=part.id,
            project_id=part.project_id,
            checkin_id=checkin.id,
            file=file,
            version=version,
        )

    @staticmethod
    async def related_snapshot_file_target(
        session: AsyncSession,
        organization_id: UUID,
        *,
        part_id: UUID,
        checkin_id: UUID,
        file_version_id: UUID,
    ) -> RelatedSnapshotFileTarget | None:
        """Resolve a Related download through the active association only.

        The join chain is `Part → Node → Check-in → related_file_associations
        (active) → FileVersion → ProjectFile` — deliberately not
        `checkin_files`: native membership neither gates nor vouches for a
        supplemental association.
        """
        row = (
            await session.execute(
                select(Part, Checkin, ProjectFile, FileVersion, RelatedFileAssociation)
                .join(
                    Node,
                    and_(Node.org_id == Part.org_id, Node.part_id == Part.id),
                )
                .join(
                    Checkin,
                    and_(Checkin.org_id == Node.org_id, Checkin.node_id == Node.id),
                )
                .join(
                    RelatedFileAssociation,
                    and_(
                        RelatedFileAssociation.org_id == Checkin.org_id,
                        RelatedFileAssociation.checkin_id == Checkin.id,
                        RelatedFileAssociation.file_version_id == file_version_id,
                        RelatedFileAssociation.removed_at.is_(None),
                    ),
                )
                .join(
                    FileVersion,
                    and_(
                        FileVersion.org_id == RelatedFileAssociation.org_id,
                        FileVersion.id == RelatedFileAssociation.file_version_id,
                    ),
                )
                .join(
                    ProjectFile,
                    and_(
                        ProjectFile.org_id == FileVersion.org_id,
                        ProjectFile.id == FileVersion.file_id,
                        ProjectFile.project_id == Part.project_id,
                    ),
                )
                .where(
                    Part.org_id == organization_id,
                    Part.id == part_id,
                    Part.component_ref.is_(None),
                    Checkin.id == checkin_id,
                )
            )
        ).one_or_none()
        if row is None:
            return None
        part, checkin, file, version, association = row
        return RelatedSnapshotFileTarget(
            part_id=part.id,
            project_id=part.project_id,
            checkin_id=checkin.id,
            file=file,
            version=version,
            association_id=association.id,
            classification=association.classification,
        )

    @staticmethod
    async def release_node_for_checkin(
        session: AsyncSession,
        organization_id: UUID,
        *,
        part_id: UUID,
        checkin_id: UUID,
    ) -> UUID | None:
        """The revision (release node) a saved check-in belongs to.

        An Issue is keyed to its revision (rebuild ground). The mapping is the
        ground migration's backfill: the release that promoted the check-in,
        else the release that owns it, else the owning change's base release,
        else the part's current release.
        """

        owner = aliased(Node)
        promoted = aliased(Node)
        row = (
            await session.execute(
                select(
                    promoted.id,
                    owner.kind,
                    owner.id,
                    owner.based_on_release_id,
                    Part.current_release_id,
                )
                .select_from(Checkin)
                .join(
                    owner,
                    and_(owner.org_id == Checkin.org_id, owner.id == Checkin.node_id),
                )
                .join(
                    Part,
                    and_(Part.org_id == owner.org_id, Part.id == owner.part_id),
                )
                .outerjoin(
                    promoted,
                    and_(
                        promoted.org_id == Checkin.org_id,
                        promoted.part_id == Part.id,
                        promoted.kind == "release",
                        promoted.promoted_checkin_id == Checkin.id,
                    ),
                )
                .where(
                    Checkin.org_id == organization_id,
                    Checkin.id == checkin_id,
                    Part.id == part_id,
                )
                .limit(1)
            )
        ).one_or_none()
        if row is None:
            return None
        promoted_id, owner_kind, owner_id, based_on_release_id, current_release_id = row
        if promoted_id is not None:
            return promoted_id
        if owner_kind == "release":
            return owner_id
        return based_on_release_id or current_release_id

    @staticmethod
    async def exact_snapshot_target(
        session: AsyncSession,
        organization_id: UUID,
        *,
        project_id: UUID,
        part_id: UUID,
        checkin_id: UUID,
    ) -> PartSnapshotTarget | None:
        rows = (
            await session.execute(
                select(
                    Part.id.label("part_id"),
                    Part.project_id.label("project_id"),
                    Checkin.id.label("checkin_id"),
                    ProjectFile.id.label("file_id"),
                    FileVersion.id.label("file_version_id"),
                )
                .select_from(Part)
                .join(
                    Node,
                    and_(Node.org_id == Part.org_id, Node.part_id == Part.id),
                )
                .join(
                    Checkin,
                    and_(Checkin.org_id == Node.org_id, Checkin.node_id == Node.id),
                )
                .outerjoin(
                    CheckinFile,
                    and_(
                        CheckinFile.org_id == Checkin.org_id,
                        CheckinFile.checkin_id == Checkin.id,
                    ),
                )
                .outerjoin(
                    FileVersion,
                    and_(
                        FileVersion.org_id == CheckinFile.org_id,
                        FileVersion.id == CheckinFile.file_version_id,
                    ),
                )
                .outerjoin(
                    ProjectFile,
                    and_(
                        ProjectFile.org_id == FileVersion.org_id,
                        ProjectFile.id == FileVersion.file_id,
                        ProjectFile.project_id == Part.project_id,
                    ),
                )
                .where(
                    Part.org_id == organization_id,
                    Part.project_id == project_id,
                    Part.id == part_id,
                    Part.component_ref.is_(None),
                    Checkin.id == checkin_id,
                )
                .order_by(FileVersion.id)
            )
        ).all()
        if not rows:
            return None

        first = rows[0]
        members = tuple(
            sorted(
                (
                    PartSnapshotMember(
                        file_id=row.file_id,
                        file_version_id=row.file_version_id,
                    )
                    for row in rows
                    if row.file_id is not None and row.file_version_id is not None
                ),
                key=lambda member: str(member.file_version_id),
            )
        )
        return PartSnapshotTarget(
            part_id=first.part_id,
            project_id=first.project_id,
            checkin_id=first.checkin_id,
            members=members,
        )

    @staticmethod
    async def file_version_part_contexts(
        session: AsyncSession,
        organization_id: UUID,
        *,
        project_id: UUID,
        file_version_id: UUID,
    ) -> list[dict[str, object]]:
        base = (
            select(
                Part.id.label("part_id"),
                Part.name.label("part_name"),
                Node.id.label("node_id"),
                Node.kind.label("node_kind"),
                Node.label.label("node_label"),
                _node_state_expression(Node).label("node_state"),
                Node.path.label("node_path"),
                Checkin.id.label("checkin_id"),
                Checkin.seq.label("checkin_seq"),
                Checkin.note.label("checkin_note"),
                Checkin.checked_in_at.label("checked_in_at"),
            )
            .select_from(CheckinFile)
            .join(
                Checkin,
                and_(
                    Checkin.org_id == CheckinFile.org_id,
                    Checkin.id == CheckinFile.checkin_id,
                ),
            )
            .join(
                Node,
                and_(Node.org_id == Checkin.org_id, Node.id == Checkin.node_id),
            )
            .join(
                Part,
                and_(Part.org_id == Node.org_id, Part.id == Node.part_id),
            )
            .where(
                CheckinFile.org_id == organization_id,
                CheckinFile.file_version_id == file_version_id,
                Part.project_id == project_id,
                Part.component_ref.is_(None),
            )
        )
        owner_rows = list(
            (
                await session.execute(
                    base.order_by(Part.name, Part.id, Checkin.checked_in_at, Checkin.id)
                )
            ).all()
        )

        from sqlalchemy.orm import aliased

        release = aliased(Node)
        promoter_rows = list(
            (
                await session.execute(
                    select(
                        Part.id.label("part_id"),
                        Part.name.label("part_name"),
                        release.id.label("node_id"),
                        release.kind.label("node_kind"),
                        release.label.label("node_label"),
                        _node_state_expression(release).label("node_state"),
                        release.path.label("node_path"),
                        Checkin.id.label("checkin_id"),
                        Checkin.seq.label("checkin_seq"),
                        Checkin.note.label("checkin_note"),
                        Checkin.checked_in_at.label("checked_in_at"),
                    )
                    .select_from(CheckinFile)
                    .join(
                        Checkin,
                        and_(
                            Checkin.org_id == CheckinFile.org_id,
                            Checkin.id == CheckinFile.checkin_id,
                        ),
                    )
                    .join(
                        release,
                        and_(
                            release.org_id == Checkin.org_id,
                            release.promoted_checkin_id == Checkin.id,
                            release.kind == "release",
                        ),
                    )
                    .join(
                        Part,
                        and_(Part.org_id == release.org_id, Part.id == release.part_id),
                    )
                    .where(
                        CheckinFile.org_id == organization_id,
                        CheckinFile.file_version_id == file_version_id,
                        Part.project_id == project_id,
                        Part.component_ref.is_(None),
                    )
                    .order_by(Part.name, Part.id, Checkin.checked_in_at, Checkin.id)
                )
            ).all()
        )
        return part_file_version_context_payloads(owner_rows, promoter_rows)

    @staticmethod
    async def part_lock_target(
        session: AsyncSession,
        organization_id: UUID,
        part_id: UUID,
        *,
        lock: bool = False,
    ) -> PartLockTarget | None:
        statement = select(Part).where(
            Part.org_id == organization_id,
            Part.id == part_id,
        )
        if lock:
            statement = statement.with_for_update()
        part = (await session.execute(statement)).scalar_one_or_none()
        if part is None:
            return None
        return PartLockTarget(part_id=part.id, project_id=part.project_id)

    @staticmethod
    async def _part(
        session: AsyncSession,
        *,
        organization_id: UUID,
        part_id: UUID,
        project_id: UUID,
        lock: bool,
    ) -> Part | None:
        statement = select(Part).where(
            Part.org_id == organization_id,
            Part.id == part_id,
            Part.project_id == project_id,
        )
        if lock:
            statement = statement.with_for_update()
        return (await session.execute(statement)).scalar_one_or_none()

    @staticmethod
    async def _command_replay(
        session: AsyncSession,
        *,
        actor_user_id: UUID,
        command_kind: str,
        idempotency_key: str,
        request_hash: str,
    ) -> dict[str, Any] | None:
        try:
            return await command_replay(
                session,
                actor_user_id=actor_user_id,
                command_kind=command_kind,
                idempotency_key=idempotency_key,
                request_hash=request_hash,
            )
        except IdempotencyConflict as error:
            raise PartLockRepositoryError("idempotency_conflict") from error

    @staticmethod
    async def project_tree_projection(
        session: AsyncSession,
        organization_id: UUID,
        project_id: UUID,
        *,
        root_part_id: UUID | None = None,
    ) -> list[dict[str, object]]:
        """The containment tree: a handful of plain reads, assembled in Python.

        One request still renders the panel — every Part with its kind, parent,
        current revision and in-flight state, depth-first with a `depth` stamped
        on each row so the client indents rather than recurses. What changed is
        where the shape comes from. This was a 67-line recursive CTE; the walk,
        the sibling ordering and the depth now live in
        `app.services.part_tree.build_tree`, which is pure and unit-tested
        against dict fixtures instead of a database.

        Three to six round trips to Postgres inside one transaction, not one
        clever statement: the revision and pinned-child reads are skipped when
        nothing has been released yet, and the member read short-circuits when a
        project has no leaf Parts. The client cost is what matters, and it is
        unchanged at one HTTP call. A project holds tens to hundreds of Parts, so the reads are
        small and the assembly is trivial.

        `root_part_id` anchors the walk at a Part instead of the project root.
        The named Part comes back at depth 0; one outside this project matches
        nothing rather than erroring, because the org and project filters still
        apply.
        """
        parts = list(
            (
                await session.execute(
                    select(Part).where(
                        Part.org_id == organization_id,
                        Part.project_id == project_id,
                        # Live composition only. Historical pins resolve the
                        # child through revision_children instead, which is why
                        # the delete is soft.
                        Part.deleted_at.is_(None),
                        # Deliberately NOT filtered on `component_ref is null`,
                        # which `project_parts_projection` does apply. Nothing
                        # writes `component_ref` today, so the two agree. When
                        # change 05's STEP ingestion starts writing it, they
                        # stop: a component leaf would appear in this tree and
                        # not in `/parts`, and the workspace resolves a selected
                        # Part from `/parts` — so clicking it would land on
                        # "This Part is no longer available in the project."
                        # Decide there whether components belong in the tree;
                        # do not let the divergence decide by accident.
                    )
                )
            ).scalars()
        )
        if not parts:
            return []

        normalized_read = await _latched_read_state(
            session,
            organization_id=organization_id,
            project_id=project_id,
        )
        normalized_parent_by_child = (
            compatibility_parent_by_child(normalized_read.state)
            if normalized_read is not None
            else None
        )

        # The explicit root association anchors the full-tree walk (change 3):
        # once definitions can be unplaced, several rows may carry a null
        # compatibility parent, and only one of them is the root. A project
        # predating the Product Structure backfill has no association row and
        # keeps the single-null legacy behavior.
        if root_part_id is None and normalized_read is not None:
            root_part_id = normalized_read.state.root_part_id
        elif root_part_id is None:
            root_part_id = (
                await session.execute(
                    select(ProjectProductRoot.root_part_id).where(
                        ProjectProductRoot.org_id == organization_id,
                        ProjectProductRoot.project_id == project_id,
                    )
                )
            ).scalar_one_or_none()

        release_ids = [
            part.current_release_id
            for part in parts
            if part.current_release_id is not None
        ]
        releases: dict[UUID, tuple[int | None, datetime | None]] = {}
        if release_ids:
            releases = {
                row.id: (row.revision_number, row.released_at)
                for row in (
                    await session.execute(
                        select(Node.id, Node.revision_number, Node.released_at).where(
                            Node.org_id == organization_id,
                            Node.id.in_(release_ids),
                        )
                    )
                ).all()
            }

        in_flight = set(
            (
                await session.execute(
                    select(Node.part_id)
                    .where(
                        Node.org_id == organization_id,
                        Node.part_id.in_([part.id for part in parts]),
                        Node.kind == "change",
                        Node.change_state.not_in(TERMINAL_CHANGE_STATES),
                    )
                    .distinct()
                )
            ).scalars()
        )

        # The row's file count, from the one definition of a Part's files:
        # `_members_by_part` is what the Members panel and `/parts` already
        # render, joined to live files. Deliberately NOT `current_part_member_
        # file_ids`, which `get_project_tree` pairs with this read to apply the
        # visibility rule — that one counts soft-deleted members on purpose, so
        # a Part whose file was deleted would read "3 files" on the tree row
        # beside a Members panel showing 2.
        members_by_part = await VersionRepository._members_by_part(
            session,
            organization_id=organization_id,
            part_ids=[part.id for part in parts],
        )

        rows = [
            {
                "id": part.id,
                "member_file_count": len(members_by_part.get(part.id, ())),
                "parent_part_id": (
                    normalized_parent_by_child.get(part.id)
                    if normalized_parent_by_child is not None
                    else part.parent_part_id
                ),
                "kind": part.kind,
                "name": part.name,
                "description": part.description,
                "identity_version": str(part.identity_row_version),
                "part_number": part.part_number,
                "current_release_id": part.current_release_id,
                "revision_number": releases.get(part.current_release_id, (None, None))[
                    0
                ]
                if part.current_release_id is not None
                else None,
                "released_at": releases.get(part.current_release_id, (None, None))[1]
                if part.current_release_id is not None
                else None,
                "has_open_change": part.id in in_flight,
            }
            for part in parts
        ]
        return [
            to_jsonable_python(row)
            for row in build_tree(rows, root_part_id=root_part_id)
        ]

    @staticmethod
    async def project_parts_projection(
        session: AsyncSession,
        organization_id: UUID,
        project_id: UUID,
    ) -> list[dict[str, object]]:
        parts = list(
            (
                await session.execute(
                    select(Part)
                    .where(
                        Part.org_id == organization_id,
                        Part.project_id == project_id,
                        Part.kind == "part",
                        Part.component_ref.is_(None),
                        Part.deleted_at.is_(None),
                    )
                    .order_by(Part.created_at, Part.id)
                )
            ).scalars()
        )
        normalized_read = await _latched_read_state(
            session,
            organization_id=organization_id,
            project_id=project_id,
        )
        normalized_parent_by_child = (
            compatibility_parent_by_child(normalized_read.state)
            if normalized_read is not None
            else None
        )
        members_by_part = await VersionRepository._members_by_part(
            session,
            organization_id=organization_id,
            part_ids=[part.id for part in parts],
        )
        payloads = [
            VersionRepository.part_summary_payload(
                part,
                members_by_part.get(part.id, []),
            )
            for part in parts
        ]
        if normalized_parent_by_child is not None:
            for part, payload in zip(parts, payloads, strict=True):
                payload["parent_part_id"] = normalized_parent_by_child.get(part.id)
        return to_jsonable_python(payloads)

    @staticmethod
    async def current_part_member_file_ids(
        session: AsyncSession,
        organization_id: UUID,
        part_ids: list[UUID],
    ) -> dict[UUID, set[UUID]]:
        """Every member file of each Part, deleted ones included.

        Callers pair this with `list_visible_files(include_deleted=True)`: the
        question is whether any member is a file the principal may not read,
        and deletion must not change the answer in either direction. Dropping
        deleted members here instead would make a Part that was hidden
        *because* of a member become visible the moment that member is
        deleted.
        """
        if not part_ids:
            return {}
        rows = (
            await session.execute(
                select(PartMember.part_id, PartMember.file_id).where(
                    PartMember.org_id == organization_id,
                    PartMember.part_id.in_(part_ids),
                )
            )
        ).all()
        member_ids: dict[UUID, set[UUID]] = {}
        for member_part_id, file_id in rows:
            member_ids.setdefault(member_part_id, set()).add(file_id)
        return member_ids

    @staticmethod
    async def part_revision_lanes(
        session: AsyncSession,
        organization_id: UUID,
        part_ids: list[UUID],
    ) -> dict[UUID, list[dict[str, object]]]:
        """Every Part's version graph, in three queries rather than three per Part.

        The Versions screen draws one lane per visible Part, and each lane was a
        `GET /parts/{id}`. That is an N+1 whose N is the size of the product, and
        each of those calls re-reads the whole project's file list, the Part's
        lock and the project policy before it gets to the nodes.

        Deliberately not `part_projection`'s node payload. A lane draws dots and
        edges: it needs the graph's shape, each node's state and its check-in
        ids, and nothing else. The full payload carries every check-in's file
        list — ten fields per file per check-in per node — plus
        pinned children, members and the lock, none of which a lane reads. That
        is the difference between roughly 19 KB and 2.8 KB per Part, and at two
        hundred Parts it decides whether this read is viable at all.

        `created_at` is in the slim set because the lane sorts by it, and
        `checkins` keeps its object shape — `[{id}]` rather than a bare id list —
        because `derivePartTreeEdges` types that field optional. Renaming it to
        `checkin_ids` would leave `checkins` undefined, and every check-in →
        release promotion edge would silently vanish from every lane with no
        type error to show for it.

        Returns a key for every Part it could **find**, holding `[]` when that
        Part has no nodes yet. An id it was asked about and could not find — one
        this read's `component_ref` filter dropped, which `project_tree_projection`
        does not apply — gets no key at all.

        That distinction is the whole reason the two cases are separate, and it
        is easy to erase from here: default the lookup and a Part with a full
        history draws "No versions yet" instead of "History unavailable". The
        caller (`_revision_lanes`) preserves it by omitting rather than
        defaulting.
        """
        if not part_ids:
            return {}
        # `component_ref is null` mirrors `part_projection`'s own filter, so the
        # two reads cannot disagree about which Parts exist. The tree projection
        # does not apply it today and the sets happen to match; they stop
        # matching the moment anything writes `component_ref`, and the failure
        # would be a lane silently missing from a row the tree still draws.
        current_release_by_part: dict[UUID, UUID | None] = {
            part_id: current_release_id
            for part_id, current_release_id in (
                await session.execute(
                    select(Part.id, Part.current_release_id).where(
                        Part.org_id == organization_id,
                        Part.id.in_(part_ids),
                        Part.component_ref.is_(None),
                        Part.deleted_at.is_(None),
                    )
                )
            ).all()
        }
        if not current_release_by_part:
            return {}
        nodes = list(
            (
                await session.execute(
                    select(Node)
                    .where(
                        Node.org_id == organization_id,
                        Node.part_id.in_(list(current_release_by_part)),
                    )
                    .order_by(Node.part_id, Node.created_at, Node.id)
                )
            ).scalars()
        )
        if not nodes:
            return {part_id: [] for part_id in current_release_by_part}
        checkin_rows = (
            await session.execute(
                select(Checkin.node_id, Checkin.id)
                .where(
                    Checkin.org_id == organization_id,
                    Checkin.node_id.in_([node.id for node in nodes]),
                )
                .order_by(Checkin.node_id, Checkin.seq, Checkin.id)
            )
        ).all()
        checkins_by_node: dict[UUID, list[dict[str, object]]] = {}
        for node_id, checkin_id in checkin_rows:
            checkins_by_node.setdefault(node_id, []).append({"id": checkin_id})
        promoted_checkin_ids = {
            node.promoted_checkin_id
            for node in nodes
            if node.kind == "release" and node.promoted_checkin_id is not None
        }

        structure_states = await snapshot_states(session, organization_id=organization_id, release_ids=[node.id for node in nodes])
        lanes: dict[UUID, list[dict[str, object]]] = {
            part_id: [] for part_id in current_release_by_part
        }
        for node in nodes:
            if (
                node.kind == "change"
                and node.path == "fast"
                and node.change_state == "released"
                and any(
                    checkin["id"] in promoted_checkin_ids
                    for checkin in checkins_by_node.get(node.id, [])
                )
            ):
                continue
            # `state` is per Part, not global: a release is "current" only for
            # the Part that points at it. Carrying `current_release_id` per part
            # rather than per query is the whole reason this can be batched.
            current_release_id = current_release_by_part[node.part_id]
            lanes[node.part_id].append(
                {
                    "id": node.id,
                    "structure_snapshot_state": structure_states[node.id],
                    "kind": node.kind,
                    "parent_id": node.parent_id,
                    "label": node.label,
                    "state": (
                        ("current" if node.id == current_release_id else "superseded")
                        if node.kind == "release"
                        else node.change_state
                    ),
                    "revision_number": node.revision_number,
                    "incorporates_node_id": node.incorporates_node_id,
                    "promoted_checkin_id": node.promoted_checkin_id,
                    "archived_at": node.archived_at,
                    "created_at": node.created_at,
                    "checkins": checkins_by_node.get(node.id, []),
                }
            )
        return lanes

    @staticmethod
    async def part_projection(
        session: AsyncSession,
        organization_id: UUID,
        part_id: UUID,
        *,
        actor_user_id: UUID,
    ) -> dict[str, object] | None:
        part = (
            await session.execute(
                select(Part).where(
                    Part.org_id == organization_id,
                    Part.id == part_id,
                    Part.component_ref.is_(None),
                    Part.deleted_at.is_(None),
                )
            )
        ).scalar_one_or_none()
        if part is None:
            return None
        from app.repositories.guest_node_scope import guest_scope
        node_scope = guest_scope(session)
        normalized_read = None if node_scope is not None else await _latched_read_state(
            session,
            organization_id=part.org_id,
            project_id=part.project_id,
        )
        normalized_parent_part_id = (
            compatibility_parent_by_child(normalized_read.state).get(part.id)
            if normalized_read is not None
            else part.parent_part_id
        )
        members_by_part = await VersionRepository._members_by_part(
            session,
            organization_id=part.org_id,
            part_ids=[part.id],
        )
        node_rows = (
            await session.execute(
                select(Node, Profile.full_name, Profile.email)
                .outerjoin(Profile, Profile.id == Node.created_by)
                .where(Node.org_id == part.org_id, Node.part_id == part.id)
                .order_by(Node.created_at, Node.id)
            )
        ).all()
        nodes = [row[0] for row in node_rows]
        release_ids = [node.id for node in nodes if node.kind == "release"]
        # An assembly revision's content is its pinned child list, where a leaf
        # revision's is its fileset. The child's name and kind come from `parts`
        # without a deleted filter on purpose: the pin is history, and a child
        # removed from the live composition must still resolve and display at
        # the revision it was pinned at.
        pins_by_release: dict[UUID, list[dict[str, object]]] = {}
        if release_ids and part.kind == "assembly":
            if normalized_read is not None:
                pin_rows = (
                    await session.execute(
                        select(
                            AssemblyRevisionUsage,
                            Part,
                            Node.revision_number,
                        )
                        .join(
                            Part,
                            and_(
                                Part.org_id == AssemblyRevisionUsage.org_id,
                                Part.id == AssemblyRevisionUsage.child_part_id,
                            ),
                        )
                        .join(
                            Node,
                            Node.id == AssemblyRevisionUsage.child_release_node_id,
                        )
                        .where(
                            AssemblyRevisionUsage.org_id == part.org_id,
                            AssemblyRevisionUsage.release_node_id.in_(release_ids),
                        )
                        .order_by(
                            AssemblyRevisionUsage.release_node_id,
                            AssemblyRevisionUsage.sort_order,
                            AssemblyRevisionUsage.usage_id,
                        )
                    )
                ).all()
            else:
                pin_rows = (
                    await session.execute(
                        select(RevisionChild, Part, Node.revision_number)
                        .join(
                            Part,
                            and_(
                                Part.org_id == RevisionChild.org_id,
                                Part.id == RevisionChild.child_part_id,
                            ),
                        )
                        .join(
                            Node,
                            Node.id == RevisionChild.child_release_node_id,
                        )
                        .where(
                            RevisionChild.org_id == part.org_id,
                            RevisionChild.release_node_id.in_(release_ids),
                        )
                        .order_by(Part.name, Part.id)
                    )
                ).all()
            for pin, child, child_revision in pin_rows:
                pins_by_release.setdefault(pin.release_node_id, []).append(
                    {
                        "child_part_id": pin.child_part_id,
                        "child_name": child.name,
                        "child_kind": child.kind,
                        "child_part_number": child.part_number,
                        "child_release_node_id": pin.child_release_node_id,
                        "child_revision_number": child_revision,
                        "child_deleted_at": child.deleted_at,
                        # Legacy RevisionChild has no usage scalar; pre-feature
                        # recorded placements each initialize to one.
                        "quantity": 1,
                        **(
                            {
                                "usage_id": pin.usage_id,
                                "occurrence_name": pin.occurrence_name,
                                "reference_designator": (pin.reference_designator),
                                "local_transform": pin.local_transform,
                                "sort_order": pin.sort_order,
                                "usage_row_version": pin.usage_row_version,
                                "quantity": pin.quantity,
                            }
                            if normalized_read is not None
                            else {}
                        ),
                    }
                )
        checkin_rows = (
            (
                await session.execute(
                    select(Checkin, Profile.full_name, Profile.email)
                    .outerjoin(Profile, Profile.id == Checkin.checked_in_by)
                    .where(
                        Checkin.org_id == part.org_id,
                        (Checkin.id.in_([node.promoted_checkin_id for node in nodes if node.promoted_checkin_id])
                         if node_scope is not None else Checkin.node_id.in_([node.id for node in nodes])),
                    )
                    .order_by(Checkin.node_id, Checkin.seq, Checkin.id)
                )
            ).all()
            if nodes
            else []
        )
        checkin_ids = [row[0].id for row in checkin_rows]
        checkin_file_rows = (
            (
                await session.execute(
                    select(
                        CheckinFile,
                        FileVersion,
                        ProjectFile,
                        Profile.full_name,
                        Profile.email,
                    )
                    .join(FileVersion, FileVersion.id == CheckinFile.file_version_id)
                    .join(
                        ProjectFile,
                        and_(
                            ProjectFile.org_id == FileVersion.org_id,
                            ProjectFile.id == FileVersion.file_id,
                        ),
                    )
                    # The uploader's display identity rides the same set-based
                    # read (#63): no profile join and no per-row fetch happens
                    # on the client.
                    .outerjoin(Profile, Profile.id == FileVersion.uploaded_by)
                    .where(
                        CheckinFile.org_id == part.org_id,
                        CheckinFile.checkin_id.in_(checkin_ids),
                        FileVersion.org_id == part.org_id,
                    )
                    .order_by(
                        CheckinFile.checkin_id,
                        case(
                            (CheckinFile.role == "model", 0),
                            (CheckinFile.role == "drawing", 1),
                            else_=2,
                        ),
                        func.lower(ProjectFile.name),
                        FileVersion.file_id,
                        FileVersion.id,
                    )
                )
            ).all()
            if checkin_ids
            else []
        )
        files_by_checkin: dict[UUID, list[dict[str, object]]] = {}
        for checkin_file, version, file, uploader_full_name, uploader_email in (
            checkin_file_rows
        ):
            files_by_checkin.setdefault(checkin_file.checkin_id, []).append(
                {
                    "file_id": file.id,
                    "file_version_id": checkin_file.file_version_id,
                    "role": checkin_file.role,
                    "content_hash": version.content_hash,
                    "file_name": file.name,
                    "file_type": file.file_type,
                    "version_number": version.version_number,
                    "mime_type": version.mime_type,
                    "created_at": version.created_at,
                    "file_deleted_at": file.deleted_at,
                    "size_bytes": version.file_size_bytes,
                    "uploaded_by": version.uploaded_by,
                    "uploader_name": (uploader_full_name or "").strip()
                    or uploader_email,
                }
            )

        # The separate Related group (#64): active supplemental associations of
        # the Part's Check-ins, projected in the same set-based read. A row is
        # never filtered here by classification or uploader — presentation
        # grouping is the client's business, visibility is the Part read's.
        related_rows = (
            (
                await session.execute(
                    select(
                        RelatedFileAssociation,
                        FileVersion,
                        ProjectFile,
                        Profile.full_name,
                        Profile.email,
                    )
                    .join(
                        FileVersion,
                        and_(
                            FileVersion.org_id == RelatedFileAssociation.org_id,
                            FileVersion.id == RelatedFileAssociation.file_version_id,
                        ),
                    )
                    .join(
                        ProjectFile,
                        and_(
                            ProjectFile.org_id == FileVersion.org_id,
                            ProjectFile.id == FileVersion.file_id,
                        ),
                    )
                    .outerjoin(Profile, Profile.id == FileVersion.uploaded_by)
                    .where(
                        RelatedFileAssociation.org_id == part.org_id,
                        RelatedFileAssociation.checkin_id.in_(checkin_ids),
                        RelatedFileAssociation.removed_at.is_(None),
                    )
                    .order_by(
                        RelatedFileAssociation.checkin_id,
                        RelatedFileAssociation.associated_at,
                        RelatedFileAssociation.id,
                    )
                )
            ).all()
            if checkin_ids
            else []
        )
        related_by_checkin: dict[UUID, list[dict[str, object]]] = {}
        for association, version, file, uploader_full_name, uploader_email in (
            related_rows
        ):
            related_by_checkin.setdefault(association.checkin_id, []).append(
                {
                    "association_id": association.id,
                    "file_id": file.id,
                    "file_version_id": association.file_version_id,
                    "classification": association.classification,
                    "file_name": file.name,
                    "file_type": file.file_type,
                    "version_number": version.version_number,
                    "mime_type": version.mime_type,
                    "size_bytes": version.file_size_bytes,
                    "uploaded_by": version.uploaded_by,
                    "uploader_name": (uploader_full_name or "").strip()
                    or uploader_email,
                    "associated_by": association.associated_by,
                    "associated_at": association.associated_at,
                    "associated_operation_id": association.associated_operation_id,
                    "file_deleted_at": file.deleted_at,
                }
            )

        checkins_by_node: dict[UUID, list[dict[str, object]]] = {}
        for checkin, full_name, email in checkin_rows:
            checkins_by_node.setdefault(
                checkin.id if node_scope is not None else checkin.node_id, []).append(
                {
                    "id": checkin.id,
                    "seq": checkin.seq,
                    "note": checkin.note,
                    "checked_in_by": checkin.checked_in_by,
                    "author_name": (full_name or "").strip() or email,
                    "checked_in_at": checkin.checked_in_at,
                    "proposed_part_number": checkin.proposed_part_number,
                    "tags": checkin.tags,
                    "files": files_by_checkin.get(checkin.id, []),
                    "related_files": related_by_checkin.get(checkin.id, []),
                    "review_summary": None,
                }
            )

        if part.kind != "assembly":
            structure_states = {node.id: "not_applicable" for node in nodes}
        elif node_scope is not None:
            structure_states = {node.id: "captured" for node in nodes}
        else:
            structure_states = await snapshot_states(
                session, organization_id=organization_id, release_ids=[node.id for node in nodes])
        node_payloads = []
        for row, node in zip(node_rows, nodes, strict=True):
            node_payloads.append(
                {
                    "id": node.id,
                    "structure_snapshot_state": structure_states[node.id],
                    "kind": node.kind,
                    "parent_id": node.parent_id,
                    "label": node.label,
                    "state": (
                        (
                            "current"
                            if node.id == part.current_release_id
                            else "superseded"
                        )
                        if node.kind == "release"
                        else node.change_state
                    ),
                    "path": node.path,
                    "based_on_release_id": node.based_on_release_id,
                    "revision_number": node.revision_number,
                    "release_reason": node.release_reason,
                    "pinned_children": pins_by_release.get(node.id, []),
                    "promoted_checkin_id": node.promoted_checkin_id,
                    "incorporates_node_id": node.incorporates_node_id,
                    "released_at": node.released_at,
                    "released_by": node.released_by,
                    "archived_at": node.archived_at,
                    "archive_reason": node.archive_reason,
                    "created_by": node.created_by,
                    "author_name": (row[1] or "").strip() or row[2],
                    "created_at": node.created_at,
                    "updated_at": node.updated_at,
                    "checkins": checkins_by_node.get(node.promoted_checkin_id if node_scope is not None else node.id, []),
                }
            )
        current_release = next(
            (node for node in nodes if node.id == part.current_release_id),
            None,
        )
        payload = {
            **VersionRepository.part_summary_payload(
                part,
                members_by_part.get(part.id, []),
            ),
            "parent_part_id": normalized_parent_part_id,
            "current_release": (
                {
                    "id": current_release.id,
                    "label": current_release.label,
                    "revision_number": current_release.revision_number,
                    "state": "current",
                    "released_at": current_release.released_at,
                    "released_by": current_release.released_by,
                    "promoted_checkin_id": current_release.promoted_checkin_id,
                }
                if current_release is not None
                else None
            ),
            "nodes": node_payloads,
        }
        return to_jsonable_python(payload)

    @staticmethod
    async def version_display(
        session: AsyncSession,
        organization_id: UUID,
        project_id: UUID,
        *,
        visible_file_ids: set[UUID],
    ) -> list[dict[str, object]]:
        """Version labels for the files this principal can read.

        `visible_file_ids` is required, not defaulted: an external
        collaborator can be scoped to individual files, and a label carries
        the free text the internal team typed at check-in. A default would be
        one forgetful caller away from handing over the whole project.
        """
        if not visible_file_ids:
            return []
        change_rows = (
            await session.execute(
                select(CheckinFile.file_version_id, Node)
                .join(Checkin, Checkin.id == CheckinFile.checkin_id)
                .join(Node, Node.id == Checkin.node_id)
                .join(Part, Part.id == Node.part_id)
                .join(FileVersion, FileVersion.id == CheckinFile.file_version_id)
                .join(ProjectFile, ProjectFile.id == FileVersion.file_id)
                .where(
                    Part.org_id == organization_id,
                    Part.project_id == project_id,
                    Node.kind == "change",
                    FileVersion.org_id == organization_id,
                    ProjectFile.org_id == organization_id,
                    ProjectFile.project_id == project_id,
                    ProjectFile.deleted_at.is_(None),
                    ProjectFile.id.in_(visible_file_ids),
                )
            )
        ).all()
        release_rows = (
            await session.execute(
                select(CheckinFile.file_version_id, Node)
                .join(Node, Node.promoted_checkin_id == CheckinFile.checkin_id)
                .join(Part, Part.id == Node.part_id)
                .join(FileVersion, FileVersion.id == CheckinFile.file_version_id)
                .join(ProjectFile, ProjectFile.id == FileVersion.file_id)
                .where(
                    Part.org_id == organization_id,
                    Part.project_id == project_id,
                    Node.kind == "release",
                    FileVersion.org_id == organization_id,
                    ProjectFile.org_id == organization_id,
                    ProjectFile.project_id == project_id,
                    ProjectFile.deleted_at.is_(None),
                    ProjectFile.id.in_(visible_file_ids),
                )
            )
        ).all()

        candidates: dict[UUID, list[Node]] = {}
        for file_version_id, node in [*change_rows, *release_rows]:
            candidates.setdefault(file_version_id, []).append(node)

        current_release_ids = await VersionRepository.current_release_ids(
            session,
            {node.part_id for nodes in candidates.values() for node in nodes},
        )
        entries = []
        for file_version_id, nodes in sorted(
            candidates.items(), key=lambda row: str(row[0])
        ):
            node = VersionRepository.preferred_node(nodes, current_release_ids)
            entries.append(
                {
                    "file_version_id": file_version_id,
                    "node_id": node.id,
                    "label": (
                        release_display_label(node.revision_number)
                        if node.kind == "release"
                        else node.label
                    ),
                    "node_type": VersionRepository._legacy_type(node),
                    "node_status": VersionRepository._legacy_status(
                        node, current_release_ids
                    ),
                }
            )
        return to_jsonable_python(entries)

    @staticmethod
    async def viewer_preferences(
        session: AsyncSession,
        organization_id: UUID,
        user_id: UUID,
        file_version_id: UUID,
    ) -> dict[str, object] | None:
        preference = (
            await session.execute(
                select(FileVersionViewerPreference).where(
                    FileVersionViewerPreference.org_id == organization_id,
                    FileVersionViewerPreference.user_id == user_id,
                    FileVersionViewerPreference.file_version_id == file_version_id,
                )
            )
        ).scalar_one_or_none()
        return None if preference is None else preference.viewer_prefs

    @staticmethod
    async def put_viewer_preferences(
        session: AsyncSession,
        organization_id: UUID,
        user_id: UUID,
        file_version_id: UUID,
        viewer_prefs: dict[str, object],
    ) -> dict[str, object]:
        statement = insert(FileVersionViewerPreference).values(
            org_id=organization_id,
            user_id=user_id,
            file_version_id=file_version_id,
            viewer_prefs=viewer_prefs,
        )
        merged_preferences = FileVersionViewerPreference.viewer_prefs.op("||")(
            statement.excluded.viewer_prefs
        )
        statement = statement.on_conflict_do_update(
            index_elements=[
                FileVersionViewerPreference.user_id,
                FileVersionViewerPreference.file_version_id,
            ],
            set_={"viewer_prefs": merged_preferences},
        ).returning(FileVersionViewerPreference.viewer_prefs)
        return (await session.execute(statement)).scalar_one()

    @staticmethod
    async def merge_cad_viewer_preferences(
        session: AsyncSession,
        organization_id: UUID,
        user_id: UUID,
        file_version_id: UUID,
        cad: dict[str, object],
        clear: list[str] | None = None,
    ) -> dict[str, object]:
        """The `cad` key of the caller's row for this file version, merged field by field
        (cad-lab-port-v2 card 3.10, D9: Display, Up axis and density per file), the keys in
        `clear` removed (3.10b: a null density); every other key of `viewer_prefs` stays."""
        return (await session.execute(
            _MERGE_CAD_VIEWER_PREFERENCES,
            {"org_id": str(organization_id), "user_id": str(user_id), "file_version_id": str(file_version_id),
             "cad": json.dumps(cad, separators=(",", ":")), "clear": list(clear or [])},
        )).scalar_one()

    @staticmethod
    async def part_viewer_preferences(
        session: AsyncSession,
        organization_id: UUID,
        user_id: UUID,
        part_id: UUID,
    ) -> dict[str, object] | None:
        preference = (
            await session.execute(
                select(PartViewerPreference).where(
                    PartViewerPreference.org_id == organization_id,
                    PartViewerPreference.user_id == user_id,
                    PartViewerPreference.part_id == part_id,
                )
            )
        ).scalar_one_or_none()
        return None if preference is None else preference.preferences

    @staticmethod
    async def put_part_viewer_preferences(
        session: AsyncSession,
        organization_id: UUID,
        user_id: UUID,
        part_id: UUID,
        preferences: dict[str, object],
    ) -> dict[str, object]:
        statement = insert(PartViewerPreference).values(
            org_id=organization_id,
            user_id=user_id,
            part_id=part_id,
            preferences=preferences,
        )
        merged_preferences = PartViewerPreference.preferences.op("||")(
            statement.excluded.preferences
        )
        statement = statement.on_conflict_do_update(
            index_elements=[
                PartViewerPreference.part_id,
                PartViewerPreference.user_id,
            ],
            set_={"preferences": merged_preferences},
        ).returning(PartViewerPreference.preferences)
        return (await session.execute(statement)).scalar_one()

    @staticmethod
    def part_summary_payload(
        part: Part,
        members: list[dict[str, object]],
    ) -> dict[str, object]:
        return {
            "id": part.id,
            "project_id": part.project_id,
            "name": part.name,
            "description": part.description,
            "identity_version": str(part.identity_row_version),
            "kind": part.kind,
            "parent_part_id": part.parent_part_id,
            "part_number": part.part_number,
            "current_release_id": part.current_release_id,
            "created_by": part.created_by,
            "created_at": part.created_at,
            "updated_at": part.updated_at,
            "members": members,
        }

    @staticmethod
    async def members_by_part(
        session: AsyncSession,
        *,
        organization_id: UUID,
        part_ids: list[UUID],
    ) -> dict[UUID, list[dict[str, object]]]:
        """Public face of `_members_by_part` for cross-module readers."""
        return await VersionRepository._members_by_part(
            session, organization_id=organization_id, part_ids=part_ids
        )

    @staticmethod
    async def _members_by_part(
        session: AsyncSession,
        *,
        organization_id: UUID,
        part_ids: list[UUID],
    ) -> dict[UUID, list[dict[str, object]]]:
        if not part_ids:
            return {}
        rows = (
            await session.execute(
                select(PartMember, ProjectFile)
                .join(
                    ProjectFile,
                    (ProjectFile.org_id == PartMember.org_id)
                    & (ProjectFile.id == PartMember.file_id),
                )
                .where(
                    PartMember.org_id == organization_id,
                    PartMember.part_id.in_(part_ids),
                    ProjectFile.deleted_at.is_(None),
                )
                .order_by(
                    PartMember.part_id,
                    case(
                        (PartMember.role == "model", 0),
                        (PartMember.role == "drawing", 1),
                        else_=2,
                    ),
                    func.lower(ProjectFile.name),
                    ProjectFile.id,
                )
            )
        ).all()
        members_by_part: dict[UUID, list[dict[str, object]]] = {}
        for member, file in rows:
            members_by_part.setdefault(member.part_id, []).append(
                {
                    "file_id": file.id,
                    "role": member.role,
                    "file_name": file.name,
                    "file_type": file.file_type,
                    "current_version_id": file.current_version_id,
                    "added_by": member.added_by,
                    "added_at": member.added_at,
                }
            )
        return members_by_part

    @staticmethod
    def _legacy_type(node: Node) -> str:
        return "revision" if node.kind == "release" else "branch"

    @staticmethod
    def _legacy_status(node: Node, current_release_ids: Collection[UUID]) -> str:
        if node.kind == "release":
            return "released" if node.id in current_release_ids else "obsolete"
        return _CHANGE_STATUS.get(node.change_state or "", "in_work")

    @staticmethod
    def _display_rank(
        node: Node, current_release_ids: Collection[UUID]
    ) -> tuple[int, float, str]:
        status = VersionRepository._legacy_status(node, current_release_ids)
        rank = {
            "released": 0,
            "in_review": 1,
            "in_work": 2,
            "merged": 3,
            "abandoned": 4,
            "obsolete": 5,
        }.get(status, 6)
        return rank, -node.created_at.timestamp(), str(node.id)

    @staticmethod
    def preferred_node(
        nodes: list[Node], current_release_ids: Collection[UUID]
    ) -> Node:
        return min(
            nodes,
            key=lambda node: VersionRepository._display_rank(node, current_release_ids),
        )

    @staticmethod
    async def current_release_ids(
        session: AsyncSession, part_ids: Collection[UUID]
    ) -> frozenset[UUID]:
        """Which releases are current. Derived, since `release_state` is gone."""
        if not part_ids:
            return frozenset()
        rows = (
            await session.execute(
                select(Part.current_release_id).where(
                    Part.id.in_(list(part_ids)),
                    Part.current_release_id.is_not(None),
                )
            )
        ).scalars()
        return frozenset(row for row in rows if row is not None)
