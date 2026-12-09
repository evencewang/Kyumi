"""Complete-graph Part catalog and Where Used summary rules."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal
from uuid import UUID

from app.services.product_structure.graph import StructureGraph, occurrence_counts
from app.services.product_structure.intent import (
    CreateDefinitionItem,
    MoveItem,
    PinItem,
    PlaceItem,
    RemoveItem,
)
from app.services.product_structure.types import StructureState


ProductUsageStatus = Literal["in_product", "not_used_in_product", "redacted"]


@dataclass(frozen=True, slots=True)
class DefinitionUsageSummary:
    part_id: UUID
    product_usage_status: ProductUsageStatus
    product_occurrence_count: int | None
    direct_usage_count: int | None
    distinct_parent_count: int | None
    used_in_unplaced_assembly: bool | None
    direct_parent_part_ids: tuple[UUID, ...]
    unplaced_parent_part_ids: tuple[UUID, ...]
    archive_eligible: bool
    archive_blocker_codes: tuple[str, ...]
    redaction_status: Literal["none", "withheld"] = "none"


def definition_usage_summaries(
    graph: StructureGraph,
) -> dict[UUID, DefinitionUsageSummary]:
    """Compute catalog truth on the complete live graph before filtering."""
    product_counts = occurrence_counts(graph)
    result: dict[UUID, DefinitionUsageSummary] = {}
    for part_id, definition in graph.definitions.items():
        incoming = graph.incoming.get(part_id, ())
        outgoing = graph.outgoing.get(part_id, ())
        direct_parents = tuple(
            sorted(
                {usage.parent_assembly_part_id for usage in incoming},
                key=str,
            )
        )
        unplaced_parents = tuple(
            parent_id
            for parent_id in direct_parents
            if product_counts.get(parent_id, 0) == 0
        )
        product_count = product_counts.get(part_id, 0)
        blockers: list[str] = []
        if part_id == graph.root_part_id:
            blockers.append("product_root")
        if incoming:
            blockers.append("live_incoming_usage")
        if definition.kind == "assembly" and outgoing:
            blockers.append("live_outgoing_usage")
        if definition.in_flight:
            blockers.append("in_flight_change")
        if definition.archived:
            blockers.append("already_archived")
        result[part_id] = DefinitionUsageSummary(
            part_id=part_id,
            product_usage_status=(
                "in_product" if product_count > 0 else "not_used_in_product"
            ),
            product_occurrence_count=product_count,
            direct_usage_count=len(incoming),
            distinct_parent_count=len(direct_parents),
            used_in_unplaced_assembly=bool(unplaced_parents),
            direct_parent_part_ids=direct_parents,
            unplaced_parent_part_ids=unplaced_parents,
            archive_eligible=not blockers,
            archive_blocker_codes=tuple(blockers),
        )
    return result


def authorized_definition_summary(
    complete: DefinitionUsageSummary,
    visible: DefinitionUsageSummary,
) -> DefinitionUsageSummary:
    """Apply the safe redaction policy without falsifying global status.

    This ticket chooses the conservative policy allowed by the OpenSpec:
    when any direct parent or expanded occurrence is hidden, identities and
    aggregate counts are withheld rather than returning a revealing delta.
    """
    hidden = (
        complete.direct_usage_count != visible.direct_usage_count
        or complete.distinct_parent_count != visible.distinct_parent_count
        or complete.product_occurrence_count != visible.product_occurrence_count
        or complete.used_in_unplaced_assembly != visible.used_in_unplaced_assembly
        or complete.archive_eligible != visible.archive_eligible
        or complete.archive_blocker_codes != visible.archive_blocker_codes
    )
    if not hidden:
        return visible
    return DefinitionUsageSummary(
        part_id=complete.part_id,
        product_usage_status="redacted",
        product_occurrence_count=None,
        direct_usage_count=None,
        distinct_parent_count=None,
        used_in_unplaced_assembly=None,
        direct_parent_part_ids=visible.direct_parent_part_ids,
        unplaced_parent_part_ids=visible.unplaced_parent_part_ids,
        archive_eligible=False,
        archive_blocker_codes=("hidden_structure",),
        redaction_status="withheld",
    )


def normalized_visible_definition_ids(
    graph: StructureGraph,
    *,
    member_file_ids: dict[UUID, set[UUID]],
    visible_file_ids: set[UUID],
) -> set[UUID]:
    """Apply the existing file-scope visibility rule to a reusable graph."""
    visible_leaves = {
        part_id
        for part_id, definition in graph.definitions.items()
        if definition.kind == "part"
        # A Part born with no file conceals nothing (R69, R163).
        and member_file_ids.get(part_id, set()).issubset(visible_file_ids)
    }

    # `topological_order` is child-first.  One fold therefore computes the
    # two facts every Assembly needs exactly once, even when a shared
    # subassembly has thousands of incoming placements.
    has_leaf_descendant: dict[UUID, bool] = {}
    has_visible_leaf_descendant: dict[UUID, bool] = {}
    result = set(visible_leaves)
    for part_id in graph.topological_order:
        definition = graph.definitions[part_id]
        if definition.kind == "part":
            has_leaf_descendant[part_id] = True
            has_visible_leaf_descendant[part_id] = part_id in visible_leaves
            continue
        children = {usage.child_part_id for usage in graph.outgoing.get(part_id, ())}
        has_leaf = any(
            has_leaf_descendant.get(child_id, False) for child_id in children
        )
        has_visible_leaf = any(
            has_visible_leaf_descendant.get(child_id, False) for child_id in children
        )
        has_leaf_descendant[part_id] = has_leaf
        has_visible_leaf_descendant[part_id] = has_visible_leaf
        if part_id == graph.root_part_id or not has_leaf or has_visible_leaf:
            result.add(part_id)
    return result


def operation_targets_are_visible(
    state: StructureState,
    *,
    items: tuple[Any, ...],
    visible_definition_ids: set[UUID],
) -> bool:
    """Treat hidden normalized identities exactly like unknown identities."""
    definitions = {definition.part_id for definition in state.definitions}
    available = set(visible_definition_ids)
    usage_endpoints = {
        usage.usage_id: (
            usage.parent_assembly_part_id,
            usage.child_part_id,
        )
        for usage in state.usages
        if not usage.retired
        and usage.parent_assembly_part_id in available
        and usage.child_part_id in available
    }
    all_usage_ids = {usage.usage_id for usage in state.usages if not usage.retired}

    for item in items:
        if isinstance(item, CreateDefinitionItem):
            if (
                item.definition_id in definitions
                and item.definition_id not in available
            ):
                return False
            available.add(item.definition_id)
            continue
        if isinstance(item, PlaceItem):
            if (
                item.parent_part_id not in available
                or item.child_part_id not in available
                or (
                    item.usage_id in all_usage_ids
                    and item.usage_id not in usage_endpoints
                )
            ):
                return False
            usage_endpoints[item.usage_id] = (
                item.parent_part_id,
                item.child_part_id,
            )
            all_usage_ids.add(item.usage_id)
            continue
        if isinstance(item, MoveItem):
            current = usage_endpoints.get(item.usage_id)
            if current is None or item.destination_parent_part_id not in available:
                return False
            usage_endpoints[item.usage_id] = (
                item.destination_parent_part_id,
                current[1],
            )
            continue
        if isinstance(item, PinItem):
            if item.usage_id not in usage_endpoints:
                return False
            continue
        if isinstance(item, RemoveItem):
            if item.usage_id == state.root_part_id and state.root_part_id in available:
                # A remove naming the visible master is a known target, which
                # the planner refuses by rule (R142).
                continue
            if item.usage_id not in usage_endpoints:
                return False
            usage_endpoints.pop(item.usage_id)
            continue
    return True
