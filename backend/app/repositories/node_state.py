"""What the structure read says of each node and each place beyond the graph
(12-structure B5; contract section 4.1, orchestrator row "12-structure G4")."""

from __future__ import annotations

from collections.abc import Collection, Mapping
from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.collaboration import Thread
from app.models.drafts import Draft
from app.models.files import CheckinFile, FileVersion, Node, ProjectFile


# An issue still in play: raised and not closed, and not archived.
_OPEN_THREAD_STATUSES = ("open", "in_progress")


@dataclass(frozen=True, slots=True)
class NodeRevisionState:
    files_editable: bool
    open_blocker_count: int
    open_issue_count: int


@dataclass(frozen=True, slots=True)
class OpenIssueCounts:
    """One revision's open issues, and how many of them are Blockers."""

    issues: int = 0
    blockers: int = 0


NO_OPEN_ISSUES = OpenIssueCounts()


async def revision_numbers(
    session: AsyncSession, *, organization_id: UUID, node_ids: Collection[UUID]
) -> dict[UUID, int | None]:
    """The revision number of each named node."""
    if not node_ids:
        return {}
    return {
        row.id: row.revision_number
        for row in (
            await session.execute(
                select(Node.id, Node.revision_number).where(
                    Node.org_id == organization_id, Node.id.in_(list(node_ids))
                )
            )
        ).all()
    }


async def open_issue_counts(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    release_ids: Collection[UUID],
) -> dict[UUID, OpenIssueCounts]:
    """How many open issues each named revision holds, and how many of them
    are Blockers (kind `blocker`, R118): threads open or in progress and not
    archived. Review feedback is not an issue on the stage and is left out of
    the issue count."""
    if not release_ids:
        return {}
    return {
        row.release_node_id: OpenIssueCounts(issues=int(row.issues), blockers=int(row.blockers))
        for row in (
            await session.execute(
                select(
                    Thread.release_node_id,
                    func.count(Thread.id)
                    .filter(Thread.review_session_id.is_(None))
                    .label("issues"),
                    func.count(Thread.id)
                    .filter(Thread.thread_type == "blocker")
                    .label("blockers"),
                )
                .where(
                    Thread.org_id == organization_id,
                    Thread.project_id == project_id,
                    Thread.release_node_id.in_(list(release_ids)),
                    Thread.status.in_(_OPEN_THREAD_STATUSES),
                    Thread.archived_at.is_(None),
                )
                .group_by(Thread.release_node_id)
            )
        ).all()
    }


async def node_revision_states(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    current: Mapping[UUID, tuple[UUID | None, int | None]],
) -> dict[UUID, NodeRevisionState]:
    """For each node, by part id with its current release and that release's
    number: whether the first revision's files may still change (only on the
    node's own first revision, while no live draft is from it and the node has
    not moved on; R196, R223, R239) and how
    many open issues and open Blockers its current revision holds (R118), the revision the
    master and an unplaced node show. A place counts the revision it shows."""
    release_ids = [release for release, _ in current.values() if release is not None]
    if not release_ids:
        return {
            part_id: NodeRevisionState(
                files_editable=False, open_blocker_count=0, open_issue_count=0
            )
            for part_id in current
        }
    drafted = set(
        (
            await session.execute(
                select(Draft.from_release_node_id)
                .where(
                    Draft.org_id == organization_id,
                    Draft.from_release_node_id.in_(release_ids),
                    Draft.deleted_at.is_(None),
                )
                .distinct()
            )
        ).scalars()
    )
    moved_on = set(
        (
            await session.execute(
                select(Node.part_id)
                .where(
                    Node.org_id == organization_id,
                    Node.part_id.in_(list(current)),
                    Node.kind == "release",
                    # A release chained from another: the node has moved past
                    # its first revision, whatever number it was born at
                    # (R334).
                    Node.parent_id.is_not(None),
                )
                .distinct()
            )
        ).scalars()
    )
    counts = await open_issue_counts(
        session, organization_id=organization_id, project_id=project_id, release_ids=release_ids
    )
    return {
        part_id: NodeRevisionState(
            files_editable=(
                release is not None
                # A node that has not moved on shows its first revision, so
                # the current release is the one born with the node.
                and release not in drafted
                and part_id not in moved_on
            ),
            open_blocker_count=counts.get(release, NO_OPEN_ISSUES).blockers,
            open_issue_count=counts.get(release, NO_OPEN_ISSUES).issues,
        )
        for part_id, (release, _number) in current.items()
    }


@dataclass(frozen=True, slots=True)
class RevisionFiles:
    """Which files a revision holds for the stage's Open 3D and Open 2D (01g):
    its 3D model, with where its conversion stands, and whether a 2D drawing
    exists."""

    # "ready", "converting" or "failed"; None without a model.
    model: str | None = None
    drawing: bool = False


NO_FILES = RevisionFiles()


def model_state(status: str | None) -> str:
    """The model's conversion as the card reads it: the processing read's
    status (an artifact reads `ready`) folded to ready, failed or converting.
    A model with no job yet is still on its way."""
    if status == "ready":
        return "ready"
    if status == "failed":
        return "failed"
    return "converting"


async def revision_files(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    release_ids: Collection[UUID],
) -> dict[UUID, RevisionFiles]:
    """For each named revision, its promoted check-in's model and drawing
    (deleted files left out) and the model's conversion state, read with the
    file-version-statuses endpoint's own semantics."""
    if not release_ids:
        return {}
    rows = (
        await session.execute(
            select(Node.id, CheckinFile.role, CheckinFile.file_version_id)
            .join(
                CheckinFile,
                (CheckinFile.org_id == Node.org_id)
                & (CheckinFile.checkin_id == Node.promoted_checkin_id),
            )
            .join(
                FileVersion,
                (FileVersion.org_id == CheckinFile.org_id)
                & (FileVersion.id == CheckinFile.file_version_id),
            )
            .join(
                ProjectFile,
                (ProjectFile.org_id == FileVersion.org_id)
                & (ProjectFile.id == FileVersion.file_id),
            )
            .where(
                Node.org_id == organization_id,
                Node.id.in_(list(release_ids)),
                CheckinFile.role.in_(("model", "drawing")),
                ProjectFile.deleted_at.is_(None),
            )
        )
    ).all()
    models = {row.id: row.file_version_id for row in rows if row.role == "model"}
    drawings = {row.id for row in rows if row.role == "drawing"}
    statuses: dict[UUID, str | None] = {}
    if models:
        # Imported here: the processing service reads the repositories, not
        # the other way round.
        from app.services.processing_runtime import file_version_statuses

        statuses = {
            UUID(str(row["file_version_id"])): (
                None if row["status"] is None else str(row["status"])
            )
            for row in await file_version_statuses(
                session, project_id=project_id, file_version_ids=list(models.values())
            )
        }
    return {
        release: RevisionFiles(
            model=(
                model_state(statuses.get(models[release])) if release in models else None
            ),
            drawing=release in drawings,
        )
        for release in release_ids
    }
