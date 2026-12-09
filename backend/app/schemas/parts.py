from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal, TypeAlias
from uuid import UUID

from app.schemas.structure_captures import StructureSnapshotState

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    RootModel,
    field_validator,
    model_validator,
)
from pydantic.json_schema import SkipJsonSchema

from app.api.contracts import VersionedApiError
from app.schemas.revision_tags import RevisionTag, validate_revision_tags


PartKind: TypeAlias = Literal["part", "assembly"]
PartMemberRole: TypeAlias = Literal["drawing", "model"]
PartNodeKind: TypeAlias = Literal["change", "release"]
# Why a revision exists. An Assembly revision has no fileset, so without a
# stated cause it cannot explain itself in a version graph.
#
# Kept in step with `nodes_release_reason_valid`. New releases are written
# `baseline` (part_membership) or `checkin` (part_checkins, part_releases);
# `freeze` and `structural` are history the rebuild stopped writing, still
# read. A reason the database permits and this refuses is a 500 on an ordinary
# read of a Part.
PartReleaseReason: TypeAlias = Literal["baseline", "checkin", "freeze", "structural"]


class _ProjectionModel(BaseModel):
    model_config = ConfigDict(extra="allow")


class PartMemberProjection(_ProjectionModel):
    file_id: UUID
    role: PartMemberRole
    file_name: str
    file_type: Literal["pdf", "image", "cad", "other"]
    current_version_id: UUID | None = None
    added_by: UUID | None = None
    added_at: datetime


class PartCheckinFileProjection(_ProjectionModel):
    file_id: UUID
    file_version_id: UUID
    role: PartMemberRole
    content_hash: str = Field(pattern=r"^[0-9a-f]{64}$")
    file_name: str
    file_type: Literal["pdf", "image", "cad", "other"]
    version_number: int = Field(ge=1)
    mime_type: str
    created_at: datetime
    file_deleted_at: datetime | None = None
    # API-owned projection (#63): the persisted size and uploader identity for
    # this exact file version, so the Files rows need no profile join and no
    # per-row fetch. `can_download` is projected only when the backend derives
    # download authority for this principal — a viewer without it gets no
    # capability at all (absent, not a defaulted False).
    size_bytes: int | None = Field(default=None, ge=0)
    uploaded_by: UUID | None = None
    uploader_name: str | None = None
    can_download: bool | None = None


RelatedFileClassification: TypeAlias = Literal[
    "analysis", "test", "datasheet", "photo", "document", "others"
]

# The highest revision a node may be born at (R334). Far past any real part's
# history, and far below the column's own ceiling, so the next up-rev (the
# highest plus one) always has room.
MAX_STARTING_REVISION = 9999
STARTING_REVISION_LINE = (
    f"Starting revision is a whole number, 1 to {MAX_STARTING_REVISION}."
)


class RelatedFileProjection(_ProjectionModel):
    """One active supplemental (Related) association of a Check-in.

    Every rendered value — classification, provenance, display name, size,
    uploader identity, download capability — comes from this backend
    projection of the single Part read; the frontend performs no profile
    joins and no per-row fetches. `can_download` follows the same
    absent-without-authority rule as the native file rows.
    """

    association_id: UUID
    file_id: UUID
    file_version_id: UUID
    classification: RelatedFileClassification
    file_name: str
    file_type: Literal["pdf", "image", "cad", "other"]
    version_number: int = Field(ge=1)
    mime_type: str
    size_bytes: int = Field(ge=0)
    uploaded_by: UUID | None = None
    uploader_name: str | None = None
    associated_by: UUID
    associated_at: datetime
    associated_operation_id: UUID
    file_deleted_at: datetime | None = None
    can_download: bool | None = None


class PartFileVersionContextProjection(_ProjectionModel):
    part_id: UUID
    part_name: str
    node_id: UUID
    node_kind: PartNodeKind
    node_label: str | None = None
    node_state: str
    checkin_id: UUID
    checkin_seq: int = Field(ge=1)
    checkin_note: str
    checked_in_at: datetime


class FileVersionPartContextsProjection(_ProjectionModel):
    project_id: UUID
    file_id: UUID
    file_version_id: UUID
    contexts: list[PartFileVersionContextProjection] = Field(default_factory=list)


