"""Normalized Product Structure read and command DTOs (change 3).

Every command schema rejects unknown fields outright: a permissively parsed
importer field or misspelled precondition must be a 422, never a silently
ignored side channel. Read projections carry only authorization-filtered,
endpoint-complete facts and the opaque `structure_version` token.
"""

from __future__ import annotations

from typing import Annotated, Literal, TypeAlias, Union
from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.drafts import DraftSummaryProjection
from app.schemas.parts import (
    MAX_STARTING_REVISION,
    PartKind,
    PartRevisionLaneProjection,
    RelatedFileClassification,
)


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class _ProjectionModel(BaseModel):
    model_config = ConfigDict(extra="allow")


# ---------------------------------------------------------------------------
# Reads
# ---------------------------------------------------------------------------


class RevisionFilesProjection(_ProjectionModel):
    model: Literal["ready", "converting", "failed"] | None = None
    drawing: bool = False


class StructureDefinitionProjection(_ProjectionModel):
    identity_version: str = Field(pattern=r"^[1-9][0-9]{0,18}$")
    part_id: UUID
    kind: PartKind
    name: str
    part_number: str | None = None
    current_release_id: UUID | None = None
    revision_number: int | None = None
    has_open_change: bool
    archived: bool
    unplaced: bool
    member_file_count: int | None = None
    released_at: datetime | None = None
    # Catalog/Where Used truth. `unplaced` above deliberately keeps its
    # narrower compatibility meaning (zero live incoming usages); these
    # fields distinguish that from zero root-reachable Product Tree use.
    product_usage_status: Literal["in_product", "not_used_in_product", "redacted"] = (
        "redacted"
    )
    product_occurrence_count: int | None = None
    direct_usage_count: int | None = None
    distinct_parent_count: int | None = None
    used_in_unplaced_assembly: bool | None = None
    archive_eligible: bool = False
    archive_blocker_codes: list[str] = Field(default_factory=list)
    # Whether the node's first revision's files may still change: only on
    # that revision, which is Rev 1 unless the node was born at another
    # (R334), while no draft is from it and nothing was released after it
    # (R196, R223, R239).
    files_editable: bool
    # Open Blockers on the node's current revision, the one the master and an
    # unplaced node show (R118); each place counts its own shown revision.
    open_blocker_count: int = Field(ge=0)
    # Open issues of every kind on that same revision, Blockers included: the
    # stage draws a node's door only when it holds one.
    open_issue_count: int = Field(ge=0)
    # The node's live drafts, the same summary the revisions read lists (10-drafts).
    drafts: list[DraftSummaryProjection]
    # Which files the node's current revision holds (01g): the stage's Open 3D
    # and Open 2D rows and the card's own open button. `model` is null without
    # a 3D model, else "ready", "converting" or "failed"; `drawing` says
    # whether a 2D drawing exists.
    revision_files: RevisionFilesProjection = Field(
        default_factory=lambda: RevisionFilesProjection()
    )


class StructureUsageProjection(_ProjectionModel):
    quantity: int = Field(ge=1, le=2147483647)
    usage_id: UUID
    parent_assembly_part_id: UUID
    child_part_id: UUID
    occurrence_name: str | None = None
    reference_designator: str | None = None
    local_transform: list[float]
    sort_order: int
    row_version: int
    # The revision this place is pinned to; null follows the latest (R249).
    pinned_release_node_id: UUID | None
    # The revision this place shows: its pin, else the node's latest (R250).
    shown_release_node_id: UUID | None
    shown_revision_number: int | None
    # Open Blockers on the revision this place shows (R118; principle 8).
    open_blocker_count: int = Field(ge=0)
    # Open issues of every kind on the revision this place shows.
    open_issue_count: int = Field(ge=0)
    # Which files the revision this place shows holds (01g), the same shape
    # as the definition's `revision_files`: a place pinned to an older
    # revision opens that revision's model and drawing.
    shown_revision_files: RevisionFilesProjection = Field(
        default_factory=lambda: RevisionFilesProjection()
    )


class StructurePinProjection(_ProjectionModel):
    quantity: int = Field(ge=1, le=2147483647)
    release_node_id: UUID
    usage_id: UUID
    parent_assembly_part_id: UUID
    child_part_id: UUID
    child_release_node_id: UUID
    occurrence_name: str | None = None
    reference_designator: str | None = None
    local_transform: list[float]
    sort_order: int
    usage_row_version: int


from app.schemas.guest_scope import GuestScopeRoot


class ProductStructureProjection(_ProjectionModel):
    guest_scope: bool = False
    roots: list[GuestScopeRoot] = Field(default_factory=list)
    root_part_id: UUID
    structure_version: str
    definitions: list[StructureDefinitionProjection]
    usages: list[StructureUsageProjection]
    pins: list[StructurePinProjection]
    # Present only for `include=revisions` — one lane per visible definition,
    # the same fold (and the same None-vs-[] distinction) the legacy tree
    # read serves, so the occurrence tree costs no extra request.
    revisions: list[PartRevisionLaneProjection] | None = None


