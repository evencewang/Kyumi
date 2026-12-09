"""Immutable reachable graphs. Writers must hold the project structure lock first."""

from __future__ import annotations

import logging
from collections import defaultdict, deque
from uuid import UUID

from sqlalchemy import and_, case, insert, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.api.contracts import VersionedApiError
from app.models.drafts import Draft
from app.models.files import AssemblyUsage, Node, Part
from app.models.structure_captures import (
    AssemblyStructureCapture,
    AssemblyStructureCaptureUsage,
)


logger = logging.getLogger(__name__)


def incomplete() -> VersionedApiError:
    logger.error(
        "Assembly structure capture has inconsistent graph or scoped endpoints"
    )
    return VersionedApiError(
        500,
        "STRUCTURE_SNAPSHOT_INCOMPLETE",
        "Historical structure could not be loaded.",
    )


def reachable_edges(root_id: UUID, usages: list) -> tuple[list, set[UUID]]:
    """Linear graph traversal and cycle check, without expanding reused paths."""
    outgoing = defaultdict(list)
    for usage in usages:
        outgoing[usage.parent_assembly_part_id].append(usage)
    found = {root_id}
    pending = deque([root_id])
    edges = []
    while pending:
        parent = pending.popleft()
        for edge in outgoing[parent]:
            edges.append(edge)
            if edge.child_part_id not in found:
                found.add(edge.child_part_id)
                pending.append(edge.child_part_id)
    degree = dict.fromkeys(found, 0)
    for edge in edges:
        degree[edge.child_part_id] += 1
    ready = deque(key for key, value in degree.items() if value == 0)
    visited = 0
    while ready:
        parent = ready.popleft()
        visited += 1
        for edge in outgoing[parent]:
            degree[edge.child_part_id] -= 1
            if degree[edge.child_part_id] == 0:
                ready.append(edge.child_part_id)
    if visited != len(found):
        raise incomplete()
    return edges, found


async def snapshot_states(
    session: AsyncSession, *, organization_id: UUID, release_ids: list[UUID]
) -> dict[UUID, str]:
    if not release_ids:
        return {}
    # One READ COMMITTED statement must observe all classification facts from
    # the same snapshot. A first draft and its capture commit atomically; mixing
    # old capture absence with new draft existence would invent legacy history.
    captured = (
        select(1)
        .where(
            AssemblyStructureCapture.org_id == organization_id,
            AssemblyStructureCapture.project_id == Part.project_id,
            AssemblyStructureCapture.root_part_id == Node.part_id,
            AssemblyStructureCapture.release_node_id == Node.id,
        )
        .correlate(Node, Part)
        .exists()
    )
    # Tombstones count: an abandoned draft never reopens the initial boundary.
    drafted = (
        select(1)
        .where(
            Draft.org_id == organization_id,
            Draft.part_id == Node.part_id,
            Draft.from_release_node_id == Node.id,
        )
        .correlate(Node)
        .exists()
    )
    later_release = aliased(Node)
    moved_on = (
        select(1)
        .where(
            later_release.org_id == organization_id,
            later_release.part_id == Node.part_id,
            later_release.kind == "release",
            later_release.parent_id.is_not(None),
        )
        .correlate(Node)
        .exists()
    )
    state = case(
        (or_(Part.kind != "assembly", Node.kind != "release"), "not_applicable"),
        (captured, "captured"),
        (
            and_(
                Part.deleted_at.is_(None), Node.parent_id.is_(None), ~drafted, ~moved_on
            ),
            "initial_open",
        ),
        else_="unavailable",
    ).label("snapshot_state")
    rows = (
        await session.execute(
            select(Node.id, state)
            .join(Part, (Part.id == Node.part_id) & (Part.org_id == Node.org_id))
            .where(Node.org_id == organization_id, Node.id.in_(release_ids))
        )
    ).all()
    return {row.id: row.snapshot_state for row in rows}


