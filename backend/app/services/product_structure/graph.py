"""Deterministic graph validation, ordering, and occurrence math.

A `StructureState` is validated before any planner may consume it: one live
Assembly root, unique identities, known endpoints, Assembly parents, no
root-as-child, and an acyclic active graph. Validation and every traversal use
explicit stacks and queues — a malformed cycle terminates with a bounded
diagnostic instead of hanging, and no downstream plan is produced from invalid
input.

Adjacency is keyed by definition ID while every parallel usage edge is
retained independently. Every adjacency list is deterministically ordered by
`sort_order`, normalized reference designator, normalized occurrence name, and
usage ID as the final tie-breaker, so equivalent inputs in any row order
produce byte-for-byte equivalent plans.

Exact expanded occurrence counts are dynamic programming over the DAG; path
enumeration is bounded with an explicit truncation marker so a compact reuse
graph cannot cause unbounded memory. Planning decisions use the exact counts
and never treat a truncated enumeration as complete.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass
from uuid import UUID

from app.services.product_structure.types import (
    DefinitionState,
    OccurrencePath,
    StructureState,
    UsageRecord,
)


@dataclass(frozen=True, slots=True)
class GraphDiagnostic:
    """One bounded validation failure."""

    code: str
    definition_ids: tuple[UUID, ...] = ()
    usage_ids: tuple[UUID, ...] = ()


@dataclass(frozen=True, slots=True)
class StructureGraph:
    """A validated structure with deterministic adjacency.

    `outgoing` maps a definition to its ordered live direct usages;
    `incoming` maps a definition to the ordered live usages that place it.
    `topological_order` lists every definition child-first (children before
    the definitions that use them), root last among its reachable subgraph.
    """

    root_part_id: UUID
    definitions: dict[UUID, DefinitionState]
    usages: dict[UUID, UsageRecord]
    outgoing: dict[UUID, tuple[UsageRecord, ...]]
    incoming: dict[UUID, tuple[UsageRecord, ...]]
    topological_order: tuple[UUID, ...]


@dataclass(frozen=True, slots=True)
class GraphValidation:
    graph: StructureGraph | None
    diagnostics: tuple[GraphDiagnostic, ...]

    @property
    def is_valid(self) -> bool:
        return self.graph is not None and not self.diagnostics


@dataclass(frozen=True, slots=True)
class OccurrenceEnumeration:
    """A bounded, deterministic prefix of a definition's occurrence paths."""

    paths: tuple[OccurrencePath, ...]
    exact_total: int
    truncated: bool


def usage_sort_key(usage: UsageRecord) -> tuple[int, str, str, str]:
    return (
        usage.sort_order,
        (usage.reference_designator or "").strip().lower(),
        (usage.occurrence_name or "").strip().lower(),
        str(usage.usage_id),
    )