class WhereUsedProjection(_ProjectionModel):
    part_id: UUID
    structure_version: str
    direct_usages: list[StructureUsageProjection]
    # Every returned path is fully visible; hidden paths are omitted without
    # a delta, so the visible count is the only count there is.
    occurrence_paths: list[list[UUID]]
    visible_path_count: int
    direct_usage_count: int | None = None
    distinct_parent_count: int | None = None
    product_occurrence_count: int | None = None
    direct_parent_part_ids: list[UUID] = Field(default_factory=list)
    unplaced_parent_part_ids: list[UUID] = Field(default_factory=list)
    redaction_status: Literal["none", "withheld"]
    truncated: bool
    # Resume bookmark for the next canonical-order page; bound to the epoch
    # behind `structure_version`, so a mutation in between yields a clean 409
    # instead of a silently shifted page. None on the final page.
    next_cursor: str | None = None


# ---------------------------------------------------------------------------
# Command items (strict; closed kinds)
# ---------------------------------------------------------------------------


class DefinitionSourceProvenanceBody(_StrictModel):
    """Traceability only; `definition_id` remains the Kyumi identity."""

    source_kind: Literal["manual", "model_structure"]
    source_file_version_id: UUID | None = None
    source_manifest_version: Annotated[int, Field(ge=1)] | None = None
    external_definition_key: (
        Annotated[str, Field(min_length=1, max_length=500)] | None
    ) = None

    @model_validator(mode="after")
    def validate_source_fields(self) -> DefinitionSourceProvenanceBody:
        external = (
            self.source_file_version_id,
            self.source_manifest_version,
            self.external_definition_key,
        )
        if self.source_kind == "manual" and any(
            value is not None for value in external
        ):
            raise ValueError("manual provenance cannot carry external keys")
        if self.source_kind == "model_structure" and any(
            value is None for value in external
        ):
            raise ValueError(
                "model_structure provenance requires its source file, "
                "manifest version, and external definition key"
            )
        return self


class UsageSourceProvenanceBody(_StrictModel):
    """Traceability only; `usage_id` remains the Kyumi placement identity."""

    source_kind: Literal["manual", "model_structure"]
    source_file_version_id: UUID | None = None
    source_manifest_version: Annotated[int, Field(ge=1)] | None = None
    external_usage_key: Annotated[str, Field(min_length=1, max_length=500)] | None = (
        None
    )
    external_occurrence_path: list[
        Annotated[str, Field(min_length=1, max_length=500)]
    ] = Field(default_factory=list, max_length=64)

    @model_validator(mode="after")
    def validate_source_fields(self) -> UsageSourceProvenanceBody:
        external = (
            self.source_file_version_id,
            self.source_manifest_version,
            self.external_usage_key,
        )
        if self.source_kind == "manual" and (
            any(value is not None for value in external)
            or self.external_occurrence_path
        ):
            raise ValueError("manual provenance cannot carry external keys")
        if self.source_kind == "model_structure" and (
            any(value is None for value in external)
            or not self.external_occurrence_path
        ):
            raise ValueError(
                "model_structure provenance requires its source file, "
                "manifest version, external usage key, and occurrence path"
            )
        return self


class RelatedFileItemBody(_StrictModel):
    file_version_id: UUID
    classification: RelatedFileClassification = "others"


class CreateDefinitionItemBody(_StrictModel):
    kind: Literal["create_definition"]
    name: Annotated[str, Field(min_length=1, max_length=300)]
    definition_kind: PartKind
    definition_id: UUID
    part_number: Annotated[str, Field(max_length=100)] | None = None
    file_ids: list[UUID] = Field(default_factory=list, max_length=50)
    provenance: DefinitionSourceProvenanceBody | None = None
    # The number the node is born at (R334); earlier numbers never existed,
    # and the ceiling keeps room for every up-rev after it.
    starting_revision: Annotated[int, Field(ge=1, le=MAX_STARTING_REVISION)] = 1
    # The related files it is born with, on its first revision (R336).
    related: list[RelatedFileItemBody] = Field(default_factory=list, max_length=50)


class PlaceItemBody(_StrictModel):
    kind: Literal["place"]
    parent_part_id: UUID
    child_part_id: UUID
    usage_id: UUID
    occurrence_name: Annotated[str, Field(max_length=300)] | None = None
    reference_designator: Annotated[str, Field(max_length=100)] | None = None
    local_transform: list[float] | None = Field(
        default=None, min_length=16, max_length=16
    )
    sort_order: int | None = None
    provenance: UsageSourceProvenanceBody | None = None
    # The revision this place shows; null follows the latest (R249, R250).
    pinned_release_node_id: UUID | None = None


class PinItemBody(_StrictModel):
    """"Use revision…" on one place: a released revision of the placed node,
    or null to follow the latest again (R252, R253)."""

    kind: Literal["pin"]
    usage_id: UUID
    expected_row_version: Annotated[int, Field(ge=1)]
    pinned_release_node_id: UUID | None


