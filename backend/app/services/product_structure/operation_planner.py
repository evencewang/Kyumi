"""The one authoritative planner behind preview and execute.

Items apply in order against a simulated copy of the live structure, so every
rule — reuse, cycles, a node's last place — is evaluated against the atomic
planned post-state exactly as the executor will commit it.

The planner is pure: no database, no authorization projection, no clock. The
caller supplies the change-2 kernel snapshot (`StructureState` + validated
`StructureGraph`) and receives an immutable plan naming the mutations, the
distinct directly affected parents with their expected releases, the required
action union, the captured usage versions, and every blocker. Blocker codes
are stable API vocabulary; discovering one stops the simulation because later
items may depend on the failed one.

Reusable placements are ordinary DAG operations: a place may give a
definition several live incoming usages, even under one parent (R207, R248);
cycle, endpoint-kind, root, and placement-metadata rules remain unconditional.
A remove at a node's last place takes the node and every child placed nowhere
else (R76, R243); the plan names them so preview and execute agree.
"""

from __future__ import annotations

from dataclasses import dataclass, replace as dataclass_replace
from uuid import UUID

from app.services.product_structure.graph import StructureGraph
from app.services.product_structure.intent import (
    MAX_OPERATION_ITEMS,
    REQUIRED_ACTIONS,
    AffectedParent,
    CreateDefinitionItem,
    MoveItem,
    OperationBlocker,
    OperationItem,
    OperationPlan,
    PinItem,
    PlaceItem,
    PlannedMutation,
    PlannedRemoval,
    RemoveItem,
    request_fingerprint,
)
from app.services.product_structure.types import (
    IDENTITY_TRANSFORM,
    StructureState,
)


@dataclass(frozen=True, slots=True)
class _SimDefinition:
    part_id: UUID
    kind: str
    current_release_id: UUID | None
    in_flight: bool
    archived: bool = False
    created_here: bool = False


@dataclass(frozen=True, slots=True)
class _SimUsage:
    usage_id: UUID
    parent_part_id: UUID
    child_part_id: UUID
    row_version: int
    reference_designator: str | None = None
    sort_order: int = 0
    pinned_release_node_id: UUID | None = None


def _removal_closure(
    usages: dict[UUID, _SimUsage], start: UUID
) -> tuple[list[UUID], tuple[UUID, ...], list[_SimUsage]]:
    """A node at its last place and what goes with it (R76, R243).

    A child goes when every live place it has hangs under a node that goes; a
    child with a place elsewhere is kept, and so is everything under it. Every
    place under a node that goes is retired, a kept child's place there too.
    Breadth first from the node, siblings by position then id, so the order is
    stable.
    """
    children_of: dict[UUID, list[_SimUsage]] = {}
    incoming: dict[UUID, list[_SimUsage]] = {}
    for usage in usages.values():
        children_of.setdefault(usage.parent_part_id, []).append(usage)
        incoming.setdefault(usage.child_part_id, []).append(usage)
    deleted = [start]
    going = {start}
    queue = [start]
    while queue:
        parent = queue.pop(0)
        for usage in sorted(
            children_of.get(parent, ()),
            key=lambda entry: (entry.sort_order, str(entry.usage_id)),
        ):
            child = usage.child_part_id
            if child in going:
                continue
            # Checked again whenever another of its parents goes.
            if all(entry.parent_part_id in going for entry in incoming[child]):
                going.add(child)
                deleted.append(child)
                queue.append(child)
    retired = sorted(
        (usage for usage in usages.values() if usage.parent_part_id in going),
        key=lambda entry: str(entry.usage_id),
    )
    kept = tuple(
        sorted(
            {usage.child_part_id for usage in retired if usage.child_part_id not in going},
            key=str,
        )
    )
    return deleted, kept, retired


def _descendants(usages: dict[UUID, _SimUsage], start: UUID) -> set[UUID]:
    children_of: dict[UUID, list[UUID]] = {}
    for usage in usages.values():
        children_of.setdefault(usage.parent_part_id, []).append(usage.child_part_id)
    seen: set[UUID] = set()
    stack = [start]
    while stack:
        current = stack.pop()
        for child in children_of.get(current, ()):
            if child not in seen:
                seen.add(child)
                stack.append(child)
    return seen