class PartCheckinSummaryProjection(_ProjectionModel):
    id: UUID
    seq: int = Field(ge=1)
    note: str
    checked_in_by: UUID
    author_name: str | None = None
    checked_in_at: datetime
    proposed_part_number: str | None = None
    tags: list[RevisionTag] = Field(default_factory=list, max_length=8)
    files: list[PartCheckinFileProjection] = Field(default_factory=list)
    # The separate Related group (#64): active supplemental associations of
    # this exact Check-in, projected by the same read. Empty until something
    # is associated — never omitted.
    related_files: list[RelatedFileProjection] = Field(default_factory=list)
    # Reviews are injected by the reviews slice. Keeping a nullable placeholder
    # makes the aggregate contract explicit without creating a second owner.
    review_summary: dict[str, Any] | None = None

    @field_validator("tags")
    @classmethod
    def validate_tags(cls, value: list[RevisionTag]) -> list[RevisionTag]:
        return validate_revision_tags(value)


class PartPinnedChildProjection(_ProjectionModel):
    """One child of an Assembly, at the revision that Assembly revision pinned.

    `child_deleted_at` is carried rather than filtered: the pin is history, so a
    child later removed from the live composition still resolves and displays
    here — the client renders it as no longer current instead of dropping a row
    out of a frozen list.
    """

    quantity: int = Field(ge=1, le=2147483647)
    child_part_id: UUID
    child_name: str
    child_kind: PartKind
    child_part_number: str | None = None
    child_release_node_id: UUID
    child_revision_number: int | None = Field(default=None, ge=1)
    child_deleted_at: datetime | None = None
    # Usage-aware Assembly history. Legacy revision_children rows omit these
    # values; normalized assembly_revision_usages rows preserve one immutable
    # placement snapshot per Usage, including parallel placements of the same
    # child definition.
    usage_id: UUID | None = None
    occurrence_name: str | None = None
    reference_designator: str | None = None
    local_transform: list[float] | None = Field(
        default=None, min_length=16, max_length=16
    )
    sort_order: int | None = Field(default=None, ge=0)
    usage_row_version: int | None = Field(default=None, ge=1)


class PartNodeProjection(_ProjectionModel):
    structure_snapshot_state: StructureSnapshotState
    id: UUID
    kind: PartNodeKind
    parent_id: UUID | None = None
    label: str | None = None
    state: str
    path: Literal["fast", "governed"] | None = None
    based_on_release_id: UUID | None = None
    revision_number: int | None = Field(default=None, ge=1)
    release_reason: PartReleaseReason | None = None
    # Empty for a leaf revision, whose content is its fileset, and for an
    # Assembly's Revision 1, which is an empty pin set by definition.
    pinned_children: list[PartPinnedChildProjection] = Field(default_factory=list)
    promoted_checkin_id: UUID | None = None
    incorporates_node_id: UUID | None = None
    released_at: datetime | None = None
    released_by: UUID | None = None
    archived_at: datetime | None = None
    archive_reason: str | None = None
    created_by: UUID | None = None
    author_name: str | None = None
    created_at: datetime
    updated_at: datetime
    checkins: list[PartCheckinSummaryProjection] = Field(default_factory=list)


class PartCurrentReleaseProjection(_ProjectionModel):
    id: UUID
    label: str | None = None
    revision_number: int = Field(ge=1)
    state: str
    released_at: datetime
    released_by: UUID | None = None
    # Null on an assembly. Every Part is born at Revision 1, and an assembly's
    # baseline is an empty pin set rather than a promoted check-in — it has no
    # fileset to promote. `PartNodeProjection` already allowed this; this model
    # did not, so the first assembly with a current release failed validation.
    promoted_checkin_id: UUID | None = None


class PartSummaryProjection(_ProjectionModel):
    identity_version: str = Field(pattern=r"^[1-9][0-9]{0,18}$")
    id: UUID
    project_id: UUID
    name: str
    description: str | None = None
    kind: PartKind = "part"
    parent_part_id: UUID | None = None
    part_number: str | None = None
    current_release_id: UUID | None = None
    created_by: UUID | None = None
    created_at: datetime
    updated_at: datetime
    members: list[PartMemberProjection] = Field(default_factory=list)


class PartProjection(PartSummaryProjection):
    current_release: PartCurrentReleaseProjection | None = None
    nodes: list[PartNodeProjection] = Field(default_factory=list)


class PartPage(RootModel[list[PartSummaryProjection]]):
    pass


class NodeFileBody(BaseModel):
    """One file a new node takes onto its first revision (R69, R111, R338):
    the model, the drawing, or one of each."""

    model_config = ConfigDict(extra="forbid")

    slot: PartMemberRole
    file_version_id: UUID


class NodeRelatedFileBody(BaseModel):
    """One related file a new node takes onto its first revision (R336): the
    file version already uploaded, and which of the six kinds it is."""

    model_config = ConfigDict(extra="forbid")

    file_version_id: UUID
    classification: RelatedFileClassification = "others"


