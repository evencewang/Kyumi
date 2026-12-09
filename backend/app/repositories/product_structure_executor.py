"""The one Product Structure writer (change 3).

Preview and execute share `plan_operation` — the same pure planner, the same
blocker vocabulary. Execute is the authority: it takes the project structural
lock, replays or refuses on the idempotency identity, re-plans against the
locked state, compares the caller's captured `structure_version` and plan
fingerprint, then applies every usage mutation, writes both representations,
stores the operation envelope terminally completed, advances the epoch once
and appends the coarse invalidation event in one transaction. No revision is
minted: a structure edit never touches a revision (rebuild principle 1). A
remove at a node's last place also tombstones what goes with it, archives its
threads and hands its drafts and asks to the drafts seam, under the same locks.

Legacy compatibility is written *by this executor*, not beside it: usage
mutations update `parts.parent_part_id` in the same statement batch, so the
legacy tree and the normalized graph cannot diverge between writers.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.files import (
    AssemblyUsage,
    Part,
    ProductStructureOperation,
    ProductStructureOperationItem,
)
from app.repositories.node_removal import (
    archive_node_threads,
    invalid_pins,
    live_draft_ids,
    pending_ask_ids,
    removal_draft_counts,
)
from app.repositories.part_checkins import (
    PartRevisionSnapshotError,
    claim_part_number,
)
from app.repositories.part_membership import (
    NewRelatedFile,
    PartMembershipRepositoryError,
    create_definition_baseline,
)
from app.repositories.product_structure_epoch import (
    bump_structure_epoch,
    read_structure_epoch,
)
from app.repositories.product_structure_kernel import (
    load_structure_state,
    snapshot_ineligibility,
)
from app.repositories.product_structure_lock import lock_product_structure_project
from app.services.product_structure.graph import build_graph
from app.services.product_structure.authority import (
    ProductStructureAuthorityError,
    latch_normalized_authority,
    load_product_structure_authority,
    requires_normalized_authority,
)
from app.services.product_structure.intent import (
    CreateDefinitionItem,
    MoveItem,
    OperationItem,
    OperationPlan,
    PinItem,
    PlaceItem,
    PlannedRemoval,
    RemoveItem,
    canonical_items,
    intent_fingerprint,
)
from app.services.product_structure.operation_planner import plan_operation
from app.services.product_structure.removal import (
    REMOVAL_REASON,
    NodeRemovalDrafts,
    RemovalCounts,
    node_removal_drafts,
)
from app.services.product_structure.types import StructureState
from app.services.product_structure_events import (
    StructureChangeKind,
    emit_product_structure_changed,
)


class ProductStructureExecutorError(RuntimeError):
    """A stable, caller-visible refusal."""

    def __init__(
        self,
        code: str,
        *,
        status: int = 409,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(code)
        self.code = code
        self.status = status
        self.details = details


def _required_mutation_id(value: UUID | None) -> UUID:
    if value is None:
        raise ProductStructureExecutorError("INVALID_PLAN")
    return value


def _payload_sequence(payload: dict[str, object], name: str) -> Sequence[object]:
    value = payload.get(name)
    if isinstance(value, (str, bytes)) or not isinstance(value, Sequence):
        raise ProductStructureExecutorError("INVALID_PLAN")
    return value


def _payload_int(payload: dict[str, object], name: str) -> int:
    value = payload.get(name)
    if value is None:
        raise ProductStructureExecutorError("INVALID_PLAN")
    try:
        return int(str(value))
    except ValueError as exc:
        raise ProductStructureExecutorError("INVALID_PLAN") from exc


def _payload_transform(payload: dict[str, object]) -> list[float]:
    try:
        return [
            float(str(value)) for value in _payload_sequence(payload, "local_transform")
        ]
    except ValueError as exc:
        raise ProductStructureExecutorError("INVALID_PLAN") from exc


def _definition_kind(payload: dict[str, object]) -> Literal["part", "assembly"]:
    kind = payload.get("definition_kind")
    if kind == "part":
        return "part"
    if kind == "assembly":
        return "assembly"
    raise ProductStructureExecutorError("INVALID_PLAN")


def _operation_focus_target(
    state: StructureState, items: tuple[OperationItem, ...]
) -> dict[str, str] | None:
    """Persist an authorization-neutral target hint for later polling."""
    if not items:
        return None
    last = items[-1]
    if isinstance(last, (PlaceItem, PinItem, MoveItem)):
        return {"kind": "usage", "usage_id": str(last.usage_id)}
    if isinstance(last, RemoveItem):
        parent_id = next(
            (
                usage.parent_assembly_part_id
                for usage in state.usages
                if usage.usage_id == last.usage_id
            ),
            None,
        )
        return (
            {"kind": "parent", "part_id": str(parent_id)}
            if parent_id is not None
            else None
        )
    if isinstance(last, CreateDefinitionItem):
        return {
            "kind": "catalog",
            "part_id": str(last.definition_id),
        }
    return None


def _event_target(
    items: tuple[OperationItem, ...],
) -> tuple[StructureChangeKind, UUID | None]:
    """What the operation's structure event names: its last item's kind and
    place (B6)."""
    last = items[-1]
    if isinstance(last, PlaceItem):
        return "placed", last.usage_id
    if isinstance(last, PinItem):
        return "pinned", last.usage_id
    if isinstance(last, MoveItem):
        return "moved", last.usage_id
    if isinstance(last, RemoveItem):
        return "removed", last.usage_id
    return "created", None


async def _lock_project(session: AsyncSession, project_id: UUID) -> None:
    """Serialize structural writers in the LEGACY lock order.

    Legacy membership commands take `project-policy:{project}` (via
    `load_project_policy(lock=True)`), then row-lock parts, then reach
    `product-structure:{project}` inside the usage mirror. An executor that
    grabbed only the product-structure lock and then row-locked parts closes
    that cycle from the other side — an ABBA deadlock with any in-flight
    legacy move. Taking the policy lock first matches the legacy order at
    every executor entry; advisory xact locks are reentrant, so paths already
    holding it are unaffected.
    """
    await lock_product_structure_project(session, project_id)


async def load_plannable_state(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
) -> tuple[StructureState, int, bool]:
    """The kernel snapshot plus current epoch, or a stable refusal.

    Commands require an eligible project outright: a divergent or
    unbackfilled structure cannot be planned against, and failing closed is
    the only honest answer for a write.
    """
    authority = await load_product_structure_authority(
        session,
        organization_id=organization_id,
        project_id=project_id,
    )
    snapshot = await load_structure_state(
        session, organization_id=organization_id, project_id=project_id
    )
    if authority is None or snapshot is None or snapshot.state is None:
        raise ProductStructureExecutorError("PRODUCT_STRUCTURE_UNAVAILABLE", status=503)
    if (
        snapshot_ineligibility(snapshot, normalized_only=authority.normalized_only)
        is not None
    ):
        raise ProductStructureExecutorError("PRODUCT_STRUCTURE_UNAVAILABLE", status=503)
    return snapshot.state, authority.structure_epoch, authority.normalized_only


async def preview_operation(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    items: tuple[OperationItem, ...],
    preloaded: tuple[StructureState, int, bool] | None = None,
) -> tuple[OperationPlan, int]:
    """Plan without reserving anything. The caller projects authorization.

    `preloaded` lets a caller that already holds the kernel snapshot (the
    preview service also validates occurrence context and splits impact on
    it) plan without loading the state a second time.
    """
    state, epoch, normalized_only = (
        preloaded
        if preloaded is not None
        else await load_plannable_state(
            session, organization_id=organization_id, project_id=project_id
        )
    )
    validation = build_graph(state)
    if validation.graph is None:
        raise ProductStructureExecutorError("PRODUCT_STRUCTURE_UNAVAILABLE", status=503)
    plan = plan_operation(
        state,
        validation.graph,
        items=items,
        captured_epoch=epoch,
    )
    return plan, epoch


async def _replay_or_reserve(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    actor_user_id: UUID,
    idempotency_key: str,
    fingerprint: str,
) -> ProductStructureOperation | None:
    """The stored operation for this identity, or None when it is fresh.

    A stored operation with a different fingerprint is a conflict: the
    caller reused an identity for different intent.
    """
    existing = (
        await session.execute(
            select(ProductStructureOperation).where(
                ProductStructureOperation.org_id == organization_id,
                ProductStructureOperation.project_id == project_id,
                ProductStructureOperation.actor_user_id == actor_user_id,
                ProductStructureOperation.idempotency_key == idempotency_key,
            )
        )
    ).scalar_one_or_none()
    if existing is None:
        return None
    if existing.intent_fingerprint != fingerprint:
        raise ProductStructureExecutorError("IDEMPOTENCY_CONFLICT")
    return existing


async def removal_counts(
    session: AsyncSession, *, organization_id: UUID, removal: PlannedRemoval
) -> RemovalCounts:
    """The five numbers a remove confirm shows (R143, R243); drafts and asks
    are read now, the rest comes from the plan."""
    drafts, asks = await removal_draft_counts(
        session, organization_id=organization_id, part_ids=removal.removed_part_ids
    )
    return RemovalCounts(
        is_last_place=removal.is_last_place,
        children_deleted=len(removal.deleted_part_ids),
        children_kept=len(removal.kept_part_ids),
        drafts=drafts,
        open_asks=asks,
    )


def removal_details(usage_id: UUID, counts: RemovalCounts) -> dict[str, Any]:
    return {
        "usage_id": str(usage_id),
        "is_last_place": counts.is_last_place,
        "children_deleted": counts.children_deleted,
        "children_kept": counts.children_kept,
        "drafts": counts.drafts,
        "open_asks": counts.open_asks,
    }


async def _has_live_place(
    session: AsyncSession, *, organization_id: UUID, part_id: UUID
) -> bool:
    return (
        await session.execute(
            select(AssemblyUsage.id)
            .where(
                AssemblyUsage.org_id == organization_id,
                AssemblyUsage.child_part_id == part_id,
                AssemblyUsage.retired_at.is_(None),
            )
            .limit(1)
        )
    ).scalar_one_or_none() is not None


async def _apply_operation(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    actor_user_id: UUID,
    command_kind: str,
    items: tuple[OperationItem, ...],
    idempotency_key: str,
    plan: OperationPlan,
    state: StructureState,
    epoch: int,
    operation_id: UUID,
    expected_removals: Mapping[UUID, RemovalCounts],
    node_removal: NodeRemovalDrafts,
) -> dict[str, Any]:
    """The one atomic apply-and-complete core: apply every usage mutation,
    bump the epoch once and insert the terminal envelope. No revision is
    touched (rebuild principle 1).
    """
    now = datetime.now(UTC)
    try:
        authority = await load_product_structure_authority(
            session,
            organization_id=organization_id,
            project_id=project_id,
            lock=True,
        )
        if authority is None:
            raise ProductStructureAuthorityError("product_structure_root_missing")
        normalized_only = authority.normalized_only
        if not normalized_only and requires_normalized_authority(state, plan):
            await latch_normalized_authority(
                session,
                organization_id=organization_id,
                project_id=project_id,
                operation_id=operation_id,
                latched_at=now,
            )
            normalized_only = True
    except ProductStructureAuthorityError as exc:
        raise ProductStructureExecutorError(
            "PRODUCT_STRUCTURE_UNAVAILABLE", status=503
        ) from exc
    # Deterministic row locks: every definition the operation touches, in
    # UUID order, then the touched usages.
    touched_parts = sorted(
        {
            *(
                mutation.child_part_id
                for mutation in plan.mutations
                if mutation.child_part_id is not None
            ),
            *(
                mutation.parent_part_id
                for mutation in plan.mutations
                if mutation.parent_part_id is not None
            ),
            *(entry.parent_part_id for entry in plan.affected_parents),
        },
        key=str,
    )
    locked_parts = {
        part.id: part
        for part in (
            await session.execute(
                select(Part)
                .where(
                    Part.org_id == organization_id,
                    Part.project_id == project_id,
                    Part.id.in_(touched_parts),
                )
                .order_by(Part.id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).scalars()
    }
    touched_usages = sorted(
        {
            mutation.usage_id
            for mutation in plan.mutations
            if mutation.usage_id is not None
        },
        key=str,
    )
    locked_usages = {
        usage.id: usage
        for usage in (
            await session.execute(
                select(AssemblyUsage)
                .where(
                    AssemblyUsage.org_id == organization_id,
                    AssemblyUsage.project_id == project_id,
                    AssemblyUsage.id.in_(touched_usages),
                )
                .order_by(AssemblyUsage.id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).scalars()
    }

    # A place shows a released revision of its node, or follows the latest
    # (R249, R252); the foreign key already ties the pin to the node.
    pins = [
        (
            UUID(str(mutation.payload["pinned_release_node_id"])),
            _required_mutation_id(mutation.child_part_id),
        )
        for mutation in plan.mutations
        if mutation.kind in {"place", "pin"}
        and mutation.payload.get("pinned_release_node_id") is not None
    ]
    if await invalid_pins(session, organization_id=organization_id, pins=pins):
        raise ProductStructureExecutorError("PIN_NOT_A_RELEASE", status=422)

    # The last-place remove (R76, R112, R243): every part row it touches is
    # locked above in id order, the plan was made under the project lock, and
    # the drafts and asks are counted now. A confirm that showed other numbers,
    # or none at a last place, is refused with the numbers as they stand.
    for removal in plan.removals:
        actual = await removal_counts(
            session, organization_id=organization_id, removal=removal
        )
        expected = expected_removals.get(removal.usage_id)
        if expected != actual and (removal.is_last_place or expected is not None):
            raise ProductStructureExecutorError(
                "stale_target", details=removal_details(removal.usage_id, actual)
            )

    affected_usage_ids: list[UUID] = []
    affected_definition_ids: list[UUID] = []

    for mutation in plan.mutations:
        if mutation.kind == "create_definition":
            payload = mutation.payload
            definition_id = _required_mutation_id(mutation.child_part_id)
            try:
                created = await create_definition_baseline(
                    session,
                    organization_id=organization_id,
                    project_id=project_id,
                    actor_user_id=actor_user_id,
                    definition_id=definition_id,
                    name=str(payload["name"]),
                    kind=_definition_kind(payload),
                    file_ids=(
                        UUID(str(file_id))
                        for file_id in _payload_sequence(payload, "file_ids")
                    ),
                    starting_revision=int(payload.get("starting_revision") or 1),
                    related_files=tuple(
                        NewRelatedFile(
                            file_version_id=UUID(str(row["file_version_id"])),
                            classification=str(row["classification"]),
                        )
                        for row in (
                            _payload_sequence(payload, "related") if payload.get("related") else ()
                        )
                    ),
                    operation_id=operation_id,
                    now=now,
                )
            except PartMembershipRepositoryError as exc:
                raise ProductStructureExecutorError(
                    exc.code, details=exc.details or None
                ) from exc
            part = created.part
            part_number = str(payload.get("part_number") or "").strip()
            if part_number:
                try:
                    part.part_number = await claim_part_number(
                        session, part=part, part_number=part_number
                    )
                except PartRevisionSnapshotError as exc:
                    raise ProductStructureExecutorError("part_number_taken") from exc
                await session.flush()
            locked_parts[part.id] = part
            affected_definition_ids.append(part.id)
            continue

        if mutation.kind == "place":
            payload = mutation.payload
            usage_id = _required_mutation_id(mutation.usage_id)
            parent_part_id = _required_mutation_id(mutation.parent_part_id)
            child_part_id = _required_mutation_id(mutation.child_part_id)
            session.add(
                AssemblyUsage(
                    id=usage_id,
                    org_id=organization_id,
                    project_id=project_id,
                    parent_assembly_part_id=parent_part_id,
                    child_part_id=child_part_id,
                    occurrence_name=payload.get("occurrence_name"),
                    reference_designator=payload.get("reference_designator"),
                    local_transform=_payload_transform(payload),
                    # The planner assigns every place's order (explicit or
                    # per-parent append) — no executor-side fallback, which
                    # is the shape that produced the original collision.
                    sort_order=_payload_int(payload, "sort_order"),
                    pinned_release_node_id=(
                        UUID(str(payload["pinned_release_node_id"]))
                        if payload.get("pinned_release_node_id") is not None
                        else None
                    ),
                    created_by=actor_user_id,
                    created_at=now,
                    updated_at=now,
                )
            )
            if not normalized_only:
                child = locked_parts[child_part_id]
                child.parent_part_id = parent_part_id
                child.updated_at = now
            affected_usage_ids.append(usage_id)
            await session.flush()
            continue

        if mutation.kind == "move":
            usage_id = _required_mutation_id(mutation.usage_id)
            parent_part_id = _required_mutation_id(mutation.parent_part_id)
            usage = locked_usages[usage_id]
            usage.parent_assembly_part_id = parent_part_id
            usage.row_version = usage.row_version + 1
            usage.updated_at = now
            if not normalized_only:
                child = locked_parts[usage.child_part_id]
                child.parent_part_id = parent_part_id
                child.updated_at = now
            affected_usage_ids.append(usage_id)
            await session.flush()
            continue

        if mutation.kind == "pin":
            usage_id = _required_mutation_id(mutation.usage_id)
            usage = locked_usages[usage_id]
            pinned = mutation.payload.get("pinned_release_node_id")
            usage.pinned_release_node_id = UUID(str(pinned)) if pinned is not None else None
            usage.row_version = usage.row_version + 1
            usage.updated_at = now
            affected_usage_ids.append(usage_id)
            await session.flush()
            continue

        if mutation.kind == "remove":
            usage_id = _required_mutation_id(mutation.usage_id)
            usage = locked_usages[usage_id]
            usage.retired_at = now
            usage.retired_by = actor_user_id
            usage.row_version = usage.row_version + 1
            usage.updated_at = now
            await session.flush()
            # The legacy parent goes with the child's last live place only: a
            # last-place remove also retires the places of children kept
            # where they are used elsewhere.
            if not normalized_only and not await _has_live_place(
                session, organization_id=organization_id, part_id=usage.child_part_id
            ):
                child = locked_parts[usage.child_part_id]
                child.parent_part_id = None
                child.updated_at = now
            affected_usage_ids.append(usage_id)
            await session.flush()
            continue

        if mutation.kind == "tombstone":
            # Its places are retired above; its files stay (R159).
            part = locked_parts[_required_mutation_id(mutation.child_part_id)]
            part.deleted_at = now
            part.deleted_by = actor_user_id
            part.updated_at = now
            affected_definition_ids.append(part.id)
            await session.flush()
            continue

    for removal in plan.removals:
        if not removal.is_last_place:
            continue
        gone = removal.removed_part_ids
        await archive_node_threads(
            session,
            organization_id=organization_id,
            project_id=project_id,
            part_ids=gone,
            actor_user_id=actor_user_id,
            operation_id=operation_id,
            now=now,
        )
        for request_id in await pending_ask_ids(
            session, organization_id=organization_id, part_ids=gone
        ):
            await node_removal.withdraw_request(
                session,
                organization_id=organization_id,
                request_id=request_id,
                by=actor_user_id,
                reason=REMOVAL_REASON,
                now=now,
                operation_id=operation_id,
            )
        for draft_id in await live_draft_ids(
            session, organization_id=organization_id, part_ids=gone
        ):
            await node_removal.delete_draft(
                session,
                organization_id=organization_id,
                draft_id=draft_id,
                by=actor_user_id,
                reason=REMOVAL_REASON,
                now=now,
                operation_id=operation_id,
            )

    # No revision is minted: a structure edit never touches a revision
    # (rebuild principle 1). Every committed operation advances the epoch once.
    await bump_structure_epoch(
        session, organization_id=organization_id, project_id=project_id
    )
    after_epoch = await read_structure_epoch(
        session, organization_id=organization_id, project_id=project_id
    )

    result_payload = {
        "operation_id": str(operation_id),
        "state": "completed",
        "before_epoch": epoch,
        "after_epoch": after_epoch,
        "items": canonical_items(items),
        "focus_target": _operation_focus_target(state, items),
    }
    result_payload["affected_definition_ids"] = [
        str(value) for value in dict.fromkeys(affected_definition_ids)
    ]
    result_payload["affected_usage_ids"] = [
        str(value) for value in dict.fromkeys(affected_usage_ids)
    ]
    result_payload["affected_parent_ids"] = [
        str(entry.parent_part_id) for entry in plan.affected_parents
    ]

    operation = ProductStructureOperation(
        id=operation_id,
        org_id=organization_id,
        project_id=project_id,
        actor_user_id=actor_user_id,
        command_kind=command_kind,
        idempotency_key=idempotency_key,
        intent_fingerprint=intent_fingerprint(items),
        captured_epoch=epoch,
        captured_flow_mode="direct",
        state="completed",
        result=result_payload,
        created_at=now,
        updated_at=now,
        completed_at=now,
    )
    session.add(operation)
    await session.flush()
    for position, item in enumerate(items):
        session.add(
            ProductStructureOperationItem(
                operation_id=operation.id,
                position=position,
                org_id=organization_id,
                project_id=project_id,
                item_kind=item.kind,
                payload=canonical_items((item,))[0],
                created_at=now,
            )
        )
    await session.flush()

    kind, usage_id = _event_target(items)
    await emit_product_structure_changed(
        session,
        org_id=organization_id,
        project_id=project_id,
        actor_user_id=actor_user_id,
        operation_id=operation.id,
        receipt_identity=str(operation.id),
        kind=kind,
        usage_id=usage_id,
    )

    return dict(result_payload)


async def execute_direct_operation(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    actor_user_id: UUID,
    command_kind: str,
    items: tuple[OperationItem, ...],
    idempotency_key: str,
    captured_token_matches: Any,
    plan_fingerprint: str,
    authorize_plan: Any = None,
    expected_removals: Mapping[UUID, RemovalCounts] | None = None,
    node_removal: NodeRemovalDrafts | None = None,
    operation_id: UUID | None = None,
) -> dict[str, Any]:
    """Re-plan, reauthorize, and atomically apply one direct-v1 command.

    `expected_removals` are the counts each remove's confirm showed, by usage.
    The operation is named by the caller's `operation_id`, else a new one.
    """

    await _lock_project(session, project_id)
    fingerprint = intent_fingerprint(items)
    stored = await _replay_or_reserve(
        session,
        organization_id=organization_id,
        project_id=project_id,
        actor_user_id=actor_user_id,
        idempotency_key=idempotency_key,
        fingerprint=fingerprint,
    )
    if stored is not None:
        if stored.state == "completed" and stored.result is not None:
            return dict(stored.result)
        raise ProductStructureExecutorError("IDEMPOTENCY_CONFLICT")

    state, epoch, normalized_only = await load_plannable_state(
        session,
        organization_id=organization_id,
        project_id=project_id,
    )
    validation = build_graph(state)
    if validation.graph is None:
        raise ProductStructureExecutorError(
            "PRODUCT_STRUCTURE_UNAVAILABLE", status=503
        )
    plan = plan_operation(
        state,
        validation.graph,
        items=items,
        captured_epoch=epoch,
    )
    if authorize_plan is not None and not await authorize_plan(
        session, state, normalized_only, plan
    ):
        raise ProductStructureExecutorError("AUTHORIZATION_LOST", status=403)
    if not captured_token_matches(epoch):
        raise ProductStructureExecutorError("STALE_STRUCTURE")
    if plan.fingerprint != plan_fingerprint:
        raise ProductStructureExecutorError("PLAN_FINGERPRINT_MISMATCH")
    if plan.blockers:
        raise ProductStructureExecutorError(plan.blockers[0].code)
    return await _apply_operation(
        session,
        organization_id=organization_id,
        project_id=project_id,
        actor_user_id=actor_user_id,
        command_kind=command_kind,
        items=items,
        idempotency_key=idempotency_key,
        plan=plan,
        state=state,
        epoch=epoch,
        operation_id=operation_id or uuid4(),
        expected_removals=expected_removals or {},
        node_removal=node_removal or node_removal_drafts(),
    )


async def replay_existing_structure_operation(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    actor_user_id: UUID,
    items: tuple[OperationItem, ...],
    idempotency_key: str,
) -> dict[str, Any] | None:
    """Replay one exact stored command, or None when the identity is fresh."""

    await _lock_project(session, project_id)
    stored = await _replay_or_reserve(
        session,
        organization_id=organization_id,
        project_id=project_id,
        actor_user_id=actor_user_id,
        idempotency_key=idempotency_key,
        fingerprint=intent_fingerprint(items),
    )
    if stored is None:
        return None
    if stored.state == "completed" and stored.result is not None:
        return dict(stored.result)
    raise ProductStructureExecutorError("IDEMPOTENCY_CONFLICT")
