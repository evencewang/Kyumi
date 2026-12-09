"""Shared-definition impact planning.

Occurrence reach is explanatory context; lifecycle identity stays on the
definition. For a selected definition — optionally anchored at one validated
occurrence path — the planner reports unique affected definitions, direct
incoming usages grouped by parent Assembly definition, exact expanded
occurrence counts, and how much of that reach sits inside versus outside the
anchor branch. A stale or fabricated anchor is rejected outright so no
classification can be built from invented context.

Bottom-up ancestor planning follows every active incoming usage,
deduplicates ancestor definitions, and orders them by shortest reachable path
with a stable name/ID tie-breaker.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from uuid import UUID

from app.services.product_structure.graph import (
    StructureGraph,
    occurrence_counts,
    validate_anchor_path,
)
from app.services.product_structure.types import OccurrencePath


class InvalidAnchorError(ValueError):
    """The supplied anchor is not a current root-to-target path."""


@dataclass(frozen=True, slots=True)
class DirectUseGroup:
    parent_part_id: UUID
    usage_ids: tuple[UUID, ...]


@dataclass(frozen=True, slots=True)
class DefinitionImpact:
    """The reach of changing one definition."""

    part_id: UUID
    direct_uses: tuple[DirectUseGroup, ...]
    direct_use_count: int
    expanded_occurrence_count: int
    inside_anchor_count: int
    outside_anchor_count: int
    # The direct parent usages responsible for each side of the split: the
    # anchor's final edge is the inside placement, every other incoming live
    # usage is outside. Empty without an anchor.
    inside_anchor_usage_ids: tuple[UUID, ...] = ()
    outside_anchor_usage_ids: tuple[UUID, ...] = ()


def definition_impact(
    graph: StructureGraph,
    *,
    part_id: UUID,
    anchor: OccurrencePath | None = None,
) -> DefinitionImpact:
    """Direct uses, exact expanded reach, and inside/outside-anchor split.

    With an anchor, "inside" is the one occurrence the anchor names (a path
    identifies exactly one row); everything else the definition expands into
    is outside it. Without an anchor there is no inside/outside split and the
    whole reach reports as outside zero, inside zero.
    """
    if part_id not in graph.definitions:
        raise InvalidAnchorError("unknown definition")
    counts = occurrence_counts(graph)
    expanded = counts.get(part_id, 0)

    groups: dict[UUID, list[UUID]] = {}
    for usage in graph.incoming.get(part_id, ()):
        groups.setdefault(usage.parent_assembly_part_id, []).append(
            usage.usage_id
        )
    direct_uses = tuple(
        DirectUseGroup(parent_part_id=parent, usage_ids=tuple(usage_ids))
        for parent, usage_ids in sorted(groups.items(), key=lambda kv: str(kv[0]))
    )
    direct_use_count = sum(len(group.usage_ids) for group in direct_uses)

    inside = 0
    outside = 0
    inside_usage_ids: tuple[UUID, ...] = ()
    outside_usage_ids: tuple[UUID, ...] = ()
    if anchor is not None:
        if not validate_anchor_path(graph, anchor=anchor, target_part_id=part_id):
            raise InvalidAnchorError("anchor is not a current root-to-target path")
        inside = 1 if expanded else 0
        outside = max(expanded - inside, 0)
        # A path identifies exactly one occurrence, so its final edge is the
        # direct parent usage inside the anchor. A usage contributes one
        # occurrence per occurrence of its parent; the anchor consumes
        # exactly one of the final edge's contributions, so that same edge
        # is *also* responsible for outside occurrences whenever its parent
        # expands more than once. (A root anchor is the empty path with no
        # incoming usages at all.)
        anchor_usage_id = anchor[-1] if anchor else None
        inside_usage_ids = tuple(
            usage.usage_id
            for usage in graph.incoming.get(part_id, ())
            if usage.usage_id == anchor_usage_id
        )
        outside_usage_ids = tuple(
            usage.usage_id
            for usage in graph.incoming.get(part_id, ())
            if counts.get(usage.parent_assembly_part_id, 0)
            - (1 if usage.usage_id == anchor_usage_id else 0)
            > 0
        )
    return DefinitionImpact(
        part_id=part_id,
        direct_uses=direct_uses,
        direct_use_count=direct_use_count,
        expanded_occurrence_count=expanded,
        inside_anchor_count=inside,
        outside_anchor_count=outside,
        inside_anchor_usage_ids=inside_usage_ids,
        outside_anchor_usage_ids=outside_usage_ids,
    )


def ancestor_definitions(
    graph: StructureGraph, *, part_id: UUID
) -> tuple[UUID, ...]:
    """Every ancestor Assembly definition, nearest first, each exactly once.

    Breadth-first over every active incoming usage — a caller is never
    limited to one arbitrary parent chain. Ties at one distance break on the
    documented stable (name, ID) key so database row order cannot reorder the
    result.
    """
    if part_id not in graph.definitions:
        return ()
    distances: dict[UUID, int] = {}
    queue: deque[tuple[UUID, int]] = deque([(part_id, 0)])
    while queue:
        current, distance = queue.popleft()
        for usage in graph.incoming.get(current, ()):
            parent = usage.parent_assembly_part_id
            if parent in distances or parent == part_id:
                continue
            distances[parent] = distance + 1
            queue.append((parent, distance + 1))
    ordered = sorted(
        distances.items(),
        key=lambda item: (
            item[1],
            (graph.definitions[item[0]].name or "").lower(),
            str(item[0]),
        ),
    )
    return tuple(part_id for part_id, _ in ordered)