def build_graph(state: StructureState) -> GraphValidation:
    """Validate one structure snapshot and build its deterministic adjacency."""
    diagnostics: list[GraphDiagnostic] = []

    definitions: dict[UUID, DefinitionState] = {}
    for definition in state.definitions:
        if definition.part_id in definitions:
            diagnostics.append(
                GraphDiagnostic(
                    code="duplicate_definition",
                    definition_ids=(definition.part_id,),
                )
            )
            continue
        definitions[definition.part_id] = definition

    root = definitions.get(state.root_part_id)
    if root is None:
        diagnostics.append(
            GraphDiagnostic(
                code="root_missing", definition_ids=(state.root_part_id,)
            )
        )
    elif root.kind != "assembly":
        diagnostics.append(
            GraphDiagnostic(
                code="root_not_assembly", definition_ids=(state.root_part_id,)
            )
        )

    usages: dict[UUID, UsageRecord] = {}
    live_usages: list[UsageRecord] = []
    for usage in state.usages:
        if usage.usage_id in usages:
            diagnostics.append(
                GraphDiagnostic(
                    code="duplicate_usage", usage_ids=(usage.usage_id,)
                )
            )
            continue
        usages[usage.usage_id] = usage
        if usage.retired:
            continue
        parent = definitions.get(usage.parent_assembly_part_id)
        child = definitions.get(usage.child_part_id)
        if parent is None or child is None:
            diagnostics.append(
                GraphDiagnostic(
                    code="unknown_endpoint",
                    usage_ids=(usage.usage_id,),
                    definition_ids=tuple(
                        part_id
                        for part_id, found in (
                            (usage.parent_assembly_part_id, parent),
                            (usage.child_part_id, child),
                        )
                        if found is None
                    ),
                )
            )
            continue
        if parent.kind != "assembly":
            diagnostics.append(
                GraphDiagnostic(
                    code="parent_not_assembly",
                    usage_ids=(usage.usage_id,),
                    definition_ids=(parent.part_id,),
                )
            )
            continue
        if usage.parent_assembly_part_id == usage.child_part_id:
            diagnostics.append(
                GraphDiagnostic(
                    code="self_usage", usage_ids=(usage.usage_id,)
                )
            )
            continue
        if usage.child_part_id == state.root_part_id:
            diagnostics.append(
                GraphDiagnostic(
                    code="root_as_child", usage_ids=(usage.usage_id,)
                )
            )
            continue
        live_usages.append(usage)

    if diagnostics:
        return GraphValidation(graph=None, diagnostics=tuple(diagnostics))

    outgoing: dict[UUID, list[UsageRecord]] = {
        part_id: [] for part_id in definitions
    }
    incoming: dict[UUID, list[UsageRecord]] = {
        part_id: [] for part_id in definitions
    }
    for usage in live_usages:
        outgoing[usage.parent_assembly_part_id].append(usage)
        incoming[usage.child_part_id].append(usage)
    for bucket in outgoing.values():
        bucket.sort(key=usage_sort_key)
    for bucket in incoming.values():
        bucket.sort(key=usage_sort_key)

    # Kahn's algorithm over the whole definition set (placed or not): a cycle
    # leaves definitions unprocessed, and those form the bounded diagnostic.
    # Child-first: a definition is emitted once every definition it uses has
    # been emitted, so descendants always precede their users.
    remaining_children: dict[UUID, int] = {
        part_id: len({usage.usage_id for usage in outgoing[part_id]})
        for part_id in definitions
    }
    consumed: dict[UUID, int] = {
        part_id: 0 for part_id in definitions
    }
    ready = deque(
        part_id
        for part_id in sorted(definitions, key=str)
        if remaining_children[part_id] == 0
    )
    order: list[UUID] = []
    while ready:
        part_id = ready.popleft()
        order.append(part_id)
        for usage in incoming[part_id]:
            parent_id = usage.parent_assembly_part_id
            consumed[parent_id] += 1
            if consumed[parent_id] == remaining_children[parent_id]:
                ready.append(parent_id)

    if len(order) != len(definitions):
        # Everything Kahn could not order is either on a cycle or upstream of
        # one; peel the upstream layers away so the diagnostic names only the
        # cycle core.
        stuck = {p for p in definitions if p not in set(order)}
        while True:
            peelable = {
                part_id
                for part_id in stuck
                if not any(
                    usage.parent_assembly_part_id in stuck
                    for usage in incoming[part_id]
                )
            }
            if not peelable:
                break
            stuck -= peelable
        core = tuple(sorted(stuck, key=str))
        involved_usages = tuple(
            usage.usage_id
            for part_id in core
            for usage in outgoing[part_id]
            if usage.child_part_id in stuck
        )
        return GraphValidation(
            graph=None,
            diagnostics=(
                GraphDiagnostic(
                    code="cycle",
                    definition_ids=core,
                    usage_ids=involved_usages,
                ),
            ),
        )

    return GraphValidation(
        graph=StructureGraph(
            root_part_id=state.root_part_id,
            definitions=definitions,
            usages=usages,
            outgoing={k: tuple(v) for k, v in outgoing.items()},
            incoming={k: tuple(v) for k, v in incoming.items()},
            topological_order=tuple(order),
        ),
        diagnostics=(),
    )