def plan_operation(
    state: StructureState,
    graph: StructureGraph,
    *,
    items: tuple[OperationItem, ...],
    captured_epoch: int,
) -> OperationPlan:
    """Simulate the intent in order and emit one immutable plan."""
    blockers: list[OperationBlocker] = []
    mutations: list[PlannedMutation] = []
    affected: list[UUID] = []
    captured_versions: dict[UUID, int] = {}
    removals: list[PlannedRemoval] = []

    fingerprint = request_fingerprint(items, captured_epoch=captured_epoch)

    def finish() -> OperationPlan:
        parents: list[AffectedParent] = []
        for parent_id in affected:
            if any(entry.parent_part_id == parent_id for entry in parents):
                continue
            definition = definitions.get(parent_id)
            if definition is None:
                blockers.append(
                    OperationBlocker(code="PARENT_RELEASE_MISSING", part_id=parent_id)
                )
                continue
            if definition.current_release_id is None and not definition.created_here:
                blockers.append(
                    OperationBlocker(code="PARENT_RELEASE_MISSING", part_id=parent_id)
                )
                continue
            parents.append(
                AffectedParent(
                    parent_part_id=parent_id,
                    # A parent created in this operation preconditions on
                    # nothing; the executor pins it at the baseline it mints.
                    expected_release_id=definition.current_release_id,
                )
            )
        actions = {action for item in items for action in REQUIRED_ACTIONS[item.kind]}
        if any(
            isinstance(item, CreateDefinitionItem) and item.file_ids for item in items
        ):
            # Assigning already-uploaded unassigned files changes the
            # definition-global fileset. Upload itself remains separately
            # protected by files.write at the file lifecycle boundary.
            actions.add("part.edit_members")
        return OperationPlan(
            items=items,
            mutations=tuple(mutations),
            affected_parents=tuple(parents),
            required_actions=tuple(sorted(actions)),
            captured_usage_versions=captured_versions,
            blockers=tuple(blockers),
            fingerprint=fingerprint,
            removals=tuple(removals),
        )

    if not items:
        blockers.append(OperationBlocker(code="EMPTY_OPERATION"))
        definitions: dict[UUID, _SimDefinition] = {}
        return finish()
    if len(items) > MAX_OPERATION_ITEMS:
        blockers.append(OperationBlocker(code="OPERATION_TOO_LARGE"))
        definitions = {}
        return finish()

    definitions = {
        definition.part_id: _SimDefinition(
            part_id=definition.part_id,
            kind=definition.kind,
            current_release_id=definition.current_release_id,
            in_flight=definition.in_flight,
            archived=definition.archived,
        )
        for definition in state.definitions
    }
    usages: dict[UUID, _SimUsage] = {}
    for part_id in graph.outgoing:
        for edge in graph.outgoing[part_id]:
            usages[edge.usage_id] = _SimUsage(
                usage_id=edge.usage_id,
                parent_part_id=edge.parent_assembly_part_id,
                child_part_id=edge.child_part_id,
                row_version=edge.row_version,
                reference_designator=edge.reference_designator,
                sort_order=edge.sort_order,
                pinned_release_node_id=edge.pinned_release_node_id,
            )
    # Append positions for batch places without an explicit sort_order: one
    # counter per parent, seeded past the live maximum.
    next_sort_order: dict[UUID, int] = {}
    for usage in usages.values():
        current = next_sort_order.get(usage.parent_part_id, 0)
        next_sort_order[usage.parent_part_id] = max(current, usage.sort_order + 1)

    def designator_conflict(
        parent_id: UUID, designator: str | None, *, ignore_usage_id: UUID | None
    ) -> bool:
        if designator is None:
            return False
        # Normalized exactly as the live-sibling partial index normalizes
        # (`lower(btrim(...))`): the planner's stable blocker and the
        # database's constraint must agree on what collides, or the raw
        # 23505 surfaces as an unrelated 409.
        wanted = designator.strip().lower()
        return any(
            usage.parent_part_id == parent_id
            and usage.reference_designator is not None
            and usage.reference_designator.strip().lower() == wanted
            and usage.usage_id != ignore_usage_id
            for usage in usages.values()
        )

    def live_incoming(child_id: UUID) -> int:
        return sum(1 for usage in usages.values() if usage.child_part_id == child_id)

    def block(code: str, **ids: UUID | None) -> None:
        blockers.append(OperationBlocker(code=code, **ids))

    def usable_assembly(part_id: UUID) -> _SimDefinition | None:
        definition = definitions.get(part_id)
        if definition is None or definition.archived:
            return None
        if definition.kind != "assembly":
            return None
        return definition

    for item in items:
        if blockers:
            break

        if isinstance(item, CreateDefinitionItem):
            if not item.name.strip():
                block("DEFINITION_NAME_INVALID", part_id=item.definition_id)
                break
            if item.definition_id in definitions:
                block("DEFINITION_EXISTS", part_id=item.definition_id)
                break
            # A part or a component may be born with its files or with none
            # (R33, R69, R163).
            definitions[item.definition_id] = _SimDefinition(
                part_id=item.definition_id,
                kind=item.definition_kind,
                current_release_id=None,  # Revision 1 is minted at execute.
                in_flight=False,
                created_here=True,
            )
            mutations.append(
                PlannedMutation(
                    kind="create_definition",
                    usage_id=None,
                    child_part_id=item.definition_id,
                    payload={
                        "name": item.name,
                        "definition_kind": item.definition_kind,
                        "file_ids": [str(f) for f in item.file_ids],
                        **({"part_number": item.part_number} if item.part_number else {}),
                        **(
                            {"starting_revision": item.starting_revision}
                            if item.starting_revision != 1
                            else {}
                        ),
                        **(
                            {
                                "related": [
                                    {
                                        "file_version_id": str(row.file_version_id),
                                        "classification": row.classification,
                                    }
                                    for row in item.related
                                ]
                            }
                            if item.related
                            else {}
                        ),
                    },
                )
            )
            continue

        if isinstance(item, PlaceItem):
            parent = usable_assembly(item.parent_part_id)
            if parent is None:
                block("PARENT_NOT_PLACEABLE", part_id=item.parent_part_id)
                break
            child = definitions.get(item.child_part_id)
            if child is None or child.archived:
                block("CHILD_NOT_PLACEABLE", part_id=item.child_part_id)
                break
            if item.child_part_id == state.root_part_id:
                block("ROOT_CANNOT_BE_PLACED", part_id=item.child_part_id)
                break
            if item.usage_id in usages:
                block("USAGE_EXISTS", usage_id=item.usage_id)
                break
            if item.parent_part_id == item.child_part_id or (
                item.parent_part_id in _descendants(usages, item.child_part_id)
            ):
                block("CYCLE_BLOCKED", part_id=item.child_part_id)
                break
            if designator_conflict(
                item.parent_part_id,
                item.reference_designator,
                ignore_usage_id=None,
            ):
                block(
                    "REFERENCE_DESIGNATOR_CONFLICT",
                    part_id=item.parent_part_id,
                    usage_id=item.usage_id,
                )
                break
            sort_order = item.sort_order
            if sort_order is None:
                sort_order = next_sort_order.get(item.parent_part_id, 0)
            next_sort_order[item.parent_part_id] = (
                max(next_sort_order.get(item.parent_part_id, 0), sort_order) + 1
            )
            usages[item.usage_id] = _SimUsage(
                usage_id=item.usage_id,
                parent_part_id=item.parent_part_id,
                child_part_id=item.child_part_id,
                row_version=1,
                reference_designator=item.reference_designator,
                sort_order=sort_order,
                pinned_release_node_id=item.pinned_release_node_id,
            )
            affected.append(item.parent_part_id)
            mutations.append(
                PlannedMutation(
                    kind="place",
                    usage_id=item.usage_id,
                    parent_part_id=item.parent_part_id,
                    child_part_id=item.child_part_id,
                    payload={
                        "occurrence_name": item.occurrence_name,
                        "reference_designator": item.reference_designator,
                        "local_transform": list(
                            item.local_transform
                            if item.local_transform is not None
                            else IDENTITY_TRANSFORM
                        ),
                        "sort_order": sort_order,
                        "pinned_release_node_id": (
                            str(item.pinned_release_node_id)
                            if item.pinned_release_node_id is not None
                            else None
                        ),
                    },
                )
            )
            continue

        if isinstance(item, PinItem):
            usage = usages.get(item.usage_id)
            if usage is None:
                # A retired place, or none: nothing to pin.
                block("USAGE_NOT_FOUND", usage_id=item.usage_id)
                break
            if usage.row_version != item.expected_row_version:
                block("USAGE_VERSION_CONFLICT", usage_id=item.usage_id)
                break
            if usage.pinned_release_node_id == item.pinned_release_node_id:
                block("ALREADY_THERE", usage_id=item.usage_id)
                break
            captured_versions[item.usage_id] = usage.row_version
            affected.append(usage.parent_part_id)
            usages[item.usage_id] = dataclass_replace(
                usage,
                pinned_release_node_id=item.pinned_release_node_id,
                row_version=usage.row_version + 1,
            )
            mutations.append(
                PlannedMutation(
                    kind="pin",
                    usage_id=item.usage_id,
                    parent_part_id=usage.parent_part_id,
                    child_part_id=usage.child_part_id,
                    payload={
                        "pinned_release_node_id": (
                            str(item.pinned_release_node_id)
                            if item.pinned_release_node_id is not None
                            else None
                        )
                    },
                )
            )
            continue

        if isinstance(item, MoveItem):
            usage = usages.get(item.usage_id)
            if usage is None:
                block("USAGE_NOT_FOUND", usage_id=item.usage_id)
                break
            if usage.row_version != item.expected_row_version:
                block("USAGE_VERSION_CONFLICT", usage_id=item.usage_id)
                break
            destination = usable_assembly(item.destination_parent_part_id)
            if destination is None:
                block(
                    "DESTINATION_NOT_PLACEABLE",
                    part_id=item.destination_parent_part_id,
                )
                break
            if destination.part_id == usage.parent_part_id:
                block("ALREADY_THERE", usage_id=item.usage_id)
                break
            if destination.part_id == usage.child_part_id or (
                destination.part_id in _descendants(usages, usage.child_part_id)
            ):
                block("CYCLE_BLOCKED", part_id=usage.child_part_id)
                break
            captured_versions[item.usage_id] = usage.row_version
            affected.append(usage.parent_part_id)
            affected.append(destination.part_id)
            usages[item.usage_id] = dataclass_replace(
                usage,
                parent_part_id=destination.part_id,
                row_version=usage.row_version + 1,
            )
            mutations.append(
                PlannedMutation(
                    kind="move",
                    usage_id=item.usage_id,
                    parent_part_id=destination.part_id,
                    child_part_id=usage.child_part_id,
                    payload={"from_parent_part_id": str(usage.parent_part_id)},
                )
            )
            continue

        if isinstance(item, RemoveItem):
            # The master is never removed (R142): a remove naming it, or a
            # place of it, is refused by that rule, not for a missing place.
            if item.usage_id == state.root_part_id:
                block("ROOT_CANNOT_BE_REMOVED", part_id=state.root_part_id)
                break
            usage = usages.get(item.usage_id)
            if usage is None:
                block("USAGE_NOT_FOUND", usage_id=item.usage_id)
                break
            if usage.child_part_id == state.root_part_id:
                block("ROOT_CANNOT_BE_REMOVED", part_id=state.root_part_id)
                break
            if usage.row_version != item.expected_row_version:
                block("USAGE_VERSION_CONFLICT", usage_id=item.usage_id)
                break
            captured_versions[item.usage_id] = usage.row_version
            affected.append(usage.parent_part_id)
            del usages[item.usage_id]
            mutations.append(
                PlannedMutation(
                    kind="remove",
                    usage_id=item.usage_id,
                    parent_part_id=usage.parent_part_id,
                    child_part_id=usage.child_part_id,
                    payload={},
                )
            )
            node_id = usage.child_part_id
            if live_incoming(node_id) > 0:
                # It stays in its other places (R213).
                removals.append(
                    PlannedRemoval(usage_id=item.usage_id, part_id=node_id, is_last_place=False)
                )
                continue
            deleted, kept, retired = _removal_closure(usages, node_id)
            for gone in retired:
                del usages[gone.usage_id]
                mutations.append(
                    PlannedMutation(
                        kind="remove",
                        usage_id=gone.usage_id,
                        parent_part_id=gone.parent_part_id,
                        child_part_id=gone.child_part_id,
                        payload={"with_part_id": str(node_id)},
                    )
                )
            for part_id in deleted:
                # Tombstoned: nothing later in the batch may place under it.
                definitions.pop(part_id, None)
                mutations.append(
                    PlannedMutation(
                        kind="tombstone",
                        usage_id=None,
                        child_part_id=part_id,
                        payload={"with_part_id": str(node_id)},
                    )
                )
            removals.append(
                PlannedRemoval(
                    usage_id=item.usage_id,
                    part_id=node_id,
                    is_last_place=True,
                    deleted_part_ids=tuple(deleted[1:]),
                    kept_part_ids=kept,
                )
            )
            continue

        block("UNSUPPORTED_ITEM")
        break

    return finish()