class MoveItemBody(_StrictModel):
    kind: Literal["move"]
    usage_id: UUID
    destination_parent_part_id: UUID
    expected_row_version: Annotated[int, Field(ge=1)]


class RemoveItemBody(_StrictModel):
    """Remove one place; at the node's last place the node goes with every
    child placed nowhere else (R76, R213, R243)."""

    kind: Literal["remove"]
    usage_id: UUID
    expected_row_version: Annotated[int, Field(ge=1)]


# `duplicate`, `replace`, `edit_usage`, `reorder` and `archive` are retired:
# a body naming one answers 422 (contract section 4.1).
OperationItemBody: TypeAlias = Annotated[
    Union[
        CreateDefinitionItemBody,
        PlaceItemBody,
        PinItemBody,
        MoveItemBody,
        RemoveItemBody,
    ],
    Field(discriminator="kind"),
]


class RemovalCountsBody(_StrictModel):
    """One remove's preview, sent back with the remove: what its confirm
    showed (R143). A last place needs it; numbers that moved answer 409
    `stale_target` with the numbers as they stand."""

    usage_id: UUID
    is_last_place: bool
    children_deleted: Annotated[int, Field(ge=0)]
    children_kept: Annotated[int, Field(ge=0)]
    drafts: Annotated[int, Field(ge=0)]
    open_asks: Annotated[int, Field(ge=0)]


class OperationPreviewCommand(_StrictModel):
    items: list[OperationItemBody] = Field(min_length=1, max_length=50)
    # Interaction context only: validated against the live graph, used to
    # split inside/outside impact, never a durable mutation target.
    # An empty path addresses the product root. Non-empty paths carry the
    # initiating occurrence and are validated against the live graph.
    occurrence_context: list[UUID] | None = Field(default=None, max_length=64)


class OperationExecuteCommand(OperationPreviewCommand):
    model_config = ConfigDict(
        extra="forbid",
        json_schema_extra={
            "required": [
                "execution_contract",
                "items",
                "structure_version",
                "plan_fingerprint",
            ]
        },
    )
    execution_contract: Literal["direct-v1"] | None = None
    structure_version: Annotated[str, Field(min_length=8, max_length=200)]
    plan_fingerprint: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
    removals: list[RemovalCountsBody] = Field(default_factory=list, max_length=50)


class OperationBlockerProjection(_ProjectionModel):
    code: str
    part_id: UUID | None = None
    usage_id: UUID | None = None


class AffectedParentProjection(_ProjectionModel):
    parent_part_id: UUID
    expected_release_id: UUID | None


class AssemblyImpactProjection(_ProjectionModel):
    parent_part_id: UUID
    direct_usage_effect_count: int
    expanded_occurrence_count: int | None = None
    outside_branch_occurrence_count: int | None = None


class RemovalPreviewProjection(_ProjectionModel):
    """What one remove takes (R112, R143, R243): at a last place the node, the
    children that go with it, the children that stay where they are also
    used, and the node's drafts and open asks; elsewhere only the one place."""

    usage_id: UUID
    is_last_place: bool
    children_deleted: int
    children_kept: int
    drafts: int
    open_asks: int


class OperationPreviewProjection(_ProjectionModel):
    structure_version: str
    plan_fingerprint: str
    required_actions: list[str]
    missing_actions: list[str]
    affected_parents: list[AffectedParentProjection]
    captured_usage_versions: dict[UUID, int]
    blockers: list[OperationBlockerProjection]
    # Authorized impact split. Outside ancestors the caller cannot see are
    # counted in `redacted_outside_count`, never named.
    inside_part_ids: list[UUID]
    outside_ancestor_part_ids: list[UUID]
    redacted_outside_count: int
    assembly_impacts: list[AssemblyImpactProjection] = Field(default_factory=list)
    impact_redaction_status: Literal["none", "withheld"]
    # One row per remove item, in item order; the remove's second confirm
    # reads it (R143).
    removals: list[RemovalPreviewProjection]


class OperationFocusProjection(_ProjectionModel):
    kind: Literal[
        "preserve_origin",
        "parent",
        "usage",
        "occurrence",
        "occurrence_choices",
        "catalog",
        "refetch",
    ]
    part_id: UUID | None = None
    usage_id: UUID | None = None
    occurrence_path: list[UUID] | None = None
    occurrence_paths: list[list[UUID]] | None = None


class OperationResultProjection(_ProjectionModel):
    operation_id: UUID
    state: Literal["pending", "completed", "conflicted", "terminated"]
    structure_version: str | None = None
    affected_definition_ids: list[UUID] = Field(default_factory=list)
    affected_usage_ids: list[UUID] = Field(default_factory=list)
    affected_parent_ids: list[UUID] = Field(default_factory=list)
    focus: OperationFocusProjection | None = None
    error_code: str | None = None