class CreateNodeCommand(BaseModel):
    """A new part or component under a parent, born at its starting revision
    (R69, R111, R216, R217, R334).

    The kind is set here and never edited (R53); names repeat, numbers do not
    (principle 9). `starting_revision` is the number it is born at, 1 unless
    the creator names another; earlier numbers never existed, and every later
    revision counts up from it, up to the number's own ceiling. `files` are
    the node's own model and drawing, each optional and at most one of each
    (R338). `related` are the revision's related files (R336), of any type and
    each added once, with or without a file of the node's own: a node born
    with related files alone takes an empty Check-in for them to hang on.
    """

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    parent_part_id: UUID
    kind: Literal["part", "component"]
    name: str = Field(min_length=1, max_length=300)
    part_number: str | None = Field(default=None, max_length=100)
    # Bounded well above the two slots, so a body with thousands of rows is
    # refused before it is parsed in full (the re-review, N3), while a third
    # or fourth file still reaches `one_of_each_slot` and reads the line the
    # card asks for (the code review, finding 2.8).
    files: list[NodeFileBody] = Field(default_factory=list, max_length=8)
    starting_revision: int = Field(default=1, ge=1, le=MAX_STARTING_REVISION)
    related: list[NodeRelatedFileBody] = Field(default_factory=list, max_length=50)

    @model_validator(mode="before")
    @classmethod
    def whole_starting_revision(cls, data: Any) -> Any:
        """One line for a number the node cannot be born at (R334), in place
        of the envelope's generic refusal.

        The upper bound is the number's own: a node born beyond it could never
        be up-revved, since the next revision is the highest plus one.
        """

        if isinstance(data, dict) and data.get("starting_revision") is not None:
            value = data["starting_revision"]
            if (
                isinstance(value, bool)
                or not isinstance(value, int)
                or value < 1
                or value > MAX_STARTING_REVISION
            ):
                raise VersionedApiError(422, "validation_error", STARTING_REVISION_LINE)
        return data

    @model_validator(mode="after")
    def one_of_each_slot(self) -> "CreateNodeCommand":
        """A node is born with its model, its drawing, or one of each (R338).

        A third file must repeat a slot, so one line covers both mistakes.
        """

        slots = [item.slot for item in self.files]
        if len(set(slots)) != len(slots):
            raise VersionedApiError(
                422, "validation_error", "One model and one drawing at most."
            )
        return self

    @model_validator(mode="after")
    def one_row_per_related_file(self) -> "CreateNodeCommand":
        """One related row per file version (R336).

        The same version twice is one row on the revision, not two: the
        association's own unique index says so, and it would answer as a lost
        write rather than as a line under the field.
        """

        versions = [item.file_version_id for item in self.related]
        if len(set(versions)) != len(versions):
            raise VersionedApiError(
                422, "validation_error", "Each related file is added once."
            )
        return self

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("A node name cannot be blank.")
        return normalized

    @field_validator("part_number")
    @classmethod
    def normalize_part_number(cls, value: str | None) -> str | None:
        return value.strip() or None if value is not None else None


class UpdatePartCommand(BaseModel):
    """Edit node: the name and the part number (R54, R106).

    The kind is set at creation and never edited (R53), so a body naming it is
    refused with 422 `kind_locked` rather than ignored. `kind` is taken only
    for that refusal: it is never read, never dumped and not published.
    """

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    name: str | None = Field(default=None, min_length=1, max_length=300)
    part_number: str | None = Field(default=None, max_length=100)
    kind: SkipJsonSchema[Any] = Field(default=None, exclude=True)

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str | None) -> str:
        normalized = (value or "").strip()
        if not normalized:
            raise ValueError("A node name cannot be blank.")
        return normalized

    @field_validator("part_number")
    @classmethod
    def normalize_part_number(cls, value: str | None) -> str | None:
        return value.strip() or None if value is not None else None

    @model_validator(mode="after")
    def require_a_field(self) -> UpdatePartCommand:
        if not self.model_fields_set:
            raise ValueError("Supply a name or a part number.")
        return self


class PartTreeNodeProjection(_ProjectionModel):
    identity_version: str = Field(pattern=r"^[1-9][0-9]{0,18}$")
    id: UUID
    parent_part_id: UUID | None = None
    kind: PartKind
    name: str
    description: str | None = None
    part_number: str | None = None
    depth: int = Field(ge=0)
    current_release_id: UUID | None = None
    revision_number: int | None = Field(default=None, ge=1)
    released_at: datetime | None = None
    has_open_change: bool
    # How many live files the node's current revision holds, counted the same
    # way the Members panel lists them, for every kind: a component takes
    # files like a part, and the master's Revision 1 holds an imported model.
    # The client cannot derive this: `/projects/{id}/parts` lists parts only.
    member_file_count: int = Field(default=0, ge=0)


