"""Irreversible authority selection for reusable Product Structure writes.

Before a project needs multiplicity, normalized rows and the legacy tree are
kept representationally equivalent.  The first post-state with more than one
live incoming usage for a definition crosses that boundary permanently.  The
database owns the append-only invariant; this module owns the shared decision
used by planners, executors, and serving adapters.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, replace as dataclass_replace
from datetime import datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.files import ProjectProductRoot
from app.services.product_structure.intent import OperationPlan
from app.services.product_structure.types import (
    DefinitionState,
    IDENTITY_TRANSFORM,
    StructureState,
    UsageRecord,
)


@dataclass(frozen=True, slots=True)
class ProductStructureAuthority:
    structure_epoch: int
    normalized_only: bool
    latch_operation_id: UUID | None


class ProductStructureAuthorityError(RuntimeError):
    """The explicit project-root authority row is missing or inconsistent."""


def _payload_sequence(
    payload: dict[str, object],
    name: str,
    *,
    default: Sequence[object] | None = None,
) -> Sequence[object]:
    value = payload.get(name, default)
    if isinstance(value, (str, bytes)) or not isinstance(value, Sequence):
        raise ProductStructureAuthorityError("invalid_plan_payload")
    return value


def _payload_int(
    payload: dict[str, object], name: str, *, default: int | None = None
) -> int:
    value = payload.get(name, default)
    if value is None:
        raise ProductStructureAuthorityError("invalid_plan_payload")
    try:
        return int(str(value))
    except ValueError as exc:
        raise ProductStructureAuthorityError("invalid_plan_payload") from exc


def _payload_transform(
    payload: dict[str, object],
    *,
    default: Sequence[object] | None = None,
) -> tuple[float, ...]:
    try:
        return tuple(
            float(str(value))
            for value in _payload_sequence(
                payload,
                "local_transform",
                default=default,
            )
        )
    except ValueError as exc:
        raise ProductStructureAuthorityError("invalid_plan_payload") from exc


async def load_product_structure_authority(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    lock: bool = False,
) -> ProductStructureAuthority | None:
    statement = select(ProjectProductRoot).where(
        ProjectProductRoot.org_id == organization_id,
        ProjectProductRoot.project_id == project_id,
    )
    if lock:
        statement = statement.with_for_update().execution_options(
            populate_existing=True
        )
    row = (await session.execute(statement)).scalar_one_or_none()
    if row is None:
        return None
    latched = row.compatibility_latched_at is not None
    if latched != (row.compatibility_latched_by_operation_id is not None):
        raise ProductStructureAuthorityError("compatibility_latch_inconsistent")
    return ProductStructureAuthority(
        structure_epoch=row.structure_epoch,
        normalized_only=latched,
        latch_operation_id=row.compatibility_latched_by_operation_id,
    )


async def latch_normalized_authority(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    operation_id: UUID,
    latched_at: datetime,
) -> ProductStructureAuthority:
    """Set the latch once while returning an already-latched project intact."""
    statement = (
        select(ProjectProductRoot)
        .where(
            ProjectProductRoot.org_id == organization_id,
            ProjectProductRoot.project_id == project_id,
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    row = (await session.execute(statement)).scalar_one_or_none()
    if row is None:
        raise ProductStructureAuthorityError("product_structure_root_missing")
    if row.compatibility_latched_at is None:
        if row.compatibility_latched_by_operation_id is not None:
            raise ProductStructureAuthorityError("compatibility_latch_inconsistent")
        row.compatibility_latched_at = latched_at
        row.compatibility_latched_by_operation_id = operation_id
        await session.flush()
    elif row.compatibility_latched_by_operation_id is None:
        raise ProductStructureAuthorityError("compatibility_latch_inconsistent")
    return ProductStructureAuthority(
        structure_epoch=row.structure_epoch,
        normalized_only=True,
        latch_operation_id=row.compatibility_latched_by_operation_id,
    )


def requires_normalized_authority(state: StructureState, plan: OperationPlan) -> bool:
    """Whether the operation's simulated live post-state has multiplicity."""
    projected = project_structure_state(state, plan)

    seen: set[UUID] = set()
    for usage in projected.usages:
        if usage.retired:
            continue
        child_id = usage.child_part_id
        if child_id in seen:
            return True
        seen.add(child_id)
    return False


def project_structure_state(
    state: StructureState, plan: OperationPlan
) -> StructureState:
    """Apply a planner result in memory for post-state reads and impact math.

    This is deliberately side-effect free.  It gives previews the same usage
    identities and metadata the executor will persist, including a definition
    created and placed within one batch, without treating the mutable legacy
    parent pointer as structure authority.
    """
    definitions = {definition.part_id: definition for definition in state.definitions}
    usages = {usage.usage_id: usage for usage in state.usages if not usage.retired}
    project_id = next((usage.project_id for usage in state.usages), UUID(int=0))

    for mutation in plan.mutations:
        if mutation.kind == "create_definition":
            assert mutation.child_part_id is not None
            definitions[mutation.child_part_id] = DefinitionState(
                part_id=mutation.child_part_id,
                kind=str(mutation.payload["definition_kind"]),
                name=str(mutation.payload["name"]),
                current_release_id=None,
            )
            continue
        if mutation.kind == "place":
            assert mutation.usage_id is not None
            assert mutation.parent_part_id is not None
            assert mutation.child_part_id is not None
            usages[mutation.usage_id] = UsageRecord(
                usage_id=mutation.usage_id,
                project_id=project_id,
                parent_assembly_part_id=mutation.parent_part_id,
                child_part_id=mutation.child_part_id,
                occurrence_name=(
                    None
                    if mutation.payload.get("occurrence_name") is None
                    else str(mutation.payload["occurrence_name"])
                ),
                reference_designator=(
                    None
                    if mutation.payload.get("reference_designator") is None
                    else str(mutation.payload["reference_designator"])
                ),
                local_transform=_payload_transform(
                    mutation.payload,
                    default=IDENTITY_TRANSFORM,
                ),
                sort_order=_payload_int(mutation.payload, "sort_order", default=0),
                row_version=1,
                retired=False,
                pinned_release_node_id=(
                    UUID(str(mutation.payload["pinned_release_node_id"]))
                    if mutation.payload.get("pinned_release_node_id") is not None
                    else None
                ),
            )
            continue
        if mutation.kind == "tombstone":
            assert mutation.child_part_id is not None
            definitions.pop(mutation.child_part_id, None)
            continue
        if mutation.usage_id is None:
            continue
        current = usages.get(mutation.usage_id)
        if current is None:
            continue
        if mutation.kind == "move":
            assert mutation.parent_part_id is not None
            usages[mutation.usage_id] = dataclass_replace(
                current,
                parent_assembly_part_id=mutation.parent_part_id,
                row_version=current.row_version + 1,
            )
        elif mutation.kind == "pin":
            pinned = mutation.payload.get("pinned_release_node_id")
            usages[mutation.usage_id] = dataclass_replace(
                current,
                pinned_release_node_id=UUID(str(pinned)) if pinned is not None else None,
                row_version=current.row_version + 1,
            )
        elif mutation.kind == "remove":
            del usages[mutation.usage_id]

    return StructureState(
        root_part_id=state.root_part_id,
        definitions=tuple(definitions.values()),
        usages=tuple(usages.values()),
        pins_by_release=state.pins_by_release,
    )
