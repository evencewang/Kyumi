"""Lossless projections into legacy-shaped, non-authoritative fields."""

from __future__ import annotations

from uuid import UUID

from app.services.product_structure.types import StructureState


def compatibility_parent_by_child(
    state: StructureState,
) -> dict[UUID, UUID | None]:
    """Project normalized usages into the old one-parent response field.

    Exactly one live incoming Usage is representable. An unplaced definition
    and a reused definition both project to ``None``; choosing one parent for
    the latter would silently turn a compatibility field back into authority.
    """
    incoming: dict[UUID, list[UUID]] = {}
    for usage in state.usages:
        if usage.retired:
            continue
        incoming.setdefault(usage.child_part_id, []).append(
            usage.parent_assembly_part_id
        )
    return {
        definition.part_id: (
            incoming[definition.part_id][0]
            if len(incoming.get(definition.part_id, ())) == 1
            else None
        )
        for definition in state.definitions
    }
