from __future__ import annotations

from app.repositories.guest_node_scope import guest_scope
from app.services import guest_parts
from app.services.guest_content_scope import scope_file_version_policy

import base64
import hashlib
import json
import re
from asyncio import to_thread
from functools import partial
from datetime import UTC, datetime, timedelta
from collections.abc import Collection
from typing import Any
from uuid import NAMESPACE_URL, UUID, uuid5, uuid4

from sqlalchemy import select
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from pydantic import ValidationError

from app.api.contracts import VersionedApiError
from app.services.cad_viewer_settings_events import append_cad_viewer_settings_changed
from app.schemas.cad_viewer_preferences import CadViewerFileSettingsPatch
from app.auth import InteractiveUserPrincipal
from app.authorization.engine import AffiliationKind
from app.authorization.registry import DEFAULT_POLICY_REGISTRY, PolicyRegistry
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.operations.part_fileset import part_file_role_or_none
from app.repositories.command_receipts import store_receipt
from app.repositories.files import FileRepository
from app.repositories.part_checkins import PartRevisionSnapshotError, claim_part_number
from app.repositories.organization_project import OrganizationProjectRepository
from app.core.config import get_settings
from app.models.files import AssemblyUsage, FileVersion, Node, Part, ProjectFile
from app.services.product_structure.compatibility import compatibility_parent_by_child
from app.repositories.product_structure_lock import lock_product_structure_project
from app.repositories.product_structure_epoch import bump_structure_epoch, read_structure_epoch
from app.schemas.placement_quantity import EditPartPlacementCommand, EditPartPlacementResult
from app.schemas.structure_captures import ReleaseStructureSnapshotProjection
from app.repositories.structure_captures import load_capture, snapshot_states
from app.repositories.product_structure_kernel import (
    load_structure_state,
    snapshot_ineligibility,
)
from app.services.product_structure.authority import (
    load_product_structure_authority,
    project_structure_state,
)
from app.services.product_structure.catalog import (
    authorized_definition_summary,
    definition_usage_summaries,
    normalized_visible_definition_ids,
    operation_targets_are_visible,
)
from app.schemas.product_structure import (
    ProductStructureProjection,
    WhereUsedProjection,
)
from app.services.product_structure.graph import (
    build_graph,
    enumerate_occurrence_paths,
)
from app.services.product_structure.types import StructureState, UsageRecord
from app.repositories.node_removal import invalid_pins
from app.repositories.node_state import (
    node_revision_states,
    NO_FILES,
    NO_OPEN_ISSUES,
    OpenIssueCounts,
    RevisionFiles,
    open_issue_counts,
    revision_files,
    revision_numbers,
)
from app.repositories.product_structure_executor import (
    ProductStructureExecutorError,
    execute_direct_operation,
    load_plannable_state,
    preview_operation,
    removal_counts,
    removal_details,
    replay_existing_structure_operation,
)
from app.models.files import (
    ProductStructureOperation,
    ProductStructureOperationItem,
)
from app.schemas.product_structure import (
    CreateDefinitionItemBody,
    OperationExecuteCommand,
    OperationPreviewCommand,
    RelatedFileItemBody,
    PlaceItemBody,
    OperationPreviewProjection,
    OperationResultProjection,
)
from app.services.product_structure.graph import validate_anchor_path
from app.services.product_structure.impact import (
    ancestor_definitions,
    definition_impact,
)
from app.services.product_structure.intent import (
    RETIRED_ITEM_KINDS,
    CreateDefinitionItem,
    DefinitionSourceProvenance,
    MoveItem,
    PinItem,
    PlaceItem,
    RelatedFileIntent,
    RemoveItem,
    UsageSourceProvenance,
    OperationPlan,
    item_from_payload,
)
from app.services.product_structure.removal import (
    NodeRemovalDrafts,
    RemovalCounts,
    node_removal_drafts,
)
from app.services.product_structure_events import emit_product_structure_changed
from app.services.product_structure_version import matches_structure_version
from app.services.product_structure_version import encode_structure_version
from app.repositories.drafts import DraftRepositoryError, node_draft_summaries
from app.repositories.part_membership import PartMembershipRepositoryError
from app.repositories.versions import PartLockRepositoryError, VersionRepository
from app.schemas.parts import (
    CreateNodeCommand,
    FileVersionPartContextsProjection,
    NodeFileBody,
    NodeProjection,
    UpdatePartCommand,
    PartPage,
    PartProjection,
    PartTree,
    PartSummaryProjection,
)
from app.schemas.versions import (
    FilePage,
    FileVersionDownloadProjection,
    FileVersionPage,
    SaveViewerPreferencesCommand,
    VersionDisplayProjection,
    ViewerPreferences,
)
from app.services.drafts import draft_refusal
from app.services.review_catalog import RepositoryReviewService
from app.services.supabase_storage import SupabaseStorageService


_INTENT_KEY = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")

def _intent_items(bodies: list[Any]) -> tuple[Any, ...]:
    """Map strict request bodies to the planner's typed intent items."""
    items: list[Any] = []
    for body in bodies:
        if body.kind == "create_definition":
            items.append(
                CreateDefinitionItem(
                    kind="create_definition",
                    name=body.name,
                    definition_kind=body.definition_kind,
                    definition_id=body.definition_id,
                    part_number=(body.part_number or "").strip() or None,
                    file_ids=tuple(body.file_ids),
                    starting_revision=body.starting_revision,
                    related=tuple(
                        RelatedFileIntent(
                            file_version_id=row.file_version_id,
                            classification=row.classification,
                        )
                        for row in body.related
                    ),
                    provenance=(
                        DefinitionSourceProvenance(
                            source_kind=body.provenance.source_kind,
                            source_file_version_id=(
                                body.provenance.source_file_version_id
                            ),
                            source_manifest_version=(
                                body.provenance.source_manifest_version
                            ),
                            external_definition_key=(
                                body.provenance.external_definition_key
                            ),
                        )
                        if body.provenance is not None
                        else None
                    ),
                )
            )
        elif body.kind == "place":
            items.append(
                PlaceItem(
                    kind="place",
                    parent_part_id=body.parent_part_id,
                    child_part_id=body.child_part_id,
                    usage_id=body.usage_id,
                    occurrence_name=body.occurrence_name,
                    reference_designator=body.reference_designator,
                    local_transform=(
                        tuple(body.local_transform)
                        if body.local_transform is not None
                        else None
                    ),
                    sort_order=body.sort_order,
                    provenance=(
                        UsageSourceProvenance(
                            source_kind=body.provenance.source_kind,
                            source_file_version_id=(
                                body.provenance.source_file_version_id
                            ),
                            source_manifest_version=(
                                body.provenance.source_manifest_version
                            ),
                            external_usage_key=(body.provenance.external_usage_key),
                            external_occurrence_path=tuple(
                                body.provenance.external_occurrence_path
                            ),
                        )
                        if body.provenance is not None
                        else None
                    ),
                    pinned_release_node_id=body.pinned_release_node_id,
                )
            )
        elif body.kind == "pin":
            items.append(
                PinItem(
                    kind="pin",
                    usage_id=body.usage_id,
                    expected_row_version=body.expected_row_version,
                    pinned_release_node_id=body.pinned_release_node_id,
                )
            )
        elif body.kind == "move":
            items.append(
                MoveItem(
                    kind="move",
                    usage_id=body.usage_id,
                    destination_parent_part_id=body.destination_parent_part_id,
                    expected_row_version=body.expected_row_version,
                )
            )
        elif body.kind == "remove":
            items.append(
                RemoveItem(
                    kind="remove",
                    usage_id=body.usage_id,
                    expected_row_version=body.expected_row_version,
                )
            )
        else:  # pragma: no cover - the discriminated union already refuses
            raise VersionedApiError(
                422, "UNSUPPORTED_ITEM", "Unsupported operation item kind."
            )
    return tuple(items)


def _executor_error(error: ProductStructureExecutorError) -> VersionedApiError:
    if error.code == "file_grouped":
        # A node created with a file another node holds: one code on every
        # path (contract section 6), as the Revision 1 put answers.
        return VersionedApiError(
            409,
            "FILE_GROUPED",
            "This file already belongs to another node.",
            details=error.details,
        )
    if error.code == "related_file_repeated":
        # One row per file version, whichever door named it (R336).
        return VersionedApiError(
            422,
            "validation_error",
            "Each related file is added once.",
            details=error.details,
        )
    if error.code == "related_file_blocked":
        # The same line the Related route answers (R336): one gate, one
        # sentence, whichever door the file came through.
        return VersionedApiError(
            422,
            "validation_error",
            "That file type can't be added.",
            details=error.details,
        )
    message = {
        "DIRECT_EXECUTION_CONTRACT_REQUIRED": (
            "Refresh this page and try the Product Structure change again."
        ),
        "part_number_taken": "That part number is already used in this project.",
        "stale_target": "What this removes changed. Check the numbers and remove again.",
        "PIN_NOT_A_RELEASE": "A place can show only a released revision of its node.",
    }.get(error.code, "The Product Structure operation was refused.")
    return VersionedApiError(
        error.status,
        error.code,
        message,
        details=error.details,
    )


def _direct_usage_effect_count(plan: OperationPlan, *, parent_part_id: UUID) -> int:
    """Count usage rows this plan changes in one Assembly definition."""
    count = 0
    for mutation in plan.mutations:
        touched = mutation.parent_part_id == parent_part_id
        if mutation.kind == "move":
            touched = touched or (
                mutation.payload.get("from_parent_part_id") == str(parent_part_id)
            )
        if touched and mutation.usage_id is not None:
            count += 1
    return count


def _anchor_definition_ids(
    graph: Any, occurrence_context: tuple[UUID, ...]
) -> tuple[UUID, ...]:
    """Definitions traversed by one already-validated occurrence path."""
    result = [graph.root_part_id]
    for usage_id in occurrence_context:
        usage = graph.usages[usage_id]
        result.append(usage.child_part_id)
    return tuple(result)


def _planned_assembly_impacts(
    *,
    state: StructureState,
    plan: OperationPlan,
    visible_definition_ids: set[UUID],
    occurrence_context: tuple[UUID, ...] | None,
) -> tuple[list[dict[str, object]], str]:
    """Authorized post-state occurrence impact for every changed Assembly.

    Aggregate reach is withheld whenever the visibility-filtered graph has a
    different count from the complete graph.  Direct mutation counts remain
    safe because they describe the caller's own submitted plan.
    """
    current_validation = build_graph(state)
    post_state = project_structure_state(state, plan)
    complete_validation = build_graph(post_state)
    if current_validation.graph is None or complete_validation.graph is None:
        return [], "withheld"

    created_ids = {
        mutation.child_part_id
        for mutation in plan.mutations
        if mutation.kind == "create_definition" and mutation.child_part_id is not None
    }
    authorized_ids = visible_definition_ids | created_ids
    visible_state = StructureState(
        root_part_id=post_state.root_part_id,
        definitions=tuple(
            definition
            for definition in post_state.definitions
            if definition.part_id in authorized_ids
        ),
        usages=tuple(
            usage
            for usage in post_state.usages
            if usage.parent_assembly_part_id in authorized_ids
            and usage.child_part_id in authorized_ids
        ),
        pins_by_release={},
    )
    visible_validation = build_graph(visible_state)
    if visible_validation.graph is None:
        return [], "withheld"

    anchor_definitions: set[UUID] = set()
    anchor_is_authorized = True
    if occurrence_context is not None:
        anchor_definitions = set(
            _anchor_definition_ids(current_validation.graph, occurrence_context)
        )
        anchor_is_authorized = anchor_definitions.issubset(visible_definition_ids)

    impacts: list[dict[str, object]] = []
    withheld = False
    for affected in plan.affected_parents:
        parent_id = affected.parent_part_id
        if (
            parent_id not in authorized_ids
            or parent_id not in complete_validation.graph.definitions
            or parent_id not in visible_validation.graph.definitions
        ):
            withheld = True
            continue
        complete = definition_impact(complete_validation.graph, part_id=parent_id)
        visible = definition_impact(visible_validation.graph, part_id=parent_id)
        counts_visible = (
            complete.expanded_occurrence_count == visible.expanded_occurrence_count
        )
        if not counts_visible:
            withheld = True
        expanded_count = complete.expanded_occurrence_count if counts_visible else None
        outside_count: int | None = None
        if occurrence_context is not None:
            if counts_visible and anchor_is_authorized:
                outside_count = complete.expanded_occurrence_count
                if parent_id in anchor_definitions:
                    outside_count = max(outside_count - 1, 0)
            else:
                withheld = True
        impacts.append(
            {
                "parent_part_id": parent_id,
                "direct_usage_effect_count": _direct_usage_effect_count(
                    plan, parent_part_id=parent_id
                ),
                "expanded_occurrence_count": expanded_count,
                "outside_branch_occurrence_count": outside_count,
            }
        )
    return impacts, "withheld" if withheld else "none"


_MAX_FOCUS_CHOICES = 100


def _focus_for_definition(
    graph: Any,
    *,
    part_id: UUID,
    zero_kind: str,
) -> dict[str, object]:
    if part_id not in graph.definitions:
        return {"kind": "refetch"}
    enumeration = enumerate_occurrence_paths(
        graph, part_id, limit=_MAX_FOCUS_CHOICES + 1
    )
    if enumeration.exact_total == 0:
        return {"kind": zero_kind, "part_id": part_id}
    if enumeration.exact_total == 1:
        return {
            "kind": "occurrence",
            "part_id": part_id,
            "occurrence_path": list(enumeration.paths[0]),
        }
    if enumeration.truncated:
        return {"kind": "refetch"}
    return {
        "kind": "occurrence_choices",
        "part_id": part_id,
        "occurrence_paths": [list(path) for path in enumeration.paths],
    }


def _focus_for_usage(graph: Any, *, usage_id: UUID) -> dict[str, object]:
    usage = graph.usages.get(usage_id)
    if usage is None or usage.retired:
        return {"kind": "refetch"}
    parent_paths = enumerate_occurrence_paths(
        graph,
        usage.parent_assembly_part_id,
        limit=_MAX_FOCUS_CHOICES + 1,
    )
    if parent_paths.exact_total == 0:
        return {
            "kind": "catalog",
            "part_id": usage.child_part_id,
        }
    if parent_paths.exact_total == 1:
        path = (*parent_paths.paths[0], usage_id)
        return {
            "kind": "occurrence",
            "part_id": usage.child_part_id,
            "usage_id": usage_id,
            "occurrence_path": list(path),
        }
    if parent_paths.truncated:
        return {"kind": "refetch"}
    return {
        "kind": "occurrence_choices",
        "part_id": usage.child_part_id,
        "usage_id": usage_id,
        "occurrence_paths": [[*path, usage_id] for path in parent_paths.paths],
    }


