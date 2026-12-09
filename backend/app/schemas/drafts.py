"""Drafts and the revision record on the wire (10-drafts; contract sections 4.2, 4.3).

A draft belongs to one node, starts from a picked released revision (its
base, its parent) and holds its files by reference: at most one model and one
drawing, any related rows (R13, R39, R105). It starts with no files, and the
revision it commits holds only the files uploaded in it, nothing from the base
(batch 03, 8 Oct). The revisions read is the record History and the drop-down
draw: releases newest first, then the node's live drafts, in review included
(R82, R144, R239). Every row field is present on the wire; a missing value is
null, never an absent key.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime
from typing import Any, Literal, TypeAlias
from uuid import UUID

from app.schemas.structure_captures import StructureSnapshotState

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.parts import MAX_STARTING_REVISION, RelatedFileClassification


DraftSlot: TypeAlias = Literal["model", "drawing", "related"]
DraftState: TypeAlias = Literal["open", "in_review"]


class _Command(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class _Projection(BaseModel):
    model_config = ConfigDict(extra="allow")


def _always_sent(*names: str) -> Callable[[dict[str, Any]], None]:
    """Keep fields added later in the schema's `required` list: the wire
    always carries them, and their default only lets a receipt stored before
    them replay."""

    def extra(schema: dict[str, Any]) -> None:
        required = schema.setdefault("required", [])
        required.extend(name for name in names if name not in required)

    return extra


def _normalize_name(value: str | None) -> str | None:
    """Trimmed; blank leaves the draft unnamed (R117)."""

    return value.strip() or None if value is not None else None


class StartDraftCommand(_Command):
    """Up-rev: a draft from a picked base revision, aiming at a chosen number,
    named at once (batch 03, Jimmy 7 Oct and 8 Oct).

    Every field is optional, so a body sent before batch 03 still validates
    and its receipt replays. `from_release_node_id` is the base, one of the
    node's released revisions; absent, the current one. `to_revision` is the
    number the draft becomes; absent, the latest plus one. Numbers may be
    skipped, and two drafts may aim at the same number: the first to commit
    takes it, the other moves on.

    `carry_file_ids` is kept only so an old body validates and an old receipt
    replays; the start ignores it. A draft always starts with no files, and a
    revision holds only the files uploaded in its draft (8 Oct, no carry-over;
    removed in a later housekeeping pass).
    """

    carry_file_ids: list[UUID] = Field(default_factory=list, max_length=200)
    from_release_node_id: UUID | None = None
    to_revision: int | None = Field(default=None, ge=2, le=MAX_STARTING_REVISION)
    name: str | None = Field(default=None, max_length=200)

    @field_validator("carry_file_ids")
    @classmethod
    def unique_files(cls, value: list[UUID]) -> list[UUID]:
        if len(set(value)) != len(value):
            raise ValueError("A related row can be brought once.")
        return value

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str | None) -> str | None:
        return _normalize_name(value)


class RenameDraftCommand(_Command):
    """Name a draft; a blank name leaves it unnamed (R117)."""

    name: str | None = Field(default=None, max_length=200)

    @field_validator("name")
    @classmethod
    def normalize_name(cls, value: str | None) -> str | None:
        return _normalize_name(value)


class PutDraftFileCommand(_Command):
    """Replace the model or drawing, or add a related row (R37, R50, R164,
    R186). A related row takes its kind, which the release writes onto the
    revision (R336); left out, the row keeps the kind the from-revision gave
    that file, else "others"."""

    file_version_id: UUID
    # Only on the related slot; any other slot with one is refused.
    classification: RelatedFileClassification | None = None
    # The "what changed" line typed at a replace; the Note step starts from it.
    replaced_line: str | None = Field(default=None, max_length=2000)

    @field_validator("replaced_line")
    @classmethod
    def normalize_line(cls, value: str | None) -> str | None:
        return value.strip() or None if value is not None else None


class DraftSlotFileProjection(_Projection):
    """One file row of a draft: its model, its drawing or a related row."""

    model_config = ConfigDict(extra="allow", json_schema_extra=_always_sent("classification"))

    id: UUID
    slot: DraftSlot
    file_id: UUID
    file_version_id: UUID
    file_name: str
    file_type: Literal["pdf", "image", "cad", "other"]
    version_number: int = Field(ge=1)
    # A related row's kind (R336); null on the model and drawing rows, and on
    # a related row added before the kind was kept. Always sent; the default
    # lets an older receipt replay.
    classification: RelatedFileClassification | None = None
    replaced_line: str | None
    added_by: UUID
    # Who added it and how big it is, for the row's sub-line and the file
    # detail's Added by and Size (R187; 30-queue B0); null when unknown.
    added_by_name: str | None
    size_bytes: int | None = Field(ge=0)
    added_at: datetime


class StillOpenProjection(_Projection):
    """Open issues on the from-revision and their open tasks (R72)."""

    issues: int = Field(ge=0)
    tasks: int = Field(ge=0)


class LineMovedProjection(_Projection):
    """Someone released after this draft started: it now goes further (R151).

    One shape on every read and on `stale_target`, naming who released
    ("Alex released Rev 3 on Thursday"). `released_by_name` is always sent;
    its default lets a receipt stored before it replay.
    """

    model_config = ConfigDict(extra="allow", json_schema_extra=_always_sent("released_by_name"))

    to_revision: int = Field(ge=2)
    released_revision: int = Field(ge=2)
    released_by: UUID | None
    released_by_name: str | None = None
    released_at: datetime


class DraftSummaryProjection(_Projection):
    """A draft as the rev drop-down and the drafts window list it (R40, R41, R93).

    `to_revision` is the number the draft would release: a draft started with
    a number (batch 03) always reads its effective number, the larger of the
    one chosen and the latest plus one; a draft opened before batch 03 reads
    the latest plus one only while it is the node's one live draft, and null
    ("next") with more than one. The structure read lists the same summary for
    each node.
    """

    model_config = ConfigDict(
        extra="allow", json_schema_extra=_always_sent("sent_back_request_id")
    )

    id: UUID
    name: str | None
    from_revision: int = Field(ge=1)
    to_revision: int | None = Field(ge=2)
    started_by: UUID
    # The starter's name on the tile (R39).
    started_by_name: str | None
    started_at: datetime
    state: DraftState
    # The draft's file rows, for the delete confirm's "Its 2 files go with it."
    file_count: int = Field(ge=0)
    # Someone released after the draft started: the drop-down's foot line and
    # the draft's message (R151).
    line_moved: LineMovedProjection | None
    # The draft's last ask while it stands sent back: the Sent back window's
    # door (R241). Always sent; the default lets an older receipt replay.
    sent_back_request_id: UUID | None = None


class DraftInheritedFileProjection(_Projection):
    """Kept on the wire only: a revision holds nothing from its base (batch
    03, 8 Oct), so `inherited_model` and `inherited_drawing` are always null."""

    file_id: UUID
    file_version_id: UUID
    file_name: str
    file_type: Literal["pdf", "image", "cad", "other"]
    version_number: int = Field(ge=1)


class DraftProjection(DraftSummaryProjection):
    part_id: UUID
    project_id: UUID
    from_release_node_id: UUID
    note: str
    updated_at: datetime
    files: list[DraftSlotFileProjection]
    # Always null: nothing comes from the base (batch 03, 8 Oct). Kept so the
    # wire shape holds; removed in a later housekeeping pass.
    inherited_model: DraftInheritedFileProjection | None
    inherited_drawing: DraftInheritedFileProjection | None
    # The replace lines, joined the way the Note step seeds its text (R37).
    note_seed: str
    still_open: StillOpenProjection
    # The ask while the draft is in review.
    pending_request_id: UUID | None
    # The draft's own model is processed: Place pin's presence on the draft
    # (R248); false with no model of its own.
    model_ready: bool


class DraftDeletionProjection(_Projection):
    draft_id: UUID
    # The ask withdrawn first when the draft was in review (R155).
    withdrawn_request_id: UUID | None


class ApprovalProjection(_Projection):
    user_id: UUID
    name: str | None
    approved_at: datetime



class RevisionRecordProjection(_Projection):
    """One released revision as History and the drop-down read it."""

    structure_snapshot_state: StructureSnapshotState
    release_node_id: UUID
    revision_number: int = Field(ge=1)
    note: str | None
    # Null only on a release row written without one; the database's
    # `nodes_kind_fields_disjoint` refuses such a row, and the read skips none.
    released_at: datetime | None
    released_by: UUID | None
    released_by_name: str | None
    approved_by: list[ApprovalProjection]
    # The release carried no approver: no ask, or an ask with nobody asked (R45).
    no_approval: bool
    # The revision the released draft came from, whenever an up-rev made it;
    # the front end shows "from Rev 2" only when it is older than the
    # previous revision (R144).
    from_revision: int | None = Field(ge=1)
    # True only on the node's first revision, which is Rev 1 unless it was
    # born at another (R334), while no draft exists from it and nothing was
    # released after it (R196, R239).
    files_editable: bool
    # The revision holds a model whose newest processing job is ready: Place
    # pin's presence (R248); false with no model.
    model_ready: bool



class PartRevisionsProjection(_Projection):
    part_id: UUID
    revisions: list[RevisionRecordProjection]
    drafts: list[DraftSummaryProjection]


class PutRevisionOneFileCommand(_Command):
    """Fill or replace Revision 1's model or drawing while it is open (R165,
    R196, R223, R239). The version is its file's current one: a new file's
    upload, or a new version of one already on the node."""

    slot: Literal["model", "drawing"]
    file_version_id: UUID


class RevisionOneFileProjection(_Projection):
    file_id: UUID
    file_version_id: UUID
    # The file's role on Revision 1; the database allows no other.
    slot: Literal["model", "drawing"]
    file_name: str
    file_type: Literal["pdf", "image", "cad", "other"]
    version_number: int = Field(ge=1)


class RevisionOneFilesProjection(_Projection):
    """Revision 1's files after a write, as its promoted Check-in holds them.

    `promoted_checkin_id` is where Revision 1's related rows now hang (the
    related route names it); null once Revision 1 holds no file.
    """

    part_id: UUID
    release_node_id: UUID
    promoted_checkin_id: UUID | None
    files: list[RevisionOneFileProjection]