async def capture_initial_structure(
    session: AsyncSession, *, organization_id: UUID, part: Part
) -> None:
    if part.kind != "assembly" or part.current_release_id is None:
        return
    states = await snapshot_states(
        session, organization_id=organization_id, release_ids=[part.current_release_id]
    )
    if states.get(part.current_release_id) == "initial_open":
        await capture_structure(
            session,
            organization_id=organization_id,
            part=part,
            release_node_id=part.current_release_id,
            reason="initial_freeze",
        )


async def capture_structure(
    session: AsyncSession,
    *,
    organization_id: UUID,
    part: Part,
    release_node_id: UUID,
    reason: str,
) -> None:
    if part.kind != "assembly":
        return
    existing = (
        await session.execute(
            select(AssemblyStructureCapture.release_node_id).where(
                AssemblyStructureCapture.org_id == organization_id,
                AssemblyStructureCapture.release_node_id == release_node_id,
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        return
    usages = list(
        (
            await session.execute(
                select(AssemblyUsage)
                .where(
                    AssemblyUsage.org_id == organization_id,
                    AssemblyUsage.project_id == part.project_id,
                    AssemblyUsage.retired_at.is_(None),
                )
                .order_by(AssemblyUsage.id)
            )
        ).scalars()
    )
    edges, ids = reachable_edges(part.id, usages)
    definitions = {
        row.id: row
        for row in (
            await session.execute(
                select(Part).where(
                    Part.org_id == organization_id,
                    Part.project_id == part.project_id,
                    Part.id.in_(ids),
                    Part.deleted_at.is_(None),
                )
            )
        ).scalars()
    }
    if set(definitions) != ids or any(
        definitions[e.parent_assembly_part_id].kind != "assembly" for e in edges
    ):
        raise incomplete()
    session.add(
        AssemblyStructureCapture(
            org_id=organization_id,
            project_id=part.project_id,
            release_node_id=release_node_id,
            root_part_id=part.id,
            capture_reason=reason,
        )
    )
    await session.flush()
    if edges:
        await session.execute(
            insert(AssemblyStructureCaptureUsage),
            [
                {
                    "org_id": organization_id,
                    "project_id": part.project_id,
                    "release_node_id": release_node_id,
                    "usage_id": e.id,
                    "parent_assembly_part_id": e.parent_assembly_part_id,
                    "child_part_id": e.child_part_id,
                    "quantity": e.quantity,
                    "usage_row_version": e.row_version,
                    "occurrence_name": e.occurrence_name,
                    "reference_designator": e.reference_designator,
                    "local_transform": e.local_transform,
                    "sort_order": e.sort_order,
                }
                for e in edges
            ],
        )


async def load_capture(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    part_id: UUID,
    release_id: UUID,
):
    header = (
        await session.execute(
            select(AssemblyStructureCapture).where(
                AssemblyStructureCapture.org_id == organization_id,
                AssemblyStructureCapture.project_id == project_id,
                AssemblyStructureCapture.root_part_id == part_id,
                AssemblyStructureCapture.release_node_id == release_id,
            )
        )
    ).scalar_one_or_none()
    if header is None:
        raise incomplete()
    edges = list(
        (
            await session.execute(
                select(AssemblyStructureCaptureUsage)
                .where(
                    AssemblyStructureCaptureUsage.org_id == organization_id,
                    AssemblyStructureCaptureUsage.project_id == project_id,
                    AssemblyStructureCaptureUsage.release_node_id == release_id,
                )
                .order_by(
                    AssemblyStructureCaptureUsage.sort_order,
                    AssemblyStructureCaptureUsage.usage_id,
                )
            )
        ).scalars()
    )
    reached, ids = reachable_edges(part_id, edges)
    if len(reached) != len(edges):
        raise incomplete()
    definitions = list(
        (
            await session.execute(
                select(Part)
                .where(
                    Part.org_id == organization_id,
                    Part.project_id == project_id,
                    Part.id.in_(ids),
                )
                .order_by(Part.id)
            )
        ).scalars()
    )
    if {part.id for part in definitions} != ids:
        raise incomplete()
    return header, edges, definitions