def _resolve_operation_focus(
    graph: Any,
    *,
    items: tuple[Any, ...] | None,
    origin_occurrence_path: tuple[UUID, ...] | None = None,
    pre_state: StructureState | None = None,
    focus_target: dict[str, Any] | None = None,
) -> dict[str, object]:
    """Resolve focus by occurrence cardinality; never choose a parent row."""
    if origin_occurrence_path:
        final_usage = graph.usages.get(origin_occurrence_path[-1])
        if final_usage is not None and validate_anchor_path(
            graph,
            anchor=origin_occurrence_path,
            target_part_id=final_usage.child_part_id,
        ):
            return {
                "kind": "preserve_origin",
                "part_id": final_usage.child_part_id,
                "usage_id": final_usage.usage_id,
                "occurrence_path": list(origin_occurrence_path),
            }
        last_item = items[-1] if items else None
        if isinstance(last_item, RemoveItem) and pre_state is not None:
            removed_usage = next(
                (
                    usage
                    for usage in pre_state.usages
                    if usage.usage_id == last_item.usage_id
                ),
                None,
            )
            parent_path = origin_occurrence_path[:-1]
            if (
                removed_usage is not None
                and origin_occurrence_path[-1] == removed_usage.usage_id
            ):
                if (
                    not parent_path
                    and removed_usage.parent_assembly_part_id == graph.root_part_id
                ):
                    return {
                        "kind": "occurrence",
                        "part_id": graph.root_part_id,
                        "occurrence_path": [],
                    }
                parent_usage = (
                    graph.usages.get(parent_path[-1]) if parent_path else None
                )
                if parent_usage is not None and validate_anchor_path(
                    graph,
                    anchor=parent_path,
                    target_part_id=removed_usage.parent_assembly_part_id,
                ):
                    return {
                        "kind": "preserve_origin",
                        "part_id": removed_usage.parent_assembly_part_id,
                        "usage_id": parent_usage.usage_id,
                        "occurrence_path": list(parent_path),
                    }
    if focus_target is not None:
        target_kind = focus_target.get("kind")
        if target_kind == "usage" and focus_target.get("usage_id"):
            return _focus_for_usage(graph, usage_id=UUID(str(focus_target["usage_id"])))
        if target_kind == "parent" and focus_target.get("part_id"):
            return _focus_for_definition(
                graph,
                part_id=UUID(str(focus_target["part_id"])),
                zero_kind="parent",
            )
        if target_kind == "catalog" and focus_target.get("part_id"):
            part_id = UUID(str(focus_target["part_id"]))
            return (
                {"kind": "catalog", "part_id": part_id}
                if part_id in graph.definitions
                else {"kind": "refetch"}
            )
    if not items:
        return {"kind": "refetch"}
    last = items[-1]
    if isinstance(last, PlaceItem):
        return _focus_for_usage(graph, usage_id=last.usage_id)
    if isinstance(last, (PinItem, MoveItem)):
        return _focus_for_usage(graph, usage_id=last.usage_id)
    if isinstance(last, RemoveItem):
        parent_id = next(
            (
                usage.parent_assembly_part_id
                for usage in (pre_state.usages if pre_state else ())
                if usage.usage_id == last.usage_id
            ),
            None,
        )
        if parent_id is None:
            return {"kind": "refetch"}
        return _focus_for_definition(graph, part_id=parent_id, zero_kind="parent")
    if isinstance(last, CreateDefinitionItem):
        return {"kind": "catalog", "part_id": last.definition_id}
    return {"kind": "refetch"}


def _authorized_structure_graph(
    state: StructureState, visible_definition_ids: set[UUID]
) -> Any | None:
    filtered = StructureState(
        root_part_id=state.root_part_id,
        definitions=tuple(
            definition
            for definition in state.definitions
            if definition.part_id in visible_definition_ids
        ),
        usages=tuple(
            usage
            for usage in state.usages
            if usage.parent_assembly_part_id in visible_definition_ids
            and usage.child_part_id in visible_definition_ids
        ),
        pins_by_release={},
    )
    return build_graph(filtered).graph


def _authorized_operation_result(
    result: dict[str, Any],
    *,
    state: StructureState,
    visible_definition_ids: set[UUID],
) -> dict[str, Any]:
    """Filter every stored identity before returning or resolving focus."""
    safe = dict(result)
    usage_endpoints = {
        str(usage.usage_id): (
            usage.parent_assembly_part_id,
            usage.child_part_id,
        )
        for usage in state.usages
        if not usage.retired
    }
    safe["affected_definition_ids"] = [
        value
        for value in result.get("affected_definition_ids", [])
        if UUID(str(value)) in visible_definition_ids
    ]
    safe["affected_parent_ids"] = [
        value
        for value in result.get("affected_parent_ids", [])
        if UUID(str(value)) in visible_definition_ids
    ]
    safe["affected_usage_ids"] = [
        value
        for value in result.get("affected_usage_ids", [])
        if (
            (endpoints := usage_endpoints.get(str(value))) is not None
            and endpoints[0] in visible_definition_ids
            and endpoints[1] in visible_definition_ids
        )
    ]
    return safe


def _operation_result_projection(
    result: dict[str, Any],
    *,
    settings: Any,
    organization_id: UUID,
    project_id: UUID,
    principal_user_id: UUID,
    focus: dict[str, object] | None = None,
) -> OperationResultProjection:
    """Shape one stored executor result and caller-scoped after-version."""
    state = str(result.get("state"))
    payload: dict[str, Any] = {
        "operation_id": result["operation_id"],
        "state": state,
        "error_code": result.get("error_code"),
    }
    if state == "completed":
        after_epoch = result.get("after_epoch")
        # Silent omission, not a 503: the mutation is already committed, and
        # refusing to describe it would not un-commit it. A client missing the
        # token simply refetches the tree, which re-issues one (behind the
        # read path's own fail-closed secret guard).
        if after_epoch is not None and settings.event_cursor_secret:
            payload["structure_version"] = encode_structure_version(
                secret=settings.event_cursor_secret,
                organization_id=organization_id,
                project_id=project_id,
                principal_user_id=principal_user_id,
                epoch=int(after_epoch),
            )
        payload["affected_definition_ids"] = result.get("affected_definition_ids", [])
        payload["affected_usage_ids"] = result.get("affected_usage_ids", [])
        payload["affected_parent_ids"] = result.get("affected_parent_ids", [])
        payload["focus"] = focus or {"kind": "refetch"}
    return OperationResultProjection.model_validate(payload)


async def _require_visible_definition_files(
    session: AsyncSession,
    *,
    files: FileRepository,
    principal: InteractiveUserPrincipal,
    policy: Any,
    items: tuple[Any, ...],
) -> None:
    """Refuse a forged create fileset without identifying the bad file.

    `part.edit_members` authorizes changing membership at project scope.  It
    does not turn a file-scoped collaborator's guessed UUID into readable
    content, so normalized create intersects the requested IDs with the same
    entitlement-filtered file catalog used by every Part read.
    """
    requested = {
        file_id
        for item in items
        if isinstance(item, CreateDefinitionItem)
        for file_id in item.file_ids
    }
    if not requested:
        return
    visible = {
        file.id for file in await files.list_visible_files(session, principal, policy)
    }
    if not requested.issubset(visible):
        raise VersionedApiError(
            403,
            "FILE_ASSIGNMENT_FORBIDDEN",
            "One or more requested files cannot be assigned.",
        )


def _require_authorized_operation_targets(
    state: StructureState,
    *,
    items: tuple[Any, ...],
    visible_definition_ids: set[UUID],
) -> None:
    if not operation_targets_are_visible(
        state,
        items=items,
        visible_definition_ids=visible_definition_ids,
    ):
        raise VersionedApiError(
            404,
            "STRUCTURE_TARGET_NOT_FOUND",
            "One or more Product Structure targets were not found.",
        )


def _require_authorized_occurrence_context(
    graph: Any,
    *,
    occurrence_context: list[UUID],
    visible_definition_ids: set[UUID],
) -> None:
    for usage_id in occurrence_context:
        usage = graph.usages.get(usage_id)
        if usage is None or (
            usage.parent_assembly_part_id not in visible_definition_ids
            or usage.child_part_id not in visible_definition_ids
        ):
            raise VersionedApiError(
                404,
                "STRUCTURE_TARGET_NOT_FOUND",
                "One or more Product Structure targets were not found.",
            )


_WHERE_USED_CURSOR = re.compile(r"^psc1:(\d{1,18}):(\d{1,9})$")


def _decode_where_used_cursor(cursor: str, *, current_epoch: int) -> int:
    """The resume offset a prior page issued, bound to the structure epoch.

    The token is a bookmark, not authority: tampering can only yield a 400,
    a 409, or a page the caller could request anyway. The epoch binding is
    correctness — canonical path order is only stable against the same
    structure, so a cursor from before a mutation refuses cleanly instead of
    silently skipping or repeating rows.
    """
    try:
        decoded = base64.urlsafe_b64decode(cursor.encode("ascii")).decode("ascii")
    except (ValueError, UnicodeDecodeError):
        decoded = ""
    matched = _WHERE_USED_CURSOR.fullmatch(decoded)
    if matched is None:
        raise VersionedApiError(
            400, "INVALID_CURSOR", "The cursor is not one this API issued."
        )
    if int(matched.group(1)) != current_epoch:
        raise VersionedApiError(
            409,
            "STALE_STRUCTURE",
            "The structure changed since this page was issued.",
        )
    return int(matched.group(2))


def _encode_where_used_cursor(*, epoch: int, offset: int) -> str:
    return base64.urlsafe_b64encode(f"psc1:{epoch}:{offset}".encode("ascii")).decode(
        "ascii"
    )


async def _validated_occurrence_context(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    occurrence_context: list[UUID],
    graph: Any | None = None,
) -> UUID:
    """The origin usage id of a valid root-to-target anchor path, or a 409.

    Preview and execute share this: a stale or fabricated path must be
    refused identically at both doors, never silently accepted at the second.
    A caller already holding the validated graph passes it to skip the load.
    """
    if graph is None:
        snapshot = await load_structure_state(
            session,
            organization_id=organization_id,
            project_id=project_id,
        )
        if snapshot is not None and snapshot.state is not None:
            graph = build_graph(snapshot.state).graph
    context_valid = False
    anchor_path = tuple(occurrence_context)
    if graph is not None:
        last = graph.usages.get(anchor_path[-1])
        context_valid = last is not None and validate_anchor_path(
            graph,
            anchor=anchor_path,
            target_part_id=last.child_part_id,
        )
    if not context_valid:
        raise VersionedApiError(
            409,
            "STALE_OCCURRENCE_CONTEXT",
            "The supplied occurrence path is not a current "
            "authorized root-to-target path.",
        )
    return anchor_path[-1]


def _validate_intent(idempotency_key: str) -> str:
    candidate = idempotency_key.strip()
    if not _INTENT_KEY.fullmatch(candidate):
        raise VersionedApiError(
            400,
            "INVALID_IDEMPOTENCY_KEY",
            "Idempotency-Key must be 1-128 letters, numbers, dots, colons, underscores, or dashes.",
        )
    return candidate


