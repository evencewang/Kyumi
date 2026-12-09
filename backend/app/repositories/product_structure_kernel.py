"""Adapters that load the usage-aware kernel's inputs from one session.

The kernel is pure; these loaders give it one transactionally consistent
snapshot: the explicit root, every definition with its definition-global
in-flight state, every usage row, and the complete immutable snapshots pinned
by each definition's current release. The snapshot also carries the live
legacy tree edges (`parts.parent_part_id`) so a caller can decide
*eligibility* — whether the normalized rows and the serving-authoritative
legacy tree even describe the same structure — before planning; a
mid-backfill or dual-write-gap project must read as ineligible, not as a
kernel defect.

Nothing here writes; the loaders exist for the serving repositories that
consume kernel plans.
"""

from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.files import AssemblyRevisionUsage, AssemblyUsage, Node, Part
from app.repositories.product_structure import load_root, load_usages
from app.services.change_states import TERMINAL_CHANGE_STATES
from app.services.product_structure.types import (
    DefinitionState,
    StructureState,
    UsagePin,
    UsageRecord,
)


@dataclass(frozen=True, slots=True)
class KernelSnapshot:
    """One consistent kernel load, plus the legacy facts eligibility needs.

    `legacy_parent_by_child` maps every live (non-deleted) definition to its
    live legacy tree parent, the serving-authoritative edge set eligibility
    checks agreement against.
    """

    state: StructureState | None
    legacy_parent_by_child: dict[UUID, UUID | None]
    definition_count: int


def usage_record_from_row(row: AssemblyUsage) -> UsageRecord:
    return UsageRecord(
        usage_id=row.id,
        project_id=row.project_id,
        parent_assembly_part_id=row.parent_assembly_part_id,
        child_part_id=row.child_part_id,
        occurrence_name=row.occurrence_name,
        reference_designator=row.reference_designator,
        local_transform=tuple(row.local_transform),
        sort_order=row.sort_order,
        row_version=row.row_version,
        quantity=row.quantity,
        retired=row.retired_at is not None,
        pinned_release_node_id=row.pinned_release_node_id,
    )


async def load_structure_state(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
) -> KernelSnapshot | None:
    """One consistent kernel snapshot, or None when the project has no root
    association yet (not backfilled).
    """
    root = await load_root(
        session, organization_id=organization_id, project_id=project_id
    )
    if root is None:
        return None

    parts = list(
        (
            await session.execute(
                select(Part).where(
                    Part.org_id == organization_id,
                    Part.project_id == project_id,
                    Part.deleted_at.is_(None),
                )
            )
        ).scalars()
    )
    changing_statement = (
        select(Node.part_id)
        .where(
            Node.org_id == organization_id,
            Node.part_id.in_([part.id for part in parts] or [project_id]),
            Node.kind == "change",
            Node.change_state.not_in(TERMINAL_CHANGE_STATES),
        )
        .distinct()
    )
    changing = set((await session.execute(changing_statement)).scalars())
    definitions = tuple(
        DefinitionState(
            part_id=part.id,
            kind=part.kind,
            name=part.name,
            current_release_id=part.current_release_id,
            has_open_change=part.id in changing,
            archived=part.archived_at is not None,
        )
        for part in parts
    )

    usages = tuple(
        usage_record_from_row(row)
        for row in await load_usages(
            session,
            organization_id=organization_id,
            project_id=project_id,
            include_retired=True,
        )
    )

    release_ids = [
        part.current_release_id for part in parts if part.current_release_id is not None
    ]
    pins_by_release: dict[UUID, list[UsagePin]] = {}
    if release_ids:
        for row in (
            await session.execute(
                select(AssemblyRevisionUsage)
                .where(
                    AssemblyRevisionUsage.org_id == organization_id,
                    AssemblyRevisionUsage.release_node_id.in_(release_ids),
                )
                .order_by(
                    AssemblyRevisionUsage.release_node_id,
                    AssemblyRevisionUsage.usage_id,
                )
            )
        ).scalars():
            pins_by_release.setdefault(row.release_node_id, []).append(
                UsagePin(
                    release_node_id=row.release_node_id,
                    usage_id=row.usage_id,
                    parent_assembly_part_id=row.parent_assembly_part_id,
                    child_part_id=row.child_part_id,
                    child_release_node_id=row.child_release_node_id,
                    occurrence_name=row.occurrence_name,
                    reference_designator=row.reference_designator,
                    local_transform=tuple(row.local_transform),
                    sort_order=row.sort_order,
                    usage_row_version=row.usage_row_version,
                    quantity=row.quantity,
                )
            )

    return KernelSnapshot(
        state=StructureState(
            root_part_id=root.root_part_id,
            definitions=definitions,
            usages=usages,
            pins_by_release={
                release: tuple(rows) for release, rows in pins_by_release.items()
            },
        ),
        legacy_parent_by_child={part.id: part.parent_part_id for part in parts},
        definition_count=len(parts),
    )


def snapshot_ineligibility(
    snapshot: KernelSnapshot, *, normalized_only: bool = False
) -> str | None:
    """The bounded reason kernel planning must not run for this project.

    Kernel serving requires the normalized usages and the
    serving-authoritative legacy tree to agree on shape. A project mid-backfill or with a dual-write gap (a live definition
    whose usage is missing, extra, or pointing at a different parent) routes
    to the legacy planner and reports ineligibility, never a mismatch that
    reads as a kernel defect.
    """
    # A latched project has crossed the point where the legacy one-parent
    # shape can represent its live graph.  Its retained legacy values are
    # diagnostic only, so consulting them here would route authoritative
    # reads and writes back to a lossy planner.  Graph validity is checked by
    # each caller immediately after this eligibility gate.
    if normalized_only:
        return None

    state = snapshot.state
    assert state is not None  # callers gate on the size skip first
    live_counts: dict[UUID, int] = {}
    live_parents: dict[UUID, set[UUID]] = {}
    for usage in state.usages:
        if usage.retired:
            continue
        live_counts[usage.child_part_id] = live_counts.get(usage.child_part_id, 0) + 1
        live_parents.setdefault(usage.child_part_id, set()).add(
            usage.parent_assembly_part_id
        )
    if any(count > 1 for count in live_counts.values()):
        return "ineligible_multiplicity"
    if set(live_parents) - set(snapshot.legacy_parent_by_child):
        return "ineligible_shape"
    for part_id, legacy_parent in snapshot.legacy_parent_by_child.items():
        expected = {legacy_parent} if legacy_parent is not None else set()
        if live_parents.get(part_id, set()) != expected:
            return "ineligible_shape"
    return None