class NodeProjection(PartTreeNodeProjection):
    """Shared node identity answered by create and identity-edit commands.

    `usage_id` names the exact placement a create made; it is null otherwise.
    The compatibility tree cannot assign a depth to some reused definitions.
    """

    depth: int | None = Field(
        ge=0,
        description="Depth in the compatibility tree, or null when that tree cannot represent this definition.",
    )
    usage_id: UUID | None


class PartLaneCheckinProjection(_ProjectionModel):
    """A check-in, reduced to what a lane draws it with.

    An object rather than a bare id, and that is load-bearing rather than
    stylistic: the client's `derivePartTreeEdges` types this field
    `checkins?: readonly { id: string }[]`. Ship `checkin_ids` instead and
    `checkins` is simply undefined — no type error, no runtime error, and every
    check-in → release promotion edge quietly disappears from every lane.
    """

    id: UUID


class PartLaneNodeProjection(_ProjectionModel):
    """One node in a Part's version graph, at lane resolution.

    The narrow twin of the node payload inside `PartProjection`. A lane draws
    dots and the edges between them, so it needs the graph's shape, each node's
    state, and which check-ins hang off it. It does not need the check-ins'
    files, the release notice, the pinned children, the members or the lock —
    which together are most of the bytes.

    `created_at` looks like metadata and is not: the lane orders by it.
    """

    structure_snapshot_state: StructureSnapshotState
    id: UUID
    kind: str
    parent_id: UUID | None = None
    label: str | None = None
    state: str | None = None
    revision_number: int | None = None
    incorporates_node_id: UUID | None = None
    promoted_checkin_id: UUID | None = None
    archived_at: datetime | None = None
    created_at: datetime
    checkins: list[PartLaneCheckinProjection] = Field(default_factory=list)


class PartRevisionLaneProjection(_ProjectionModel):
    """One visible Part's version graph.

    A Part with no nodes yet is emitted with an explicit empty list, never
    omitted: "nothing to draw" and "this Part's lane failed to load" are
    different answers and the client renders them differently — an empty lane
    against an error.

    Omission is therefore meaningful rather than an oversight, and is reserved
    for a visible tree row whose history this read genuinely could not produce.
    """

    part_id: UUID
    nodes: list[PartLaneNodeProjection] = Field(default_factory=list)


class PartTree(_ProjectionModel):
    """The project's visible containment tree."""

    nodes: list[PartTreeNodeProjection]
    # Present only for `?include=revisions`. `None` and `[]` are different
    # answers: `None` means the caller did not ask for them, `[]` means it did
    # and the tree has no visible Parts. The client turns a lane it asked for
    # and did not receive into an error, so the distinction has to survive the
    # wire rather than collapsing into "falsy".
    revisions: list[PartRevisionLaneProjection] | None = None


class AssociateRelatedFileCommand(BaseModel):
    """Bind one persisted File Version to the exact Check-in (#64).

    The file itself arrives through the existing upload capability; this
    command only classifies and associates it. The classification is the six
    canonical semantic values — a naming of supplemental reference material,
    not a processing format.
    """

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    kind: Literal["associate"]
    file_version_id: UUID
    classification: RelatedFileClassification


class RemoveRelatedFileCommand(BaseModel):
    """Soft-remove only the named active association for this File Version.

    A compare-and-set: the command names the exact association row *and* the
    file version it expects that row to hold, so a stale command targeting a
    removed association can never remove the row a later re-association
    created. The underlying project file is never deleted or altered.
    """

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    kind: Literal["remove"]
    file_version_id: UUID
    association_id: UUID


RelatedFileCommand: TypeAlias = Annotated[
    AssociateRelatedFileCommand | RemoveRelatedFileCommand,
    Field(discriminator="kind"),
]


class RelatedFileMutationProjection(_ProjectionModel):
    """The result of one Related association command (or its idempotent replay).

    Removal provenance is reported alongside the immutable association
    provenance so a replayed `remove` answers with the original outcome.
    """

    part_id: UUID
    checkin_id: UUID
    association_id: UUID
    file_version_id: UUID
    classification: RelatedFileClassification
    kind: Literal["associate", "remove"]
    associated_by: UUID
    associated_at: datetime
    removed_at: datetime | None = None
    removed_by: UUID | None = None
