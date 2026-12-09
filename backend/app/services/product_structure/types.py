"""Frozen value types for the normalized Product Structure vocabulary.

These are loaded-row shapes, not ORM rows and not public DTOs: the foundation
change introduces no API surface. The usage-aware revision kernel (change 2)
builds its planner inputs on this vocabulary.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from uuid import UUID


IDENTITY_TRANSFORM: tuple[float, ...] = (
    1.0, 0.0, 0.0, 0.0,
    0.0, 1.0, 0.0, 0.0,
    0.0, 0.0, 1.0, 0.0,
    0.0, 0.0, 0.0, 1.0,
)

# One root-to-usage expansion: the ordered usage IDs from the explicit project
# root. The root itself is the empty path. Derived at read time, never stored.
OccurrencePath = tuple[UUID, ...]


@dataclass(frozen=True, slots=True)
class RootRecord:
    """A project's explicit Product Structure root association."""

    project_id: UUID
    root_part_id: UUID


@dataclass(frozen=True, slots=True)
class UsageRecord:
    """One direct placement, as loaded from `assembly_usages`."""

    usage_id: UUID
    project_id: UUID
    parent_assembly_part_id: UUID
    child_part_id: UUID
    occurrence_name: str | None
    reference_designator: str | None
    local_transform: tuple[float, ...]
    sort_order: int
    row_version: int
    retired: bool
    # The revision this place shows (R249); None follows the latest.
    pinned_release_node_id: UUID | None = None
    quantity: int = 1


@dataclass(frozen=True, slots=True)
class UsageSnapshotRecord:
    """One immutable pinned placement, as loaded from `assembly_revision_usages`."""

    release_node_id: UUID
    usage_id: UUID
    parent_assembly_part_id: UUID
    child_part_id: UUID
    child_release_node_id: UUID
    occurrence_name: str | None
    reference_designator: str | None
    local_transform: tuple[float, ...]
    sort_order: int
    usage_row_version: int
    quantity: int = 1


# The kernel's vocabulary for a pinned placement is the complete immutable
# snapshot — exactly what the storage row holds — so the pin type IS the
# snapshot record.
UsagePin = UsageSnapshotRecord


@dataclass(frozen=True, slots=True)
class DefinitionState:
    """One Part definition as the revision kernel sees it.

    In-flight Change state is definition-global: it belongs to the definition,
    never to one placement of it.
    """

    part_id: UUID
    kind: str
    name: str
    current_release_id: UUID | None
    has_open_change: bool = False
    # Definition archive (change 3): an archived definition keeps its history
    # and releases but is not placeable and never advances. Defaults False so
    # change-2 fixtures and loaders predating the archive lifecycle are
    # unaffected.
    archived: bool = False

    @property
    def in_flight(self) -> bool:
        return self.has_open_change


@dataclass(frozen=True, slots=True)
class StructureState:
    """One transactionally consistent snapshot of a project's structure.

    `pins_by_release` maps a release node ID to the complete usage snapshots
    that release pinned. The kernel resolves an Assembly's frozen composition
    through its definition's `current_release_id` and this map — never through
    the mutable usage rows.
    """

    root_part_id: UUID
    definitions: tuple[DefinitionState, ...]
    usages: tuple[UsageRecord, ...]
    pins_by_release: Mapping[UUID, tuple[UsagePin, ...]]