def _command_fingerprint(
    command: str,
    resource: dict[str, str],
    payload: dict[str, Any],
) -> str:
    canonical = json.dumps(
        {"command": command, "resource": resource, "payload": payload},
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _usage_row(
    usage: UsageRecord,
    *,
    current: dict[UUID, UUID | None],
    numbers: dict[UUID, int | None],
    blockers: dict[UUID, OpenIssueCounts],
    files: dict[UUID, RevisionFiles],
) -> dict[str, object]:
    """A place as the structure read and where-used serve it: the revision it
    shows is its pin, else the node's latest, with that revision's open
    issues and open Blockers (R118, R249, R250; principle 8) and the files it
    holds (01g)."""
    shown = usage.pinned_release_node_id or current.get(usage.child_part_id)
    counts = blockers.get(shown, NO_OPEN_ISSUES) if shown is not None else NO_OPEN_ISSUES
    shown_files = files.get(shown, NO_FILES) if shown is not None else NO_FILES
    return {
        "usage_id": usage.usage_id,
        "parent_assembly_part_id": usage.parent_assembly_part_id,
        "child_part_id": usage.child_part_id,
        "occurrence_name": usage.occurrence_name,
        "reference_designator": usage.reference_designator,
        "local_transform": list(usage.local_transform),
        "sort_order": usage.sort_order,
        "row_version": usage.row_version,
        "quantity": usage.quantity,
        "pinned_release_node_id": usage.pinned_release_node_id,
        "shown_release_node_id": shown,
        "shown_revision_number": numbers.get(shown) if shown is not None else None,
        "open_blocker_count": counts.blockers,
        "open_issue_count": counts.issues,
        "shown_revision_files": {"model": shown_files.model, "drawing": shown_files.drawing},
    }


async def _shown_revisions(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    state: StructureState,
    usages: list[UsageRecord],
    also_files_of: Collection[UUID] = (),
) -> tuple[
    dict[UUID, UUID | None],
    dict[UUID, int | None],
    dict[UUID, OpenIssueCounts],
    dict[UUID, RevisionFiles],
]:
    """Each node's latest release, and the number, open issue and Blocker
    counts and files of every revision the given places show. `also_files_of`
    names more revisions whose files to read in the same query (01g)."""
    current = {
        definition.part_id: definition.current_release_id for definition in state.definitions
    }
    shown = {
        usage.pinned_release_node_id or current.get(usage.child_part_id) for usage in usages
    } - {None}
    numbers = await revision_numbers(session, organization_id=organization_id, node_ids=shown)
    blockers = await open_issue_counts(
        session, organization_id=organization_id, project_id=project_id, release_ids=shown
    )
    files = await revision_files(
        session,
        organization_id=organization_id,
        project_id=project_id,
        release_ids=shown | set(also_files_of),
    )
    return current, numbers, blockers, files


def _member_file_id_scope(rows: list[dict[str, object]]) -> list[UUID]:
    """Which tree rows to ask `current_part_member_file_ids` about.

    Leaves only. `part_members` is leaf-only by schema, so an Assembly can never
    contribute a member file and asking about one is a wider `IN` list for a
    guaranteed-empty answer.

    Extracted because the two callers had drifted into two shapes for one rule —
    the tree read filtered to `kind == "part"`, the detail read passed every row
    — and they agree today only because of that schema constraint. Two call
    shapes for one rule is how the tree and the detail read come to disagree
    about which Parts are visible, which is precisely what `_visible_tree`'s
    docblock exists to prevent.
    """
    return [UUID(str(row["id"])) for row in rows if row["kind"] == "part"]


def _part_leaf_visible(members: set[UUID] | None, visible_file_ids: set[UUID]) -> bool:
    """Canonical Part-leaf visibility: every member visible.

    This is THE leaf test — `list_project_parts`, the legacy tree, and the
    normalized unplaced branch all share it. A Part with no member conceals
    nothing, so it shows: a node added later is born with an empty Revision 1
    (R69, R163), and every reader is an org member who reads every file now
    that file-scoped collaborators are gone. An any-file test would still
    disclose a Part's name and number through a single shared file, so every
    member must be visible.
    """
    return not members or members.issubset(visible_file_ids)


def _visible_tree(
    rows: list[dict[str, object]],
    member_file_ids: dict[UUID, set[UUID]],
    visible_file_ids: set[UUID],
) -> list[dict[str, object]]:
    """Drop the branches whose files this principal cannot read.

    **This is the one definition of tree visibility.** Every structural read
    that returns Parts must route its rows through here rather than growing a
    second copy of the rule — two copies is how the workspace comes to show a
    branch that the tree hides. `get_part` asks it about an Assembly for exactly
    that reason.

    The freshness event names no Part: `product-structure.changed.v1` says what
    kind of change happened and at most one place, its readers are org members
    who read the whole structure, and every read it triggers routes through
    here.

    It stays in Python deliberately, against the first instinct to push it into
    the CTE. Two reasons, both checked rather than assumed. Backend CI runs
    `run_environment.py test -- pytest` with no Postgres service, so every
    database-backed test skips there; the seven characterization tests below
    this rule are the only coverage it has that actually gates a merge, and in
    SQL they would become env-gated and silently stop running. And `CONTEXT.md`
    puts this layer in FastAPI on purpose — external-collaborator file scope is
    ordinary product authorization, which Postgres explicitly does not own.

    `list_project_parts` and `get_part` both narrow by visible files, because
    an external collaborator can be scoped to individual files. The tree is the
    richest structural read in the product — name, part number, revision, lock
    state, and the shape of the whole product — so it has to apply the same
    rule or it becomes the way around the other two.

    A leaf survives on exactly `list_project_parts`' test. An Assembly survives
    unless it *hid* something: one with surviving leaves keeps them reachable,
    and one with no leaves at all conceals nothing, so it stays — that second
    case is a freshly created Assembly, which has to appear in the tree it was
    just created in.

    Surviving is necessary but not sufficient: the result still has to be a
    tree. An empty Assembly nested under one that hid every leaf would survive
    on its own merits and arrive with no parent, which the client indents by
    `depth` against a row that is not there. So a node ships only when its
    whole ancestor chain shipped too. The root always survives; a tree needs
    one to render, and its name is the project's, which the caller can already
    see.
    """
    parents: dict[UUID, UUID | None] = {}
    kept_leaves: set[UUID] = set()
    all_leaves: set[UUID] = set()
    roots: set[UUID] = set()

    for row in rows:
        row_id = UUID(str(row["id"]))
        parent = row["parent_part_id"]
        parents[row_id] = UUID(str(parent)) if parent is not None else None
        if parent is None:
            roots.add(row_id)
            continue
        if row["kind"] != "part":
            continue
        all_leaves.add(row_id)
        if _part_leaf_visible(member_file_ids.get(row_id), visible_file_ids):
            kept_leaves.add(row_id)

    def ancestors_of(node_id: UUID) -> list[UUID]:
        chain: list[UUID] = []
        seen: set[UUID] = set()
        parent = parents.get(node_id)
        while parent is not None and parent not in seen:
            seen.add(parent)
            chain.append(parent)
            parent = parents.get(parent)
        return chain

    holds_a_leaf: set[UUID] = set()
    for leaf_id in all_leaves:
        holds_a_leaf.update(ancestors_of(leaf_id))
    holds_a_kept_leaf: set[UUID] = set()
    for leaf_id in kept_leaves:
        holds_a_kept_leaf.update(ancestors_of(leaf_id))

    survives = (
        roots
        | kept_leaves
        | holds_a_kept_leaf
        | {
            UUID(str(row["id"]))
            for row in rows
            if row["kind"] == "assembly" and UUID(str(row["id"])) not in holds_a_leaf
        }
    )

    return [
        row
        for row in rows
        if UUID(str(row["id"])) in survives
        and all(ancestor in survives for ancestor in ancestors_of(UUID(str(row["id"]))))
    ]


def _anchored_visible_tree(
    rows: list[dict[str, object]],
    anchor_id: UUID,
    member_file_ids: dict[UUID, set[UUID]],
    visible_file_ids: set[UUID],
) -> list[dict[str, object]]:
    """`_visible_tree` for a subtree walked from one Assembly, not the root.

    A reused Assembly has no single compatibility parent, so the project
    walk never reaches it and `get_part` cannot judge it there. The walk
    anchored at the Assembly (`root_part_id`) is judged instead, by the same
    rule: the anchor is detached so it heads the subtree, but unlike a real
    root it does not survive for free. It survives exactly as a nested
    Assembly would in `_visible_tree`: it holds a readable leaf, or holds no
    leaf at all. An empty result means the caller may not see it.
    """
    anchored = [
        {**row, "parent_part_id": None} if UUID(str(row["id"])) == anchor_id else row
        for row in rows
    ]
    leaves = [UUID(str(row["id"])) for row in rows if row["kind"] == "part"]
    if leaves and not any(
        _part_leaf_visible(member_file_ids.get(leaf), visible_file_ids)
        for leaf in leaves
    ):
        return []
    return _visible_tree(anchored, member_file_ids, visible_file_ids)


def _part_lock_error(error: PartLockRepositoryError) -> VersionedApiError:
    if error.code == "product_structure_unavailable":
        return VersionedApiError(
            503,
            "PRODUCT_STRUCTURE_UNAVAILABLE",
            "The normalized Product Structure is temporarily unavailable.",
        )
    if error.code == "idempotency_conflict":
        return VersionedApiError(
            409,
            "IDEMPOTENCY_CONFLICT",
            "That command key was already used for a different request.",
        )
    if error.code == "part_not_found":
        return VersionedApiError(
            404,
            "RESOURCE_NOT_FOUND",
            "The requested part was not found.",
        )
    if error.code == "change_not_found":
        return VersionedApiError(
            404,
            "RESOURCE_NOT_FOUND",
            "The requested change was not found.",
        )
    if error.code == "change_label_invalid":
        return VersionedApiError(
            422,
            "CHANGE_LABEL_INVALID",
            "A Change title cannot be blank.",
        )
    return VersionedApiError(
        409,
        "PART_COMMAND_CONFLICT",
        "The Part changed while this request was processed. Refresh and retry.",
    )


def _part_membership_error(
    error: PartMembershipRepositoryError,
) -> VersionedApiError:
    if error.code == "file_not_found":
        return VersionedApiError(
            404,
            "RESOURCE_NOT_FOUND",
            "The requested Part or file was not found.",
        )
    if error.code == "file_grouped":
        # One code on every path (contract section 6).
        return VersionedApiError(
            409,
            "FILE_GROUPED",
            "This file already belongs to another node.",
            details=error.details,
        )
    if error.code == "fileset_incomplete":
        return VersionedApiError(
            409,
            "PART_FILESET_INCOMPLETE",
            "The file needs a complete current version before it can form a Part.",
        )
    return VersionedApiError(
        409,
        "PART_MEMBERSHIP_CONFLICT",
        "Part membership changed while this request was processed. Refresh and retry.",
    )


class RepositoryPartService:
    """Policy-scoped file catalog, Part history, and structure service."""

    def __init__(
        self,
        database: RuntimeDatabase,
        storage: SupabaseStorageService | None = None,
        *,
        files: FileRepository | None = None,
        versions: VersionRepository | None = None,
        organization_projects: OrganizationProjectRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
        registry: PolicyRegistry = DEFAULT_POLICY_REGISTRY,
        node_removal: NodeRemovalDrafts | None = None,
    ) -> None:
        self._database = database
        # A last-place remove's drafts and asks go through the drafts
        # internals (10-drafts B1).
        self._node_removal = node_removal or node_removal_drafts()
        self._storage = storage
        self._organization_projects = (
            organization_projects or OrganizationProjectRepository()
        )
        self._files = files or FileRepository(self._organization_projects)
        self._versions = versions or VersionRepository()
        self._authorizer = authorizer or TransactionPolicyAuthorizer()
        # The review summaries on a Part read evaluate with the same registry.
        self._registry = registry

    async def _run(
        self,
        principal: InteractiveUserPrincipal,
        operation: Any,
    ) -> Any:
        try:
            async with principal_transaction(self._database, principal) as session:
                return await operation(session)
        except VersionedApiError:
            raise
        except PartLockRepositoryError as error:
            raise _part_lock_error(error) from error
        except PartMembershipRepositoryError as error:
            raise _part_membership_error(error) from error
        except DraftRepositoryError as error:
            # A last-place remove withdraws asks and deletes drafts through
            # the drafts internals, which refuse in their own words.
            raise draft_refusal(error) from error
        except RuntimeDatabaseError as error:
            raise VersionedApiError(
                503,
                "VERSION_UNAVAILABLE",
                "Version services are temporarily unavailable.",
            ) from error
        except DBAPIError as error:
            sqlstate = getattr(getattr(error, "orig", None), "sqlstate", None)
            if sqlstate == "23505":
                raise VersionedApiError(
                    409,
                    "VERSION_LABEL_CONFLICT",
                    "That revision label is no longer available.",
                ) from error
            if sqlstate in {"40001", "40P01", "55P03", "57014"}:
                raise VersionedApiError(
                    409,
                    "VERSION_STALE",
                    "Version history changed while this request was processed. Refresh and retry.",
                ) from error
            raise VersionedApiError(
                500,
                "VERSION_INTERNAL_ERROR",
                "The version request could not be completed.",
            ) from error

    async def create_node(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        command: CreateNodeCommand,
        operation_id: UUID,
        idempotency_key: str,
    ) -> NodeProjection:
        """A part or component under a parent, at its starting revision, with
        its model, its drawing, or one of each (12-structure B2; R334, R336,
        R338).

        The related files ride the same command (R336), with or without a file
        of the node's own: a node born with related files alone takes an empty
        Check-in for them to hang on.

        One create-and-place command through the operations route's own
        preview and execute, so a new node takes the same checks, locks, part
        number claim, receipt and structure event as every structure edit
        (R69, R111, R200, R207). The definition and placement ids derive from
        the caller's Idempotency-Key, so a repeated request replays the stored
        result; the operation it writes, and its event, carry the caller's
        Operation-ID.
        """
        intent_key = _validate_intent(idempotency_key)
        seed = f"kyumi:node:{principal.user_id}:{project_id}:{intent_key}"
        definition_id = uuid5(NAMESPACE_URL, f"{seed}:definition")
        usage_id = uuid5(NAMESPACE_URL, f"{seed}:usage")
        node_files = list(command.files)

        def node_items(file_ids: list[UUID]) -> list[Any]:
            return [
                CreateDefinitionItemBody(
                    kind="create_definition",
                    name=command.name,
                    definition_kind="assembly" if command.kind == "component" else "part",
                    definition_id=definition_id,
                    part_number=command.part_number,
                    file_ids=file_ids,
                    starting_revision=command.starting_revision,
                    related=[
                        RelatedFileItemBody(
                            file_version_id=row.file_version_id,
                            classification=row.classification,
                        )
                        for row in command.related
                    ],
                ),
                PlaceItemBody(
                    kind="place",
                    parent_part_id=command.parent_part_id,
                    child_part_id=definition_id,
                    usage_id=usage_id,
                ),
            ]

        # A repeat of a committed create replays before its file is judged
        # again, since the file may have moved on since.
        if await self._run(
            principal,
            lambda session: self._stored_node(
                session, principal, project_id, node_files, node_items, intent_key
            ),
        ):
            return await self._node_projection(
                principal, project_id=project_id, part_id=definition_id, usage_id=usage_id
            )
        file_ids: list[UUID] = [
            await self._run(
                principal,
                lambda session, body=body: self._node_file_id(
                    session, principal, project_id, body
                ),
            )
            for body in node_files
        ]
        items = node_items(file_ids)
        for attempt in range(3):
            preview = await self.preview_structure_operation(
                principal,
                project_id=project_id,
                command=OperationPreviewCommand(items=items),
            )
            try:
                await self.execute_structure_operation(
                    principal,
                    project_id=project_id,
                    command=OperationExecuteCommand(
                        execution_contract="direct-v1",
                        items=items,
                        structure_version=preview.structure_version,
                        plan_fingerprint=preview.plan_fingerprint,
                    ),
                    idempotency_key=intent_key,
                    operation_id=operation_id,
                )
                break
            except VersionedApiError as error:
                # Another edit landed between the preview and the write.
                if error.code != "STALE_STRUCTURE" or attempt == 2:
                    raise
        return await self._node_projection(
            principal, project_id=project_id, part_id=definition_id, usage_id=usage_id
        )

    async def update_part(
        self,
        principal: InteractiveUserPrincipal,
        *,
        part_id: UUID,
        command: UpdatePartCommand,
        operation_id: UUID,
        idempotency_key: str,
    ) -> NodeProjection:
        """Edit node: the name and the part number (12-structure B4; R54, R106).

        The kind is never edited (R53). A number takes the project's
        part-number claim, as a new node's does (R200, R207), and an edit saves
        while a draft is in review, since only files and the note lock (R29).
        A rename shows under every parent: the name lives on the node. A
        repeated Idempotency-Key replays the first answer.
        """

        if "kind" in command.model_fields_set:
            raise VersionedApiError(
                422,
                "kind_locked",
                "A node's kind is set when it is created and never changes.",
            )
        intent_key = _validate_intent(idempotency_key)
        request_hash = _command_fingerprint(
            "part.edit",
            {"part_id": str(part_id)},
            command.model_dump(mode="json", exclude_unset=True),
        )

        async def operation(session: AsyncSession) -> dict[str, Any]:
            if get_settings().product_structure_writes_disabled:
                raise VersionedApiError(
                    503,
                    "PRODUCT_STRUCTURE_WRITES_DISABLED",
                    "Product Structure writes are disabled.",
                )
            organization_id = self._active_org(principal)
            # A removed node's receipt still replays.
            project_id = (
                await session.execute(
                    select(Part.project_id).where(
                        Part.org_id == organization_id, Part.id == part_id
                    )
                )
            ).scalar_one_or_none()
            if project_id is None:
                raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "Part not found.")
            policy = await self._organization_projects.load_project_policy(
                session, principal, project_id, "part.edit_members", lock=True
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            await activate_app_request_executor(session)
            replayed = await self._versions._command_replay(
                session,
                actor_user_id=principal.user_id,
                command_kind="part.edit",
                idempotency_key=intent_key,
                request_hash=request_hash,
            )
            if replayed is not None:
                return replayed
            part = (
                await session.execute(
                    select(Part)
                    .where(
                        Part.org_id == organization_id,
                        Part.id == part_id,
                        Part.deleted_at.is_(None),
                    )
                    .with_for_update()
                )
            ).scalar_one_or_none()
            if part is None:
                raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "Part not found.")
            changed = False
            if command.name is not None and command.name != part.name:
                part.name = command.name
                changed = True
            if "part_number" in command.model_fields_set:
                number = command.part_number
                if number is not None:
                    try:
                        number = await claim_part_number(
                            session, part=part, part_number=number
                        )
                    except PartRevisionSnapshotError as error:
                        raise VersionedApiError(
                            409,
                            "part_number_taken",
                            "That part number is already used in this project.",
                        ) from error
                if number != part.part_number:
                    part.part_number = number
                    changed = True
            if changed:
                part.updated_at = datetime.now(UTC)
                await session.flush()
                # Every tree refetches on the coarse structure event (R157).
                await emit_product_structure_changed(
                    session,
                    org_id=organization_id,
                    project_id=project_id,
                    actor_user_id=principal.user_id,
                    operation_id=operation_id,
                    receipt_identity=f"part-edit:{part.id}:{operation_id}",
                    kind="edited",
                )
            result = (
                await self._node_projection_in_session(
                    session, principal, project_id=project_id, part_id=part_id
                )
            ).model_dump(mode="json")
            await store_receipt(
                session,
                actor_user_id=principal.user_id,
                command_kind="part.edit",
                idempotency_key=intent_key,
                organization_id=organization_id,
                operation_id=operation_id,
                request_hash=request_hash,
                project_id=project_id,
                result=result,
            )
            return result

        return NodeProjection.model_validate(await self._run(principal, operation))

    async def edit_part_placement(
        self, principal: InteractiveUserPrincipal, *, part_id: UUID, usage_id: UUID,
        command: EditPartPlacementCommand, operation_id: UUID, idempotency_key: str,
    ) -> EditPartPlacementResult:
        """One guarded transaction for shared identity and one exact placement."""
        key = _validate_intent(idempotency_key)
        kind = "part.placement_edit"

        async def operation(session: AsyncSession) -> dict[str, Any]:
            if get_settings().product_structure_writes_disabled:
                raise VersionedApiError(503, "PRODUCT_STRUCTURE_WRITES_DISABLED", "Product Structure writes are disabled.")
            org = self._active_org(principal)
            project_id = (await session.execute(select(Part.project_id).where(
                Part.org_id == org, Part.id == part_id,
            ))).scalar_one_or_none()
            missing = VersionedApiError(404, "STRUCTURE_TARGET_NOT_FOUND", "One or more Product Structure targets were not found.")
            if project_id is None:
                raise missing
            await lock_product_structure_project(session, project_id)
            for action in ("part.edit_members", "part.edit_usage"):
                policy = await self._organization_projects.load_project_policy(session, principal, project_id, action)
                require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
            await activate_app_request_executor(session)
            request_hash = _command_fingerprint(kind, {
                "organization_id": str(org), "project_id": str(project_id),
                "part_id": str(part_id), "usage_id": str(usage_id),
            }, command.model_dump(mode="json"))
            replay = await self._versions._command_replay(
                session, actor_user_id=principal.user_id, command_kind=kind,
                idempotency_key=key, request_hash=request_hash,
            )
            if replay is not None:
                return replay
            # The project structure lock makes this nonlocking lookup stable until
            # the ordered Part locks and usage lock below have been acquired.
            usage = (await session.execute(select(AssemblyUsage).where(
                AssemblyUsage.org_id == org, AssemblyUsage.project_id == project_id,
                AssemblyUsage.id == usage_id,
            ))).scalar_one_or_none()
            if usage is None or usage.child_part_id != part_id or usage.retired_at is not None:
                raise missing
            ids = {part_id, usage.parent_assembly_part_id, command.parent_assembly_part_id}
            parts = {row.id: row for row in (await session.execute(select(Part).where(
                Part.org_id == org, Part.project_id == project_id, Part.id.in_(ids),
                Part.deleted_at.is_(None),
            ).order_by(Part.id).with_for_update().execution_options(populate_existing=True))).scalars()}
            if set(parts) != ids or parts[usage.parent_assembly_part_id].kind != "assembly":
                raise missing
            usage = (await session.execute(select(AssemblyUsage).where(
                AssemblyUsage.org_id == org, AssemblyUsage.project_id == project_id,
                AssemblyUsage.id == usage_id,
            ).with_for_update().execution_options(populate_existing=True))).scalar_one()
            snapshot = await load_structure_state(session, organization_id=org, project_id=project_id)
            if snapshot is None or snapshot.state is None:
                raise VersionedApiError(503, "PRODUCT_STRUCTURE_UNAVAILABLE", "This project has no normalized Product Structure yet.")
            state = snapshot.state
            visible = await self._visible_definition_ids(session, principal, policy, org, project_id, state, normalized_only=True)
            if not ids.issubset(visible) or part_id == state.root_part_id:
                raise missing
            if usage.parent_assembly_part_id != command.parent_assembly_part_id:
                raise VersionedApiError(409, "PLACEMENT_CHANGED", "The selected placement changed. Review it before saving.", {"usage_id": str(usage_id)})
            graph = build_graph(state).graph
            if graph is None:
                raise VersionedApiError(503, "PRODUCT_STRUCTURE_UNAVAILABLE", "This project has no normalized Product Structure yet.")
            _require_authorized_occurrence_context(graph, occurrence_context=command.occurrence_context, visible_definition_ids=visible)
            anchored = await _validated_occurrence_context(session, organization_id=org, project_id=project_id, occurrence_context=command.occurrence_context, graph=graph)
            if anchored != usage_id:
                raise VersionedApiError(409, "STALE_OCCURRENCE_CONTEXT", "The supplied occurrence path is not a current authorized root-to-target path.")
            part = parts[part_id]
            stale = []
            if str(part.identity_row_version) != command.expected_identity_version:
                stale.append("identity")
            if usage.row_version != command.expected_usage_row_version:
                stale.append("usage")
            if stale:
                raise VersionedApiError(409, "PLACEMENT_EDIT_STALE", "This node or placement changed. Review the latest values before saving.", {"stale_fields": stale})
            if command.part_number is not None:
                try:
                    await claim_part_number(session, part=part, part_number=command.part_number)
                except PartRevisionSnapshotError as error:
                    raise VersionedApiError(409, "part_number_taken", "That part number is already used in this project.", {"field": "part_number"}) from error
            identity_changed = (part.name, part.part_number) != (command.name, command.part_number)
            quantity_changed = usage.quantity != command.quantity
            changed = identity_changed or quantity_changed
            if identity_changed:
                part.name, part.part_number = command.name, command.part_number
                part.updated_at = datetime.now(UTC)
            if quantity_changed:
                usage.quantity = command.quantity
                usage.row_version += 1
            try:
                await session.flush()
            except DBAPIError as error:
                original = getattr(error, "orig", None)
                constraint = getattr(original, "constraint_name", None) or getattr(getattr(original, "__cause__", None), "constraint_name", None)
                if constraint == "parts_current_part_number_project_unique":
                    raise VersionedApiError(409, "part_number_taken", "That part number is already used in this project.", {"field": "part_number"}) from error
                raise
            epoch = await (bump_structure_epoch if changed else read_structure_epoch)(session, organization_id=org, project_id=project_id)
            if epoch is None:
                raise VersionedApiError(503, "PRODUCT_STRUCTURE_UNAVAILABLE", "This project has no normalized Product Structure yet.")
            if changed:
                await emit_product_structure_changed(
                    session, org_id=org, project_id=project_id, actor_user_id=principal.user_id,
                    operation_id=operation_id, receipt_identity=f"placement-edit:{usage_id}:{operation_id}",
                    kind="edited", usage_id=usage_id,
                )
            from app.repositories.product_structure_kernel import usage_record_from_row
            selected = usage_record_from_row(usage)
            current, numbers, blockers, files = await _shown_revisions(session, organization_id=org, project_id=project_id, state=state, usages=[selected])
            result = EditPartPlacementResult(
                operation_id=operation_id,
                part={"part_id": part_id, "name": part.name, "part_number": part.part_number, "identity_version": str(part.identity_row_version)},
                usage=_usage_row(selected, current=current, numbers=numbers, blockers=blockers, files=files),
                structure_version=encode_structure_version(secret=get_settings().event_cursor_secret, organization_id=org, project_id=project_id, principal_user_id=principal.user_id, epoch=epoch),
                changed=changed,
            ).model_dump(mode="json")
            await store_receipt(session, actor_user_id=principal.user_id, command_kind=kind, idempotency_key=key,
                organization_id=org, operation_id=operation_id, request_hash=request_hash, project_id=project_id, result=result)
            return result

        return EditPartPlacementResult.model_validate(await self._run(principal, operation))

    async def get_release_structure_snapshot(
        self, principal: InteractiveUserPrincipal, *, part_id: UUID, revision_number: int,
    ) -> ReleaseStructureSnapshotProjection:
        """Complete captured endpoints, independent of today's tree or tombstones."""
        async def operation(session: AsyncSession) -> dict[str, Any]:
            org = self._active_org(principal)
            missing = VersionedApiError(404, "RESOURCE_NOT_FOUND", "The requested historical structure was not found.")
            part = (await session.execute(select(Part).where(Part.org_id == org, Part.id == part_id))).scalar_one_or_none()
            if part is None:
                raise missing
            policy = await self._organization_projects.load_project_policy(session, principal, part.project_id, "files.read", guest_scope={"part_id": part_id})
            try:
                require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
            except VersionedApiError as error:
                if error.status_code in (403, 404):
                    raise missing from error
                raise
            release = (await session.execute(select(Node).where(
                Node.org_id == org, Node.part_id == part_id, Node.kind == "release", Node.revision_number == revision_number,
            ))).scalar_one_or_none()
            if release is None:
                raise missing
            if part.kind != "assembly":
                raise VersionedApiError(409, "STRUCTURE_SNAPSHOT_NOT_APPLICABLE", "This node has no assembly structure snapshot.")
            if guest_scope(session) is not None:
                return await guest_parts.release_snapshot(session, principal, part.project_id, part_id, release)
            state = (await snapshot_states(session, organization_id=org, release_ids=[release.id]))[release.id]
            result = {"state": state, "release_node_id": release.id, "root_part_id": part_id}
            if state == "captured":
                header, edges, definitions = await load_capture(session, organization_id=org, project_id=part.project_id,
                                                               part_id=part_id, release_id=release.id)
            else:
                definitions = [part]
            # Org members have the project's complete scope. File-scoped callers
            # must qualify every recorded endpoint, including removed definitions;
            # never prune the capture through current-tree visibility.
            if policy.membership is None and policy.request.principal.affiliation_kind is not AffiliationKind.GUEST:
                visible_files = {file.id for file in await self._files.list_visible_files(session, principal, policy, include_deleted=True)}
                members = await self._versions.current_part_member_file_ids(session, org, [row.id for row in definitions])
                for row in definitions:
                    held = members.get(row.id, set())
                    if not held.issubset(visible_files) or (row.kind == "part" and not held):
                        raise missing
            if state == "captured":
                result.update(captured_at=header.captured_at, usages=[{
                    "usage_id": edge.usage_id, "parent_assembly_part_id": edge.parent_assembly_part_id,
                    "child_part_id": edge.child_part_id, "quantity": edge.quantity, "usage_row_version": edge.usage_row_version,
                    "occurrence_name": edge.occurrence_name, "reference_designator": edge.reference_designator,
                    "local_transform": edge.local_transform, "sort_order": edge.sort_order,
                } for edge in edges], definitions=[{
                    "part_id": row.id, "kind": row.kind, "name": row.name,
                    "part_number": row.part_number, "deleted": row.deleted_at is not None,
                } for row in definitions])
            elif state == "unavailable":
                result["reason"] = "legacy_uncaptured"
            return result

        return ReleaseStructureSnapshotProjection.model_validate(await self._run(principal, operation))

    async def _stored_node(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        project_id: UUID,
        node_files: list[NodeFileBody],
        node_items: Any,
        intent_key: str,
    ) -> bool:
        """Whether this caller's key already created the node it names."""
        organization_id = self._active_org(principal)
        policy = await self._organization_projects.load_project_policy(
            session, principal, project_id, "files.read"
        )
        require_allowed(
            await self._authorizer.evaluate_in_transaction(session, policy.request)
        )
        file_ids: list[UUID] = []
        for body in node_files:
            file_id = (
                await session.execute(
                    select(FileVersion.file_id).where(
                        FileVersion.org_id == organization_id,
                        FileVersion.id == body.file_version_id,
                    )
                )
            ).scalar_one_or_none()
            if file_id is None:
                return False
            file_ids.append(file_id)
        try:
            stored = await replay_existing_structure_operation(
                session,
                organization_id=organization_id,
                project_id=project_id,
                actor_user_id=principal.user_id,
                items=_intent_items(node_items(file_ids)),
                idempotency_key=intent_key,
            )
        except ProductStructureExecutorError as error:
            raise _executor_error(error) from error
        return stored is not None

    async def _node_file_id(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        project_id: UUID,
        body: NodeFileBody,
    ) -> UUID:
        """The file a new node's Revision 1 takes: its version must be the file's
        current one in this project, in the slot the file's type fills."""
        row = (
            await session.execute(
                select(
                    ProjectFile.id,
                    ProjectFile.project_id,
                    ProjectFile.file_type,
                    ProjectFile.current_version_id,
                    ProjectFile.deleted_at,
                )
                .join(
                    FileVersion,
                    (FileVersion.org_id == ProjectFile.org_id)
                    & (FileVersion.file_id == ProjectFile.id),
                )
                .where(
                    FileVersion.org_id == self._active_org(principal),
                    FileVersion.id == body.file_version_id,
                )
            )
        ).one_or_none()
        # Two tiles on the Create step (R338), so every refusal names the one
        # it is about: the window marks that tile and leaves the other alone.
        named = {"file_version_id": str(body.file_version_id), "slot": body.slot}
        if row is None or row.project_id != project_id or row.deleted_at is not None:
            raise VersionedApiError(
                404, "RESOURCE_NOT_FOUND", "File not found.", details=named
            )
        if row.current_version_id != body.file_version_id:
            raise VersionedApiError(
                409,
                "FILESET_INCOMPLETE",
                "That file version is no longer the file's current version.",
                details=named,
            )
        if part_file_role_or_none(row.file_type) != body.slot:
            raise VersionedApiError(
                422,
                "VALIDATION_ERROR",
                "The model slot takes a 3D file and the drawing slot a PDF or image.",
                details=named,
            )
        return row.id

    async def _node_projection(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        part_id: UUID,
        usage_id: UUID | None = None,
    ) -> NodeProjection:
        """The node's row as the tree read serves it."""
        return await self._run(
            principal,
            lambda session: self._node_projection_in_session(
                session, principal, project_id=project_id, part_id=part_id, usage_id=usage_id
            ),
        )

    async def _node_projection_in_session(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        part_id: UUID,
        usage_id: UUID | None = None,
    ) -> NodeProjection:
        tree = await self._project_tree_in_session(session, principal, project_id=project_id)
        node = next((node for node in tree.nodes if node.id == part_id), None)
        if node is not None and usage_id is None:
            return NodeProjection.model_validate({**node.model_dump(), "usage_id": None})

        # Reused definitions and their descendants may be absent from the
        # compatibility tree. Authorize the normalized definition itself; never
        # pick a placement just to manufacture a tree position.
        structure = await self._get_product_structure_in_session(
            session, principal, project_id=project_id,
        )
        definition = next((row for row in structure.definitions if row.part_id == part_id), None)
        missing = VersionedApiError(404, "RESOURCE_NOT_FOUND", "Part not found.")
        if definition is None:
            raise missing
        if usage_id is not None and not any(
            row.usage_id == usage_id and row.child_part_id == part_id
            for row in structure.usages
        ):
            raise missing
        if node is not None:
            return NodeProjection.model_validate({**node.model_dump(), "usage_id": usage_id})

        snapshot = await load_structure_state(
            session, organization_id=self._active_org(principal), project_id=project_id,
        )
        if snapshot is None or snapshot.state is None:
            raise missing
        # Derive the compatibility parent from the complete graph, before any
        # visibility pruning, so hidden incoming usages cannot imply uniqueness.
        parent_id = compatibility_parent_by_child(snapshot.state).get(part_id)
        if parent_id not in {row.part_id for row in structure.definitions}:
            parent_id = None
        return NodeProjection(
            id=definition.part_id, parent_part_id=parent_id, depth=None,
            kind=definition.kind, name=definition.name, part_number=definition.part_number,
            identity_version=definition.identity_version,
            current_release_id=definition.current_release_id,
            revision_number=definition.revision_number, released_at=definition.released_at,
            has_open_change=definition.has_open_change,
            member_file_count=definition.member_file_count, usage_id=usage_id,
        )

    async def list_project_files(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
    ) -> FilePage:
        return await self._run(principal, lambda session: self._list_project_files_in_session(
            session, principal, project_id=project_id))

    async def _list_project_files_in_session(
        self, session: AsyncSession, principal: InteractiveUserPrincipal, *,
        project_id: UUID,
    ) -> FilePage:
        policy = await self._organization_projects.load_project_policy(
            session, principal, project_id, "files.read", guest_scope=True
        )
        require_allowed(
            await self._authorizer.evaluate_in_transaction(session, policy.request)
        )
        files = await self._files.list_visible_files(session, principal, policy)
        grouped = await self._files.versions_for_files(
            session,
            self._active_org(principal),
            [file.id for file in files],
        )
        return FilePage.model_validate(
            [
                {
                    **self._files.file_payload(file),
                    **({"current_version_id": None} if guest_scope(session) is not None and file.current_version_id not in guest_scope(session).file_version_ids else {}),
                    "versions": [
                        self._files.version_payload(version)
                        for version in grouped[file.id]
                    ],
                }
                for file in files
            ]
        )

    async def list_project_parts(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
    ) -> PartPage:
        return await self._run(principal, lambda session: self._list_project_parts_in_session(
            session, principal, project_id=project_id))

    async def _list_project_parts_in_session(
        self, session: AsyncSession, principal: InteractiveUserPrincipal, *,
        project_id: UUID,
    ) -> PartPage:
        policy = await self._organization_projects.load_project_policy(
            session, principal, project_id, "files.read", guest_scope=True
        )
        require_allowed(
            await self._authorizer.evaluate_in_transaction(session, policy.request)
        )
        if guest_scope(session) is not None:
            rows = (await session.execute(select(Part).where(Part.project_id == project_id))).scalars().all()
            scope = guest_parts.scoped(session, project_id)
            occurrences = {item["part_id"]: item for item in scope.occurrences}
            return PartPage.model_validate([{**self._versions.part_summary_payload(row, []),
                "parent_part_id": None, "current_release_id": occurrences[str(row.id)]["release_node_id"]}
                for row in rows])
        visible_file_ids = {
            file.id
            # Entitlement, not listing: a soft-deleted member must not flip
            # whether a Part is visible. Left out, deleting one file erased
            # its Part for everyone, org owner included.
            for file in await self._files.list_visible_files(
                session, principal, policy, include_deleted=True
            )
        }
        projections = await self._versions.project_parts_projection(
            session,
            self._active_org(principal),
            project_id,
        )
        summaries = [
            PartSummaryProjection.model_validate(projection)
            for projection in projections
        ]
        current_member_ids = await self._versions.current_part_member_file_ids(
            session,
            self._active_org(principal),
            [summary.id for summary in summaries],
        )
        return PartPage.model_validate(
            [
                summary
                for summary in summaries
                if _part_leaf_visible(
                    current_member_ids.get(summary.id), visible_file_ids
                )
            ]
        )

    async def get_project_tree(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        include_revisions: bool = False,
    ) -> PartTree:
        """The containment tree in one request, root first, depth-first.

        `include_revisions` folds every visible Part's version graph into the
        same response. A fold rather than a second route, for two reasons: the
        Versions screen already makes this call, so the lanes cost it no extra
        request instead of one; and their id set becomes `_visible_tree`'s own
        output *by construction* rather than by a filter someone has to remember
        to apply. A row this read hides cannot have revisions returned for it.
        """

        return await self._run(
            principal,
            lambda session: self._project_tree_in_session(
                session,
                principal,
                project_id=project_id,
                include_revisions=include_revisions,
            ),
        )

    async def _project_tree_in_session(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        include_revisions: bool = False,
    ) -> PartTree:
        policy = await self._organization_projects.load_project_policy(
            session, principal, project_id, "files.read", guest_scope=True
        )
        require_allowed(
            await self._authorizer.evaluate_in_transaction(session, policy.request)
        )
        if guest_scope(session) is not None:
            return await guest_parts.tree(session, principal, project_id, include_revisions=include_revisions)
        visible_file_ids = {
            file.id
            # Entitlement, not listing: a soft-deleted member must not flip
            # whether a Part is visible. Left out, deleting one file erased
            # its Part for everyone, org owner included.
            for file in await self._files.list_visible_files(
                session, principal, policy, include_deleted=True
            )
        }
        rows = await self._versions.project_tree_projection(
            session, self._active_org(principal), project_id
        )
        visible = _visible_tree(
            rows,
            await self._versions.current_part_member_file_ids(
                session,
                self._active_org(principal),
                _member_file_id_scope(rows),
            ),
            visible_file_ids,
        )
        return PartTree.model_validate(
            {
                "nodes": visible,
                "revisions": (
                    await self._revision_lanes(session, principal, visible)
                    if include_revisions
                    else None
                ),
            }
        )

    async def get_product_structure(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        include_revisions: bool = False,
    ) -> ProductStructureProjection:
        """The normalized Product Structure read (change 3).

        Authorization-bounded and endpoint-complete: placed definitions take
        their visibility verdict from `_visible_tree` — the one definition of
        tree visibility — over the same legacy rows the Product Tree serves.
        Unplaced definitions, which those rows cannot see, apply the identical
        survival rules on the normalized graph: a leaf ships on the member-file
        test, an unplaced Assembly ships unless every leaf beneath it was
        hidden, and nothing ships without its endpoints. The response carries
        the opaque `structure_version` token, never the internal epoch.
        """

        return await self._run(principal, lambda session: self._get_product_structure_in_session(
            session, principal, project_id=project_id, include_revisions=include_revisions))

    async def _get_product_structure_in_session(
        self, session: AsyncSession, principal: InteractiveUserPrincipal, *,
        project_id: UUID, include_revisions: bool = False,
    ) -> ProductStructureProjection:
        settings = get_settings()
        if not settings.event_cursor_secret:
            raise VersionedApiError(
                503,
                "PRODUCT_STRUCTURE_READS_DISABLED",
                "The structure version secret is not configured.",
            )
        organization_id = self._active_org(principal)
        policy = await self._organization_projects.load_project_policy(
            session, principal, project_id, "files.read", guest_scope=True
        )
        require_allowed(
            await self._authorizer.evaluate_in_transaction(session, policy.request)
        )
        if guest_scope(session) is not None:
            return await guest_parts.structure(session, principal, project_id, include_revisions=include_revisions)
        authority = await load_product_structure_authority(
            session,
            organization_id=organization_id,
            project_id=project_id,
        )
        if authority is None:
            raise VersionedApiError(
                503,
                "PRODUCT_STRUCTURE_UNAVAILABLE",
                "This project has no normalized Product Structure yet.",
            )
        snapshot = await load_structure_state(
            session,
            organization_id=organization_id,
            project_id=project_id,
        )
        if snapshot is None or snapshot.state is None:
            raise VersionedApiError(
                503,
                "PRODUCT_STRUCTURE_UNAVAILABLE",
                "This project has no normalized Product Structure yet.",
            )
        state = snapshot.state
        epoch = authority.structure_epoch
        live_by_child: dict[UUID, int] = {}
        for usage in state.usages:
            if not usage.retired:
                live_by_child[usage.child_part_id] = (
                    live_by_child.get(usage.child_part_id, 0) + 1
                )
        # Row-state for the occurrence tree (change 4). This read is
        # kernel-native, so it must REFUSE what the kernel cannot
        # describe rather than serving a tree with every drift badge
        # silently false: a mid-backfill or shape-diverged project gets
        # the same 503 the missing-snapshot case gets.
        if (
            snapshot_ineligibility(
                snapshot, normalized_only=authority.normalized_only
            )
            is not None
        ):
            raise VersionedApiError(
                503,
                "PRODUCT_STRUCTURE_UNAVAILABLE",
                "This project has no normalized Product Structure yet.",
            )
        structure_validation = build_graph(state)
        if structure_validation.graph is None:
            raise VersionedApiError(
                503,
                "PRODUCT_STRUCTURE_UNAVAILABLE",
                "This project has no normalized Product Structure yet.",
            )
        visible = await self._visible_definition_ids(
            session,
            principal,
            policy,
            organization_id,
            project_id,
            state,
            normalized_only=authority.normalized_only,
        )
        complete_summaries = definition_usage_summaries(structure_validation.graph)
        visible_state = StructureState(
            root_part_id=state.root_part_id,
            definitions=tuple(
                definition
                for definition in state.definitions
                if definition.part_id in visible
            ),
            usages=tuple(
                usage
                for usage in state.usages
                if usage.parent_assembly_part_id in visible
                and usage.child_part_id in visible
            ),
            pins_by_release={},
        )
        visible_validation = build_graph(visible_state)
        if visible_validation.graph is None:
            raise VersionedApiError(
                503,
                "PRODUCT_STRUCTURE_UNAVAILABLE",
                "This project has no authorized Product Structure projection.",
            )
        visible_summaries = definition_usage_summaries(visible_validation.graph)
        members_by_part = await VersionRepository.members_by_part(
            session,
            organization_id=organization_id,
            part_ids=[
                definition.part_id
                for definition in state.definitions
                if definition.part_id in visible
            ],
        )
        metadata = {
            UUID(str(row.id)): row
            for row in (
                await session.execute(
                    select(
                        Part.id,
                        Part.part_number,
                        Part.archived_at,
                        Part.identity_row_version,
                    ).where(
                        Part.org_id == organization_id,
                        Part.project_id == project_id,
                        Part.deleted_at.is_(None),
                    )
                )
            ).all()
        }
        current_releases = {
            row.id: (row.revision_number, row.released_at)
            for row in (
                await session.execute(
                    select(Node.id, Node.revision_number, Node.released_at).where(
                        Node.org_id == organization_id,
                        Node.id.in_(
                            [
                                definition.current_release_id
                                for definition in state.definitions
                                if definition.current_release_id is not None
                            ]
                            or [project_id]
                        ),
                    )
                )
            ).all()
        }

        token = encode_structure_version(
            secret=settings.event_cursor_secret,
            organization_id=organization_id,
            project_id=project_id,
            principal_user_id=principal.user_id,
            epoch=epoch,
        )
        node_states = await node_revision_states(
            session,
            organization_id=organization_id,
            project_id=project_id,
            current={
                definition.part_id: (
                    definition.current_release_id,
                    current_releases.get(definition.current_release_id, (None, None))[0]
                    if definition.current_release_id is not None
                    else None,
                )
                for definition in state.definitions
                if definition.part_id in visible
            },
        )
        live_usages = [
            usage
            for usage in state.usages
            if not usage.retired
            and usage.parent_assembly_part_id in visible
            and usage.child_part_id in visible
        ]
        # One files read for both the definitions' current revisions and the
        # revisions their places show (01g).
        current, numbers, blockers, current_files = await _shown_revisions(
            session,
            organization_id=organization_id,
            project_id=project_id,
            state=state,
            usages=live_usages,
            also_files_of=[
                definition.current_release_id
                for definition in state.definitions
                if definition.part_id in visible and definition.current_release_id is not None
            ],
        )
        drafts = await node_draft_summaries(
            session,
            organization_id=organization_id,
            part_ids=[
                definition.part_id
                for definition in state.definitions
                if definition.part_id in visible
            ],
        )
        definitions = [
            {
                **(
                    lambda summary: {
                        "product_usage_status": summary.product_usage_status,
                        "product_occurrence_count": summary.product_occurrence_count,
                        "direct_usage_count": summary.direct_usage_count,
                        "distinct_parent_count": summary.distinct_parent_count,
                        "used_in_unplaced_assembly": summary.used_in_unplaced_assembly,
                        "archive_eligible": summary.archive_eligible,
                        "archive_blocker_codes": list(
                            summary.archive_blocker_codes
                        ),
                    }
                )(
                    authorized_definition_summary(
                        complete_summaries[definition.part_id],
                        visible_summaries[definition.part_id],
                    )
                ),
                "part_id": definition.part_id,
                "kind": definition.kind,
                "name": definition.name,
                "identity_version": str(metadata[definition.part_id].identity_row_version),
                "part_number": (
                    metadata[definition.part_id].part_number
                    if definition.part_id in metadata
                    else None
                ),
                "current_release_id": definition.current_release_id,
                "revision_number": (
                    current_releases.get(
                        definition.current_release_id, (None, None)
                    )[0]
                    if definition.current_release_id is not None
                    else None
                ),
                "released_at": (
                    current_releases.get(
                        definition.current_release_id, (None, None)
                    )[1]
                    if definition.current_release_id is not None
                    else None
                ),
                "has_open_change": definition.has_open_change,
                # Counted for every kind, as the tree row counts it: a
                # component takes files like a part, and the master's
                # Revision 1 holds an imported model.
                "member_file_count": len(
                    members_by_part.get(definition.part_id, ())
                ),
                "archived": definition.archived,
                "unplaced": (
                    definition.part_id != state.root_part_id
                    and live_by_child.get(definition.part_id, 0) == 0
                ),
                "files_editable": node_states[definition.part_id].files_editable,
                "open_blocker_count": node_states[definition.part_id].open_blocker_count,
                "open_issue_count": node_states[definition.part_id].open_issue_count,
                "drafts": drafts.get(definition.part_id, []),
                "revision_files": (
                    lambda files: {"model": files.model, "drawing": files.drawing}
                )(
                    current_files.get(definition.current_release_id, NO_FILES)
                    if definition.current_release_id is not None
                    else NO_FILES
                ),
            }
            for definition in state.definitions
            if definition.part_id in visible
        ]
        usages = [
            _usage_row(
                usage, current=current, numbers=numbers, blockers=blockers, files=current_files
            )
            for usage in live_usages
        ]
        pins = [
            {
                "release_node_id": pin.release_node_id,
                "usage_id": pin.usage_id,
                "parent_assembly_part_id": pin.parent_assembly_part_id,
                "child_part_id": pin.child_part_id,
                "child_release_node_id": pin.child_release_node_id,
                "occurrence_name": pin.occurrence_name,
                "reference_designator": pin.reference_designator,
                "local_transform": list(pin.local_transform),
                "sort_order": pin.sort_order,
                "usage_row_version": pin.usage_row_version,
                "quantity": pin.quantity,
            }
            for rows_ in state.pins_by_release.values()
            for pin in rows_
            if pin.parent_assembly_part_id in visible
            and pin.child_part_id in visible
        ]
        return ProductStructureProjection.model_validate(
            {
                "root_part_id": state.root_part_id,
                "structure_version": token,
                "definitions": definitions,
                "usages": usages,
                "pins": pins,
                # The same fold — and the same None-vs-[] distinction —
                # the legacy tree read serves. The id set is this read's
                # own visibility verdict, so a definition this principal
                # cannot see cannot have its history returned; and since
                # definitions are unique here, the lanes are deduplicated
                # by construction (change 4's unique-definition scaling).
                "revisions": (
                    await self._revision_lanes(
                        session,
                        principal,
                        [{"id": row["part_id"]} for row in definitions],
                    )
                    if include_revisions
                    else None
                ),
            }
        )

    async def _visible_definition_ids(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        policy: Any,
        organization_id: UUID,
        project_id: UUID,
        state: "StructureState",
        normalized_only: bool = False,
    ) -> set[UUID]:
        """The set of definitions this principal may see, normalized-aware.

        Placed definitions route through `_visible_tree` verbatim. Unplaced
        definitions — invisible to the legacy rows by construction — apply
        the same survival rules on the normalized graph rather than growing
        a second visibility policy: leaves take the member-file test,
        Assemblies drop only when they had leaves and hid every one, and a
        surviving definition still needs its whole (unplaced-branch) ancestor
        chain to survive.
        """
        visible_file_ids = {
            file.id
            for file in await self._files.list_visible_files(
                session, principal, policy, include_deleted=True
            )
        }
        if normalized_only:
            validation = build_graph(state)
            if validation.graph is None:
                return set()
            member_map = await self._versions.current_part_member_file_ids(
                session,
                organization_id,
                [
                    definition.part_id
                    for definition in state.definitions
                    if definition.kind == "part"
                ],
            )
            return normalized_visible_definition_ids(
                validation.graph,
                member_file_ids=member_map,
                visible_file_ids=visible_file_ids,
            )
        rows = await self._versions.project_tree_projection(
            session, organization_id, project_id
        )
        placed_visible = {
            UUID(str(row["id"]))
            for row in _visible_tree(
                rows,
                await self._versions.current_part_member_file_ids(
                    session,
                    organization_id,
                    _member_file_id_scope(rows),
                ),
                visible_file_ids,
            )
        }
        placed_ids = {UUID(str(row["id"])) for row in rows}
        unplaced = [
            definition
            for definition in state.definitions
            if definition.part_id not in placed_ids
        ]
        if not unplaced:
            return placed_visible
        member_map = await self._versions.current_part_member_file_ids(
            session,
            organization_id,
            [d.part_id for d in unplaced if d.kind == "part"],
        )
        children_of: dict[UUID, list[UUID]] = {}
        for usage in state.usages:
            if not usage.retired:
                children_of.setdefault(usage.parent_assembly_part_id, []).append(
                    usage.child_part_id
                )
        unplaced_ids = {d.part_id for d in unplaced}
        verdict: dict[UUID, bool] = {}

        def leaf_visible(part_id: UUID) -> bool:
            return _part_leaf_visible(member_map.get(part_id), visible_file_ids)

        def survives(definition_id: UUID, kind: str) -> bool:
            if definition_id in verdict:
                return verdict[definition_id]
            if kind == "part":
                verdict[definition_id] = leaf_visible(definition_id)
                return verdict[definition_id]
            leaf_ids: list[UUID] = []
            stack = list(children_of.get(definition_id, ()))
            seen: set[UUID] = set()
            while stack:
                current = stack.pop()
                if current in seen:
                    continue
                seen.add(current)
                if children_of.get(current):
                    stack.extend(children_of[current])
                else:
                    leaf_ids.append(current)
            leaf_leaves = [
                leaf for leaf in leaf_ids if leaf in unplaced_ids or leaf in placed_ids
            ]
            kept = [
                leaf
                for leaf in leaf_leaves
                if (leaf in placed_visible)
                or (leaf in unplaced_ids and leaf_visible(leaf))
            ]
            verdict[definition_id] = bool(kept) or not leaf_leaves
            return verdict[definition_id]

        result = set(placed_visible)
        for definition in unplaced:
            if survives(definition.part_id, definition.kind):
                result.add(definition.part_id)
        return result

    async def get_product_structure_where_used(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        part_id: UUID,
        limit: int = 20,
        cursor: str | None = None,
    ) -> WhereUsedProjection:
        """Authorized direct parents and fully visible occurrence paths.

        Paths are enumerated on the visibility-filtered graph, so a path
        through a hidden ancestor simply does not exist here — no hidden
        totals, no truncation deltas against an invisible whole.
        """

        async def operation(session: AsyncSession) -> WhereUsedProjection:
            settings = get_settings()
            # Same fail-closed misconfiguration guard as the tree read: the
            # response carries a structure_version, and an unsigned one must
            # never leave the building.
            if not settings.event_cursor_secret:
                raise VersionedApiError(
                    503,
                    "PRODUCT_STRUCTURE_READS_DISABLED",
                    "The structure version secret is not configured.",
                )
            organization_id = self._active_org(principal)
            policy = await self._organization_projects.load_project_policy(
                session, principal, project_id, "files.read"
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            authority = await load_product_structure_authority(
                session,
                organization_id=organization_id,
                project_id=project_id,
            )
            if authority is None:
                raise VersionedApiError(
                    503,
                    "PRODUCT_STRUCTURE_UNAVAILABLE",
                    "This project has no normalized Product Structure yet.",
                )
            snapshot = await load_structure_state(
                session,
                organization_id=organization_id,
                project_id=project_id,
            )
            if snapshot is None or snapshot.state is None:
                raise VersionedApiError(
                    503,
                    "PRODUCT_STRUCTURE_UNAVAILABLE",
                    "This project has no normalized Product Structure yet.",
                )
            state = snapshot.state
            epoch = authority.structure_epoch
            if (
                snapshot_ineligibility(
                    snapshot, normalized_only=authority.normalized_only
                )
                is not None
            ):
                raise VersionedApiError(
                    503,
                    "PRODUCT_STRUCTURE_UNAVAILABLE",
                    "This project has no normalized Product Structure yet.",
                )
            visible = await self._visible_definition_ids(
                session,
                principal,
                policy,
                organization_id,
                project_id,
                state,
                normalized_only=authority.normalized_only,
            )
            if part_id not in visible:
                raise VersionedApiError(404, "PART_NOT_FOUND", "Part not found.")
            filtered = StructureState(
                root_part_id=state.root_part_id,
                definitions=tuple(
                    definition
                    for definition in state.definitions
                    if definition.part_id in visible
                ),
                usages=tuple(
                    usage
                    for usage in state.usages
                    if usage.parent_assembly_part_id in visible
                    and usage.child_part_id in visible
                ),
                pins_by_release={},
            )
            validation = build_graph(filtered)
            complete_validation = build_graph(state)
            if complete_validation.graph is None or validation.graph is None:
                raise VersionedApiError(
                    503,
                    "PRODUCT_STRUCTURE_UNAVAILABLE",
                    "This project has no normalized Product Structure yet.",
                )
            complete_summary = definition_usage_summaries(complete_validation.graph)[
                part_id
            ]
            visible_summary = definition_usage_summaries(validation.graph)[part_id]
            summary = authorized_definition_summary(complete_summary, visible_summary)
            direct_usages = [
                usage
                for usage in filtered.usages
                if not usage.retired and usage.child_part_id == part_id
            ]
            current, numbers, blockers, files = await _shown_revisions(
                session,
                organization_id=organization_id,
                project_id=project_id,
                state=state,
                usages=direct_usages,
            )
            direct = [
                _usage_row(usage, current=current, numbers=numbers, blockers=blockers, files=files)
                for usage in direct_usages
            ]
            offset = (
                _decode_where_used_cursor(cursor, current_epoch=epoch)
                if cursor is not None
                else 0
            )
            paths: list[list[UUID]] = []
            visible_total = 0
            truncated = False
            page = max(1, min(limit, 50))
            enumeration = enumerate_occurrence_paths(
                validation.graph,
                part_id,
                limit=page,
                offset=offset,
            )
            paths = [list(path) for path in enumeration.paths]
            visible_total = enumeration.exact_total
            truncated = enumeration.truncated
            token = encode_structure_version(
                secret=settings.event_cursor_secret,
                organization_id=organization_id,
                project_id=project_id,
                principal_user_id=principal.user_id,
                epoch=epoch,
            )
            return WhereUsedProjection.model_validate(
                {
                    "part_id": part_id,
                    "structure_version": token,
                    "direct_usages": direct,
                    "occurrence_paths": paths,
                    "visible_path_count": visible_total,
                    "direct_usage_count": summary.direct_usage_count,
                    "distinct_parent_count": summary.distinct_parent_count,
                    "product_occurrence_count": (summary.product_occurrence_count),
                    "direct_parent_part_ids": list(summary.direct_parent_part_ids),
                    "unplaced_parent_part_ids": list(summary.unplaced_parent_part_ids),
                    "redaction_status": summary.redaction_status,
                    "truncated": truncated,
                    "next_cursor": (
                        _encode_where_used_cursor(
                            epoch=epoch, offset=offset + len(paths)
                        )
                        if truncated
                        else None
                    ),
                }
            )

        return await self._run(principal, operation)

    async def preview_structure_operation(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        command: OperationPreviewCommand,
    ) -> OperationPreviewProjection:
        """Plan a normalized operation without reserving anything.

        Returns the caller-visible authorization projection (which required
        actions are missing), the plan fingerprint and captured versions the
        execute call must echo, and the authorized impact split. Outside
        ancestors the caller cannot see are counted, never named.
        """

        async def operation(session: AsyncSession) -> OperationPreviewProjection:
            settings = get_settings()
            organization_id = self._active_org(principal)
            policy = await self._organization_projects.load_project_policy(
                session, principal, project_id, "files.read"
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            items = _intent_items(command.items)
            await _require_visible_definition_files(
                session,
                files=self._files,
                principal=principal,
                policy=policy,
                items=items,
            )
            try:
                state, epoch, normalized_only = await load_plannable_state(
                    session,
                    organization_id=organization_id,
                    project_id=project_id,
                )
                visible = await self._visible_definition_ids(
                    session,
                    principal,
                    policy,
                    organization_id,
                    project_id,
                    state,
                    normalized_only=normalized_only,
                )
                _require_authorized_operation_targets(
                    state,
                    items=items,
                    visible_definition_ids=visible,
                )
                validation = build_graph(state)
                if validation.graph is None:
                    raise ProductStructureExecutorError(
                        "PRODUCT_STRUCTURE_UNAVAILABLE", status=503
                    )
                if command.occurrence_context:
                    _require_authorized_occurrence_context(
                        validation.graph,
                        occurrence_context=command.occurrence_context,
                        visible_definition_ids=visible,
                    )
                    await _validated_occurrence_context(
                        session,
                        organization_id=organization_id,
                        project_id=project_id,
                        occurrence_context=command.occurrence_context,
                        graph=validation.graph,
                    )
                plan, epoch = await preview_operation(
                    session,
                    organization_id=organization_id,
                    project_id=project_id,
                    items=items,
                    preloaded=(state, epoch, normalized_only),
                )
            except ProductStructureExecutorError as error:
                raise _executor_error(error) from error
            # A pin names a released revision of the placed node (R249).
            pins = [
                (
                    UUID(str(mutation.payload["pinned_release_node_id"])),
                    mutation.child_part_id,
                    mutation.usage_id,
                )
                for mutation in plan.mutations
                if mutation.kind in {"place", "pin"}
                and mutation.child_part_id is not None
                and mutation.payload.get("pinned_release_node_id") is not None
            ]
            invalid = await invalid_pins(
                session,
                organization_id=organization_id,
                pins=[(node_id, part_id) for node_id, part_id, _ in pins],
            )
            pin_blockers = [
                {"code": "PIN_NOT_A_RELEASE", "part_id": part_id, "usage_id": usage_id}
                for node_id, part_id, usage_id in pins
                if node_id in invalid
            ]
            removals = [
                removal_details(
                    removal.usage_id,
                    await removal_counts(
                        session, organization_id=organization_id, removal=removal
                    ),
                )
                for removal in plan.removals
            ]

            missing: list[str] = []
            for action in plan.required_actions:
                action_policy = await self._organization_projects.load_project_policy(
                    session, principal, project_id, action
                )
                decision = await self._authorizer.evaluate_in_transaction(
                    session, action_policy.request
                )
                if not decision.allowed:
                    missing.append(action)

            outside: list[UUID] = []
            redacted = 0
            preview_visible = visible | {
                mutation.child_part_id
                for mutation in plan.mutations
                if mutation.kind == "create_definition"
                and mutation.child_part_id is not None
            }
            affected_ids = {entry.parent_part_id for entry in plan.affected_parents}
            inside = [part_id for part_id in affected_ids if part_id in preview_visible]
            if validation.graph is not None:
                ancestors: set[UUID] = set()
                for part_id in affected_ids:
                    ancestors.update(
                        ancestor_definitions(validation.graph, part_id=part_id)
                    )
                ancestors -= affected_ids
                for part_id in sorted(ancestors, key=str):
                    if part_id in preview_visible:
                        outside.append(part_id)
                    else:
                        redacted += 1

            assembly_impacts, impact_redaction_status = _planned_assembly_impacts(
                state=state,
                plan=plan,
                visible_definition_ids=visible,
                occurrence_context=(
                    tuple(command.occurrence_context)
                    if command.occurrence_context is not None
                    else None
                ),
            )
            token = encode_structure_version(
                secret=settings.event_cursor_secret,
                organization_id=organization_id,
                project_id=project_id,
                principal_user_id=principal.user_id,
                epoch=epoch,
            )
            return OperationPreviewProjection.model_validate(
                {
                    "structure_version": token,
                    "plan_fingerprint": plan.fingerprint,
                    "required_actions": list(plan.required_actions),
                    "missing_actions": missing,
                    "affected_parents": [
                        {
                            "parent_part_id": entry.parent_part_id,
                            "expected_release_id": entry.expected_release_id,
                        }
                        for entry in plan.affected_parents
                        if entry.parent_part_id in preview_visible
                    ],
                    "captured_usage_versions": plan.captured_usage_versions,
                    "blockers": [
                        {
                            "code": blocker.code,
                            "part_id": blocker.part_id,
                            "usage_id": blocker.usage_id,
                        }
                        for blocker in plan.blockers
                    ]
                    + pin_blockers,
                    "removals": removals,
                    "inside_part_ids": inside,
                    "outside_ancestor_part_ids": outside,
                    "redacted_outside_count": redacted,
                    "assembly_impacts": assembly_impacts,
                    "impact_redaction_status": impact_redaction_status,
                }
            )

        return await self._run(principal, operation)

    async def execute_structure_operation(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        command: OperationExecuteCommand,
        idempotency_key: str,
        operation_id: UUID | None = None,
    ) -> OperationResultProjection:
        """Execute one explicit direct-v1 Product Structure operation.

        The complete required-action union is authorized inside the mutation
        transaction, after the kill switch and before any write. The operation
        takes the caller's `operation_id` when it has one (the node create).
        """

        async def operation(session: AsyncSession) -> OperationResultProjection:
            settings = get_settings()
            if settings.product_structure_writes_disabled:
                raise VersionedApiError(
                    503,
                    "PRODUCT_STRUCTURE_WRITES_DISABLED",
                    "Product Structure writes are disabled.",
                )
            intent_key = _validate_intent(idempotency_key)
            organization_id = self._active_org(principal)
            items = _intent_items(command.items)
            requested_definition_files = any(
                isinstance(item, CreateDefinitionItem) and item.file_ids
                for item in items
            )
            visibility_policy = await self._organization_projects.load_project_policy(
                session, principal, project_id, "files.read"
            )
            visibility_decision = await self._authorizer.evaluate_in_transaction(
                session, visibility_policy.request
            )
            if not visibility_decision.allowed:
                if requested_definition_files:
                    raise VersionedApiError(
                        403,
                        "FILE_ASSIGNMENT_FORBIDDEN",
                        "One or more requested files cannot be assigned.",
                    )
                require_allowed(visibility_decision)

            if command.execution_contract != "direct-v1":
                # The governed envelope and its replay are deleted (rebuild).
                raise _executor_error(
                    ProductStructureExecutorError(
                        "DIRECT_EXECUTION_CONTRACT_REQUIRED", status=422
                    )
                )
            try:
                replayed = await replay_existing_structure_operation(
                    session,
                    organization_id=organization_id,
                    project_id=project_id,
                    actor_user_id=principal.user_id,
                    items=items,
                    idempotency_key=intent_key,
                )
            except ProductStructureExecutorError as error:
                raise _executor_error(error) from error

            if replayed is not None:
                post_snapshot = await load_structure_state(
                    session,
                    organization_id=organization_id,
                    project_id=project_id,
                )
                if post_snapshot is None or post_snapshot.state is None:
                    safe_replay = {
                        **replayed,
                        "affected_definition_ids": [],
                        "affected_usage_ids": [],
                        "affected_parent_ids": [],
                    }
                    focus = {"kind": "refetch"}
                else:
                    post_authority = await load_product_structure_authority(
                        session,
                        organization_id=organization_id,
                        project_id=project_id,
                    )
                    post_visible = await self._visible_definition_ids(
                        session,
                        principal,
                        visibility_policy,
                        organization_id,
                        project_id,
                        post_snapshot.state,
                        normalized_only=(
                            post_authority.normalized_only
                            if post_authority is not None
                            else False
                        ),
                    )
                    safe_replay = _authorized_operation_result(
                        replayed,
                        state=post_snapshot.state,
                        visible_definition_ids=post_visible,
                    )
                    authorized_graph = _authorized_structure_graph(
                        post_snapshot.state, post_visible
                    )
                    focus = (
                        _resolve_operation_focus(
                            authorized_graph,
                            items=None,
                            focus_target=replayed.get("focus_target"),
                        )
                        if replayed.get("state") == "completed"
                        and authorized_graph is not None
                        else {"kind": "refetch"}
                    )
                return _operation_result_projection(
                    safe_replay,
                    settings=settings,
                    organization_id=organization_id,
                    project_id=project_id,
                    principal_user_id=principal.user_id,
                    focus=focus,
                )

            if requested_definition_files:
                await _require_visible_definition_files(
                    session,
                    files=self._files,
                    principal=principal,
                    policy=visibility_policy,
                    items=items,
                )
            try:
                (
                    authorization_state,
                    _,
                    authorization_normalized_only,
                ) = await load_plannable_state(
                    session,
                    organization_id=organization_id,
                    project_id=project_id,
                )
            except ProductStructureExecutorError as error:
                raise _executor_error(error) from error
            visible = await self._visible_definition_ids(
                session,
                principal,
                visibility_policy,
                organization_id,
                project_id,
                authorization_state,
                normalized_only=authorization_normalized_only,
            )
            _require_authorized_operation_targets(
                authorization_state,
                items=items,
                visible_definition_ids=visible,
            )
            authorization_graph = build_graph(authorization_state).graph
            if authorization_graph is None:
                raise VersionedApiError(
                    503,
                    "PRODUCT_STRUCTURE_UNAVAILABLE",
                    "This project has no normalized Product Structure yet.",
                )
            origin_occurrence_path: tuple[UUID, ...] | None = None
            if command.occurrence_context:
                # Same gate as preview: a stale interaction context is refused
                # here too, never silently accepted at the write door.
                _require_authorized_occurrence_context(
                    authorization_graph,
                    occurrence_context=command.occurrence_context,
                    visible_definition_ids=visible,
                )
                await _validated_occurrence_context(
                    session,
                    organization_id=organization_id,
                    project_id=project_id,
                    occurrence_context=command.occurrence_context,
                    graph=authorization_graph,
                )
                origin_occurrence_path = tuple(command.occurrence_context)
            from app.services.product_structure.intent import REQUIRED_ACTIONS

            required = sorted(
                {action for item in items for action in REQUIRED_ACTIONS[item.kind]}
                | ({"part.edit_members"} if requested_definition_files else set())
            )
            for action in required:
                action_policy = await self._organization_projects.load_project_policy(
                    session, principal, project_id, action
                )
                require_allowed(
                    await self._authorizer.evaluate_in_transaction(
                        session, action_policy.request
                    )
                )
            async def authorize_locked_plan(
                locked_session: AsyncSession,
                locked_state: StructureState,
                locked_normalized_only: bool,
                locked_plan: OperationPlan,
            ) -> bool:
                locked_policy = await self._organization_projects.load_project_policy(
                    locked_session,
                    principal,
                    project_id,
                    "files.read",
                    lock=True,
                )
                require_allowed(
                    await self._authorizer.evaluate_in_transaction(
                        locked_session, locked_policy.request
                    )
                )
                locked_visible = await self._visible_definition_ids(
                    locked_session,
                    principal,
                    locked_policy,
                    organization_id,
                    project_id,
                    locked_state,
                    normalized_only=locked_normalized_only,
                )
                _require_authorized_operation_targets(
                    locked_state,
                    items=items,
                    visible_definition_ids=locked_visible,
                )
                locked_graph = build_graph(locked_state).graph
                if locked_graph is None:
                    return False
                if command.occurrence_context:
                    _require_authorized_occurrence_context(
                        locked_graph,
                        occurrence_context=command.occurrence_context,
                        visible_definition_ids=locked_visible,
                    )
                    await _validated_occurrence_context(
                        locked_session,
                        organization_id=organization_id,
                        project_id=project_id,
                        occurrence_context=command.occurrence_context,
                        graph=locked_graph,
                    )
                await _require_visible_definition_files(
                    locked_session,
                    files=self._files,
                    principal=principal,
                    policy=locked_policy,
                    items=items,
                )
                for action in required:
                    action_policy = (
                        await self._organization_projects.load_project_policy(
                            locked_session,
                            principal,
                            project_id,
                            action,
                        )
                    )
                    require_allowed(
                        await self._authorizer.evaluate_in_transaction(
                            locked_session, action_policy.request
                        )
                    )
                return True

            await activate_app_request_executor(session)

            def token_matches(current_epoch: int) -> bool:
                return matches_structure_version(
                    command.structure_version,
                    secret=settings.event_cursor_secret,
                    organization_id=organization_id,
                    project_id=project_id,
                    principal_user_id=principal.user_id,
                    epoch=current_epoch,
                )

            try:
                result = await execute_direct_operation(
                    session,
                    organization_id=organization_id,
                    project_id=project_id,
                    actor_user_id=principal.user_id,
                    command_kind=(items[0].kind if len(items) == 1 else "batch"),
                    items=items,
                    idempotency_key=intent_key,
                    captured_token_matches=token_matches,
                    plan_fingerprint=command.plan_fingerprint,
                    authorize_plan=authorize_locked_plan,
                    expected_removals={
                        body.usage_id: RemovalCounts(
                            is_last_place=body.is_last_place,
                            children_deleted=body.children_deleted,
                            children_kept=body.children_kept,
                            drafts=body.drafts,
                            open_asks=body.open_asks,
                        )
                        for body in command.removals
                    },
                    node_removal=self._node_removal,
                    operation_id=operation_id,
                )
            except ProductStructureExecutorError as error:
                raise _executor_error(error) from error

            post_snapshot = await load_structure_state(
                session,
                organization_id=organization_id,
                project_id=project_id,
            )
            focus: dict[str, object]
            if post_snapshot is None or post_snapshot.state is None:
                safe_result = {
                    **result,
                    "affected_definition_ids": [],
                    "affected_usage_ids": [],
                    "affected_parent_ids": [],
                }
                focus = {"kind": "refetch"}
            else:
                post_authority = await load_product_structure_authority(
                    session,
                    organization_id=organization_id,
                    project_id=project_id,
                )
                post_visible = await self._visible_definition_ids(
                    session,
                    principal,
                    visibility_policy,
                    organization_id,
                    project_id,
                    post_snapshot.state,
                    normalized_only=(
                        post_authority.normalized_only
                        if post_authority is not None
                        else False
                    ),
                )
                safe_result = _authorized_operation_result(
                    result,
                    state=post_snapshot.state,
                    visible_definition_ids=post_visible,
                )
                authorized_graph = _authorized_structure_graph(
                    post_snapshot.state, post_visible
                )
                focus = (
                    _resolve_operation_focus(
                        authorized_graph,
                        items=items,
                        origin_occurrence_path=origin_occurrence_path,
                        pre_state=authorization_state,
                        focus_target=result.get("focus_target"),
                    )
                    if result.get("state") == "completed"
                    and authorized_graph is not None
                    else {"kind": "refetch"}
                )

            return _operation_result_projection(
                safe_result,
                settings=settings,
                organization_id=organization_id,
                project_id=project_id,
                principal_user_id=principal.user_id,
                focus=focus,
            )

        return await self._run(principal, operation)

    async def get_structure_operation(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        operation_id: UUID,
    ) -> OperationResultProjection:
        """The authorized status projection of one stored operation."""

        async def operation(session: AsyncSession) -> OperationResultProjection:
            organization_id = self._active_org(principal)
            policy = await self._organization_projects.load_project_policy(
                session, principal, project_id, "files.read"
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            stored = (
                await session.execute(
                    select(ProductStructureOperation).where(
                        ProductStructureOperation.org_id == organization_id,
                        ProductStructureOperation.project_id == project_id,
                        ProductStructureOperation.id == operation_id,
                    )
                )
            ).scalar_one_or_none()
            if stored is None:
                raise VersionedApiError(
                    404, "OPERATION_NOT_FOUND", "Operation not found."
                )
            snapshot = await load_structure_state(
                session,
                organization_id=organization_id,
                project_id=project_id,
            )
            authority = await load_product_structure_authority(
                session,
                organization_id=organization_id,
                project_id=project_id,
            )
            visible: set[UUID] = set()
            if snapshot is not None and snapshot.state is not None:
                visible = await self._visible_definition_ids(
                    session,
                    principal,
                    policy,
                    organization_id,
                    project_id,
                    snapshot.state,
                    normalized_only=(
                        authority.normalized_only if authority is not None else False
                    ),
                )
            if stored.state == "completed" and stored.result is not None:
                settings = get_settings()
                focus: dict[str, object]
                item_rows = list(
                    (
                        await session.execute(
                            select(ProductStructureOperationItem)
                            .where(
                                ProductStructureOperationItem.operation_id == stored.id
                            )
                            .order_by(ProductStructureOperationItem.position)
                        )
                    ).scalars()
                )
                # Retired kinds (`duplicate` with R107, and `replace`,
                # `edit_usage`, `reorder`, `archive` with the Rebuild) are
                # history this read can no longer rebuild; the stored focus
                # target still answers for them.
                items = tuple(
                    item_from_payload(row.item_kind, dict(row.payload))
                    for row in item_rows
                    if row.item_kind not in RETIRED_ITEM_KINDS
                )
                if snapshot is not None and snapshot.state is not None:
                    result = _authorized_operation_result(
                        dict(stored.result),
                        state=snapshot.state,
                        visible_definition_ids=visible,
                    )
                    graph = _authorized_structure_graph(snapshot.state, visible)
                    focus = (
                        _resolve_operation_focus(
                            graph,
                            items=items,
                            focus_target=dict(stored.result).get("focus_target"),
                        )
                        if graph is not None
                        else {"kind": "refetch"}
                    )
                else:
                    # No snapshot to authorize against: redact rather than
                    # trust the stored lists.
                    result = {
                        **stored.result,
                        "affected_definition_ids": [],
                        "affected_parent_ids": [],
                        "affected_usage_ids": [],
                    }
                    focus = {"kind": "refetch"}
                return _operation_result_projection(
                    result,
                    settings=settings,
                    organization_id=organization_id,
                    project_id=project_id,
                    principal_user_id=principal.user_id,
                    focus=focus,
                )
            # A stored operation that never completed is a retired governed
            # one; its state and error code are all that is shown.
            return OperationResultProjection.model_validate(
                {
                    "operation_id": stored.id,
                    "state": stored.state,
                    "error_code": stored.error_code,
                }
            )

        return await self._run(principal, operation)

    async def _revision_lanes(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        visible: list[dict[str, object]],
    ) -> list[dict[str, object]]:
        """A lane for every visible row this read can produce one for.

        The id set is `_visible_tree`'s output, so a row this principal cannot
        see cannot have its version history returned. That is the authorization
        argument for folding the lanes into this read instead of giving them a
        route: there is no separate id list to filter, and therefore no filter
        to forget.

        **Empty and absent are different answers, and both are reachable.** A
        Part the batch covered with no nodes yet gets `nodes: []` — an empty
        lane, which is the right picture. A Part the batch could not produce at
        all is omitted, and the client draws that as an error.

        The second case is not hypothetical. `part_revision_lanes` filters
        `component_ref is not null` — mirroring `part_projection`, so the two
        reads cannot disagree about which Parts exist — and the tree projection
        does not. The sets are identical today and stop being identical the
        moment anything writes `component_ref`. Defaulting the absent case to
        `[]` would then draw "No versions yet" under a Part with a full history,
        which is a confident lie; omitting it draws "History unavailable", which
        is true.
        """
        lanes = await self._versions.part_revision_lanes(
            session,
            self._active_org(principal),
            [UUID(str(row["id"])) for row in visible],
        )
        return [
            {"part_id": part_id, "nodes": lanes[part_id]}
            for part_id in (UUID(str(row["id"])) for row in visible)
            if part_id in lanes
        ]

    async def get_part(
        self,
        principal: InteractiveUserPrincipal,
        *,
        part_id: UUID,
    ) -> PartProjection:
        async def operation(session: AsyncSession) -> PartProjection:
            target = await self._versions.part_lock_target(
                session,
                self._active_org(principal),
                part_id,
            )
            if target is None:
                raise VersionedApiError(
                    404, "RESOURCE_NOT_FOUND", "The requested part was not found."
                )
            policy = await self._organization_projects.load_project_policy(
                session, principal, target.project_id, "files.read", guest_scope={"part_id": part_id}
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            visible_file_ids = {
                file.id
                # Entitlement, not listing: a soft-deleted member must not flip
                # whether a Part is visible. Left out, deleting one file erased
                # its Part for everyone, org owner included.
                for file in await self._files.list_visible_files(
                    session, principal, policy, include_deleted=True
                )
            }
            projection = await self._versions.part_projection(
                session,
                self._active_org(principal),
                part_id,
                actor_user_id=principal.user_id,
            )
            if projection is None:
                raise VersionedApiError(
                    404, "RESOURCE_NOT_FOUND", "The requested part was not found."
                )
            if guest_scope(session) is not None:
                return guest_parts.sanitize_part(session, projection)
            result = PartProjection.model_validate(projection)
            # Backend-derived download capability (#77), set-wise: one query
            # answers every native and Related row of the read, and the client
            # never infers authority from role names. Members hold `files.read`
            # — the same rule `create_file_version_download` applies — while a
            # scoped collaborator needs `files.download` on the exact file.
            # Without authority the projection is absent, never a False the
            # client would have to reinterpret.
            downloadable_file_ids = await self._downloadable_file_ids(
                session, principal, policy, result
            )
            for node in result.nodes:
                for checkin in node.checkins:
                    for checkin_file in checkin.files:
                        if checkin_file.file_id in downloadable_file_ids:
                            checkin_file.can_download = True
                    for related_entry in checkin.related_files:
                        if related_entry.file_id in downloadable_file_ids:
                            related_entry.can_download = True
            summaries = await RepositoryReviewService(
                self._database,
                organization_projects=self._organization_projects,
                authorizer=self._authorizer,
                registry=self._registry,
            ).part_checkin_summaries(
                session, principal, project_id=result.project_id,
                checkin_ids=list({
                    checkin.id for node in result.nodes for checkin in node.checkins
                }),
            )
            if summaries is not None:
                for node in result.nodes:
                    for checkin in node.checkins:
                        checkin.review_summary = summaries.get(checkin.id)
            current_member_file_ids = (
                await self._versions.current_part_member_file_ids(
                    session,
                    self._active_org(principal),
                    [part_id],
                )
            ).get(part_id, set())
            # The empty-member test hides a memberless *leaf*: an empty set is a
            # subset of anything, so without it such a Part would be visible to
            # everyone. `part_members` is leaf-only by schema, so an Assembly's
            # member set is always empty and this test hid *every* Assembly —
            # which made the pinned-children read unreachable by any route.
            #
            # An Assembly is judged on its subtree instead, and by exactly the
            # rule the containment tree already uses: it survives if it holds a
            # readable leaf, or holds no leaf at all and so conceals nothing.
            # Reusing `_visible_tree` rather than restating that here is the
            # point — two answers to "can this caller see this Assembly" is how
            # the tree and the detail read come to disagree.
            if result.kind == "assembly":
                rows = await self._versions.project_tree_projection(
                    session, self._active_org(principal), result.project_id
                )
                if part_id in {UUID(str(row["id"])) for row in rows}:
                    visible = _visible_tree(
                        rows,
                        await self._versions.current_part_member_file_ids(
                            session,
                            self._active_org(principal),
                            _member_file_id_scope(rows),
                        ),
                        visible_file_ids,
                    )
                else:
                    # Absent, not hidden: a reused (or unplaced) Assembly has
                    # no single compatibility parent, so the project walk
                    # never reaches it. Judge it on its own subtree by the
                    # same rule rather than answering 404 for a Part that
                    # exists and is readable.
                    rows = await self._versions.project_tree_projection(
                        session,
                        self._active_org(principal),
                        result.project_id,
                        root_part_id=part_id,
                    )
                    visible = _anchored_visible_tree(
                        rows,
                        part_id,
                        await self._versions.current_part_member_file_ids(
                            session,
                            self._active_org(principal),
                            _member_file_id_scope(rows),
                        ),
                        visible_file_ids,
                    )
                shown = {UUID(str(row["id"])) for row in visible}
                if part_id not in shown:
                    raise VersionedApiError(
                        404, "RESOURCE_NOT_FOUND", "The requested part was not found."
                    )
                # The Assembly being visible does not make its contents visible.
                # `pinned_children` is read straight from `revision_children`, so
                # without this a file-scoped collaborator gets the name, part
                # number and revision of every child the tree just hid from them
                # — through the read that was opened up to make pins reachable.
                #
                # Derived from the same `_visible_tree` result rather than a
                # second rule: concealed children are in `rows` and not in
                # `shown`. A soft-deleted child is in neither, so the "Removed
                # since" row it renders as survives — that is the intended
                # rendering behaviour and the *only* case considered here.
                #
                # Not considered, and a gap change 06 inherits: a child that is
                # both concealed and soft-deleted has left `rows` entirely, so
                # it is not in `concealed` either and its name, part number and
                # revision go back to a file-scoped collaborator. Nothing writes
                # `parts.deleted_at` yet, which is the only reason this is
                # currently unreachable. Closing it needs the visibility
                # question asked from `part_members` rather than from the tree.
                concealed = {UUID(str(row["id"])) for row in rows} - shown
                if concealed:
                    for node in result.nodes:
                        node.pinned_children = [
                            child
                            for child in node.pinned_children
                            if child.child_part_id not in concealed
                        ]
                return result
            if not _part_leaf_visible(current_member_file_ids, visible_file_ids):
                raise VersionedApiError(
                    404, "RESOURCE_NOT_FOUND", "The requested part was not found."
                )
            return result

        return await self._run(principal, operation)

    async def _downloadable_file_ids(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        policy: Any,
        result: PartProjection,
    ) -> set[UUID]:
        """Which of this read's files the principal may actually download.

        Set-wise by construction: one scoped query over the read's file ids —
        never a policy evaluation per row. Mirrors the grant endpoints' own
        rule so the projected capability can never disagree with what
        `create_file_version_download` / `create_snapshot_file_download`
        would mint.
        """
        candidate_file_ids = tuple(
            sorted(
                {
                    entry.file_id
                    for node in result.nodes
                    for checkin in node.checkins
                    for entry in (*checkin.files, *checkin.related_files)
                },
                key=str,
            )
        )
        if not candidate_file_ids:
            return set()
        return await self._files.visible_file_ids_for_action(
            session,
            principal,
            policy,
            candidate_file_ids=candidate_file_ids,
            action_key="files.read",
            include_deleted=True,
        )

    async def list_file_versions(
        self,
        principal: InteractiveUserPrincipal,
        *,
        file_id: UUID,
    ) -> FileVersionPage:
        async def operation(session: AsyncSession) -> FileVersionPage:
            policy = await self._files.load_file_policy(
                session, principal, file_id, "files.read"
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            versions = await self._files.versions_for_files(
                session, self._active_org(principal), [file_id]
            )
            return FileVersionPage.model_validate(
                [self._files.version_payload(version) for version in versions[file_id]]
            )

        return await self._run(principal, operation)

    async def create_file_version_download(
        self,
        principal: InteractiveUserPrincipal,
        *,
        file_version_id: UUID,
    ) -> FileVersionDownloadProjection:
        from app.services.content_urls import content_url_ttl, verify_content_url_lifetime

        async def operation(session: AsyncSession) -> tuple[UUID, str, str, int, str, Any]:
            target = await self._files.file_version_target(
                session, self._active_org(principal), file_version_id
            )
            if target is None:
                raise VersionedApiError(
                    404, "RESOURCE_NOT_FOUND", "The requested resource was not found."
                )
            policy = await self._files.load_file_policy(
                session, principal, target.file.id, "files.read"
            )
            policy = scope_file_version_policy(session, policy, file_version_id)
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            return (
                target.version.id,
                target.file.name,
                target.version.storage_path,
                content_url_ttl(policy, 3600),
                target.file.file_type,
                policy,
            )

        version_id, file_name, storage_path, ttl, file_type, policy = await self._run(principal, operation)
        if self._storage is None:
            raise VersionedApiError(
                503,
                "VERSION_UNAVAILABLE",
                "Version services are temporarily unavailable.",
            )
        try:
            signed_url = await to_thread(
                partial(
                    self._storage.create_signed_url,
                    "drawings",
                    storage_path,
                    ttl,
                    # A file of type `other` is handed over as an attachment,
                    # never rendered in the page (R336); every other type is
                    # asked for exactly as it always was.
                    **({"download": True} if file_type == "other" else {}),
                )
            )
        except Exception as error:
            raise VersionedApiError(
                503,
                "VERSION_STORAGE_UNAVAILABLE",
                "The file version could not be opened right now.",
            ) from error
        verify_content_url_lifetime(policy, ttl)
        return FileVersionDownloadProjection(
            file_version_id=version_id,
            file_name=file_name,
            signed_download_url=signed_url,
            expires_at=datetime.now(UTC).replace(microsecond=0) + timedelta(seconds=ttl),
        )

    async def create_snapshot_file_download(
        self,
        principal: InteractiveUserPrincipal,
        *,
        part_id: UUID,
        checkin_id: UUID,
        file_version_id: UUID,
    ) -> FileVersionDownloadProjection:
        from app.services.content_urls import content_url_ttl, verify_content_url_lifetime

        async def operation(session: AsyncSession) -> tuple[UUID, str, str, str, Any]:
            organization_id = self._active_org(principal)
            # Native check-in file first: the immutable fileset stays the
            # primary target of this grant. The native target is never
            # reused as Related authorization — a supplemental association
            # resolves through its own active-association-aware target below.
            target = await self._versions.snapshot_file_target(
                session,
                organization_id,
                part_id=part_id,
                checkin_id=checkin_id,
                file_version_id=file_version_id,
            )
            if target is None and guest_scope(session) is not None:
                release = (await session.execute(select(Node).where(
                    Node.part_id == part_id, Node.promoted_checkin_id == checkin_id))).scalar_one_or_none()
                if release is not None and guest_scope(session).expiry(part_id=part_id,
                        release_node_id=release.id, file_version_id=file_version_id) is not None:
                    target = await self._versions.historical_file_version_target(session, organization_id, file_version_id)
            if target is None:
                related_target = await self._versions.related_snapshot_file_target(
                    session,
                    organization_id,
                    part_id=part_id,
                    checkin_id=checkin_id,
                    file_version_id=file_version_id,
                )
                if related_target is None:
                    raise VersionedApiError(
                        404,
                        "RESOURCE_NOT_FOUND",
                        "The requested resource was not found.",
                    )
                target = related_target
            # Exact-scope file authorization — identical to the native
            # snapshot grant: members' read authority.
            policy = await self._files.load_file_policy(
                session,
                principal,
                target.file.id,
                "files.read",
                include_deleted=True,
            )
            policy = scope_file_version_policy(session, policy, file_version_id, part_id=part_id)
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            return (
                target.version.id,
                target.file.name,
                target.version.storage_path,
                target.file.file_type,
                policy,
            )

        version_id, file_name, storage_path, file_type, policy = await self._run(principal, operation)
        if self._storage is None:
            raise VersionedApiError(
                503,
                "VERSION_UNAVAILABLE",
                "Version services are temporarily unavailable.",
            )
        ttl = content_url_ttl(policy, 3600)
        try:
            signed_url = await to_thread(
                partial(
                    self._storage.create_signed_url,
                    "drawings",
                    storage_path,
                    ttl,
                    **({"download": True} if file_type == "other" else {}),
                )
            )
        except Exception as error:
            raise VersionedApiError(
                503,
                "VERSION_STORAGE_UNAVAILABLE",
                "The file version could not be opened right now.",
            ) from error
        verify_content_url_lifetime(policy, ttl)
        return FileVersionDownloadProjection(
            file_version_id=version_id,
            file_name=file_name,
            signed_download_url=signed_url,
            expires_at=datetime.now(UTC).replace(microsecond=0) + timedelta(seconds=ttl),
        )

    async def file_version_part_contexts(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        file_version_id: UUID,
    ) -> FileVersionPartContextsProjection:
        async def operation(session: AsyncSession) -> FileVersionPartContextsProjection:
            organization_id = self._active_org(principal)
            target = await self._versions.historical_file_version_target(
                session,
                organization_id,
                file_version_id,
            )
            if target is None or target.project_id != project_id:
                raise VersionedApiError(
                    404,
                    "RESOURCE_NOT_FOUND",
                    "The file version was not found.",
                )
            policy = await self._files.load_file_policy(
                session,
                principal,
                target.file.id,
                "files.read",
                include_deleted=True,
            )
            policy = scope_file_version_policy(session, policy, file_version_id)
            require_allowed(
                await self._authorizer.evaluate_in_transaction(
                    session,
                    policy.request,
                )
            )
            contexts = await self._versions.file_version_part_contexts(
                session,
                organization_id,
                project_id=project_id,
                file_version_id=file_version_id,
            )
            if guest_scope(session) is not None:
                contexts = [item for item in contexts if guest_scope(session).expiry(
                    part_id=item["part_id"], release_node_id=item["node_id"], file_version_id=file_version_id)]
            visible_file_ids = {
                file.id
                for file in await self._files.list_visible_files(
                    session,
                    principal,
                    policy.project_policy,
                    include_deleted=True,
                )
            }
            context_part_ids = {UUID(str(context["part_id"])) for context in contexts}
            current_member_ids = await self._versions.current_part_member_file_ids(
                session,
                organization_id,
                list(context_part_ids),
            )
            visible_part_ids = {
                part_id
                for part_id in context_part_ids
                if _part_leaf_visible(current_member_ids.get(part_id), visible_file_ids)
            }
            return FileVersionPartContextsProjection.model_validate(
                {
                    "project_id": project_id,
                    "file_id": target.file.id,
                    "file_version_id": target.version.id,
                    "contexts": [
                        context
                        for context in contexts
                        if UUID(str(context["part_id"])) in visible_part_ids
                    ],
                }
            )

        return await self._run(principal, operation)

    async def get_project_version_display(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
    ) -> VersionDisplayProjection:
        async def operation(session: AsyncSession) -> VersionDisplayProjection:
            policy = await self._organization_projects.load_project_policy(
                session, principal, project_id, "files.read"
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            return VersionDisplayProjection.model_validate(
                await self._versions.version_display(
                    session,
                    self._active_org(principal),
                    project_id,
                    visible_file_ids={
                        file.id
                        for file in await self._files.list_visible_files(
                            session, principal, policy
                        )
                    },
                )
            )

        return await self._run(principal, operation)

    async def get_viewer_preferences(
        self,
        principal: InteractiveUserPrincipal,
        *,
        file_version_id: UUID,
    ) -> ViewerPreferences:
        async def operation(session: AsyncSession) -> ViewerPreferences:
            target = await self._version_target(session, principal, file_version_id)
            await self._authorize_file(session, principal, target.file.id, "files.read")
            return ViewerPreferences(
                viewer_prefs=await self._versions.viewer_preferences(
                    session,
                    self._active_org(principal),
                    principal.user_id,
                    file_version_id,
                )
            )

        return await self._run(principal, operation)

    async def put_viewer_preferences(
        self,
        principal: InteractiveUserPrincipal,
        *,
        file_version_id: UUID,
        command: SaveViewerPreferencesCommand,
    ) -> ViewerPreferences:
        async def operation(session: AsyncSession) -> ViewerPreferences:
            target = await self._version_target(session, principal, file_version_id)
            await self._authorize_file(session, principal, target.file.id, "files.read")
            await activate_app_request_executor(session)
            await self._version_target(session, principal, file_version_id)
            # The CAD viewer's per-file choices (cad-lab-port-v2 3.10, D9): the `cad` key is
            # checked and merged field by field, and the person's other tabs are told.
            cad = None
            cad_clear: list[str] = []
            others = dict(command.viewer_prefs)
            if "cad" in others:
                try:
                    cad, cad_clear = CadViewerFileSettingsPatch.model_validate(others.pop("cad")).split_sent()
                except ValidationError as error:
                    raise VersionedApiError(
                        422, "invalid_request", "The CAD viewer choices are not valid.",
                        {"field": "viewer_prefs.cad", "fields": [
                            {"field": ".".join(map(str, item["loc"])), "code": item["type"], "message": item["msg"]}
                            for item in error.errors()]},
                    ) from None
            viewer_prefs = None
            if others or cad is None:
                viewer_prefs = await self._versions.put_viewer_preferences(
                    session, self._active_org(principal), principal.user_id, file_version_id, others,
                )
            if cad is not None:
                viewer_prefs = await self._versions.merge_cad_viewer_preferences(
                    session, self._active_org(principal), principal.user_id, file_version_id, cad, cad_clear,
                )
                await append_cad_viewer_settings_changed(
                    session, org_id=self._active_org(principal), user_id=principal.user_id, scope="file",
                    file_version_id=file_version_id, operation_id=uuid4(),
                )
            return ViewerPreferences(viewer_prefs=viewer_prefs)

        return await self._run(principal, operation)

    async def get_part_viewer_preferences(
        self,
        principal: InteractiveUserPrincipal,
        *,
        part_id: UUID,
    ) -> ViewerPreferences:
        async def operation(session: AsyncSession) -> ViewerPreferences:
            target = await self._versions.part_lock_target(
                session,
                self._active_org(principal),
                part_id,
            )
            if target is None:
                raise VersionedApiError(
                    404, "RESOURCE_NOT_FOUND", "The requested part was not found."
                )
            policy = await self._organization_projects.load_project_policy(
                session, principal, target.project_id, "files.read", guest_scope={"part_id": part_id}
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            return ViewerPreferences(
                viewer_prefs=await self._versions.part_viewer_preferences(
                    session,
                    self._active_org(principal),
                    principal.user_id,
                    part_id,
                )
            )

        return await self._run(principal, operation)

    async def put_part_viewer_preferences(
        self,
        principal: InteractiveUserPrincipal,
        *,
        part_id: UUID,
        command: SaveViewerPreferencesCommand,
    ) -> ViewerPreferences:
        async def operation(session: AsyncSession) -> ViewerPreferences:
            target = await self._versions.part_lock_target(
                session,
                self._active_org(principal),
                part_id,
            )
            if target is None:
                raise VersionedApiError(
                    404, "RESOURCE_NOT_FOUND", "The requested part was not found."
                )
            policy = await self._organization_projects.load_project_policy(
                session, principal, target.project_id, "files.read"
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            await activate_app_request_executor(session)
            return ViewerPreferences(
                viewer_prefs=await self._versions.put_part_viewer_preferences(
                    session,
                    self._active_org(principal),
                    principal.user_id,
                    part_id,
                    command.viewer_prefs,
                )
            )

        return await self._run(principal, operation)

    async def _authorize_file(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        file_id: UUID,
        action_key: str,
    ) -> Any:
        policy = await self._files.load_file_policy(
            session, principal, file_id, action_key
        )
        require_allowed(
            await self._authorizer.evaluate_in_transaction(session, policy.request)
        )
        if policy.file is None:
            raise VersionedApiError(
                404, "RESOURCE_NOT_FOUND", "The file was not found."
            )
        return policy.file

    async def _version_target(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        file_version_id: UUID,
    ) -> Any:
        target = await self._files.file_version_target(
            session, self._active_org(principal), file_version_id
        )
        if target is None:
            raise VersionedApiError(
                404, "RESOURCE_NOT_FOUND", "The file version was not found."
            )
        return target

    @staticmethod
    def _active_org(principal: InteractiveUserPrincipal) -> UUID:
        if principal.requested_org_id is None:
            raise VersionedApiError(
                403,
                "ORG_CONTEXT_NOT_AVAILABLE",
                "That organization is not available to this account.",
            )
        return principal.requested_org_id