def occurrence_counts(graph: StructureGraph) -> dict[UUID, int]:
    """Exact root-expanded occurrence counts per definition.

    The root counts as one occurrence (the empty path). A definition's count
    is the sum of its incoming usages' parents' counts; unplaced definitions
    and everything reachable only from them count zero.
    """
    counts: dict[UUID, int] = {part_id: 0 for part_id in graph.definitions}
    counts[graph.root_part_id] = 1
    # Parents before children: iterate the reversed child-first order.
    for part_id in reversed(graph.topological_order):
        parent_count = counts[part_id]
        if parent_count == 0:
            continue
        for usage in graph.outgoing[part_id]:
            counts[usage.child_part_id] += parent_count
    return counts


def enumerate_occurrence_paths(
    graph: StructureGraph, part_id: UUID, *, limit: int, offset: int = 0
) -> OccurrenceEnumeration:
    """The deterministic window of a definition's root-to-usage paths.

    Paths are produced in the canonical expansion order (each level ordered by
    the usage sort key), so `offset` resumes exactly where a prior page ended
    — against the SAME graph; the caller pins that with the structure epoch.
    The exact total always comes from the DAG counts — never from the
    enumeration — so a truncated window cannot masquerade as the complete
    set.
    """
    if limit < 0:
        raise ValueError("limit must be non-negative")
    if offset < 0:
        raise ValueError("offset must be non-negative")
    exact_total = occurrence_counts(graph).get(part_id, 0)
    if part_id == graph.root_part_id:
        include_root = offset == 0 and limit >= 1
        paths: tuple[OccurrencePath, ...] = ((),) if include_root else ()
        return OccurrenceEnumeration(
            paths=paths, exact_total=1, truncated=not include_root and offset == 0
        )
    if exact_total == 0 or limit == 0 or offset >= exact_total:
        return OccurrenceEnumeration(
            paths=(),
            exact_total=exact_total,
            truncated=offset < exact_total and exact_total > 0,
        )

    # The walk descends only through definitions that can still reach the
    # target — the work is bounded by the target's ancestry and the limit,
    # never by the size of unrelated branches ("bound only path enumeration",
    # design §2: a compact reuse graph must not cause an exponential walk for
    # a target outside its fan).
    can_reach: set[UUID] = {part_id}
    frontier = deque([part_id])
    while frontier:
        current = frontier.popleft()
        for usage in graph.incoming.get(current, ()):
            parent = usage.parent_assembly_part_id
            if parent not in can_reach:
                can_reach.add(parent)
                frontier.append(parent)

    collected: list[OccurrencePath] = []
    skipped = 0
    # Depth-first from the root along the ordered outgoing edges; every path
    # ending at `part_id` is one occurrence. The stack carries (definition,
    # path-so-far); pushing children in reverse keeps canonical order. The
    # first `offset` hits are counted, not kept — resuming a page walks the
    # same bounded ancestry, never more.
    stack: list[tuple[UUID, OccurrencePath]] = [(graph.root_part_id, ())]
    truncated = False
    while stack:
        current, path = stack.pop()
        if current == part_id and path:
            if skipped < offset:
                skipped += 1
                continue
            collected.append(path)
            if len(collected) >= limit:
                truncated = exact_total > offset + len(collected)
                break
            continue
        for usage in reversed(graph.outgoing[current]):
            if usage.child_part_id in can_reach:
                stack.append((usage.child_part_id, path + (usage.usage_id,)))
    return OccurrenceEnumeration(
        paths=tuple(collected),
        exact_total=exact_total,
        truncated=truncated or exact_total > offset + len(collected),
    )


def validate_anchor_path(
    graph: StructureGraph, *, anchor: OccurrencePath, target_part_id: UUID
) -> bool:
    """Is `anchor` a current root-to-target usage chain in this graph?

    The empty path is valid only for the root itself. A stale or fabricated
    path — wrong order, retired usage, wrong endpoint — is rejected so no
    impact classification can be built from invented context.
    """
    if not anchor:
        return target_part_id == graph.root_part_id
    current = graph.root_part_id
    for usage_id in anchor:
        usage = graph.usages.get(usage_id)
        if (
            usage is None
            or usage.retired
            or usage.parent_assembly_part_id != current
        ):
            return False
        current = usage.child_part_id
    return current == target_part_id
