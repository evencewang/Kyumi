from __future__ import annotations

from datetime import datetime
from typing import Annotated, Any, Literal, Union
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.drafts import _always_sent
from app.schemas.parts import RelatedFileClassification


class ActivityItemV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    project_id: UUID
    user_id: UUID | None
    action: str
    entity_type: str
    entity_id: UUID | None
    metadata: dict[str, Any]
    created_at: datetime
    user_name: str
    user_avatar_url: str | None
    project_name: str | None = None


class ActivityPageV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[ActivityItemV1] = Field(default_factory=list)
    next_cursor: str | None = None


class RevisionActivitySubjectV1(BaseModel):
    """A readable subject link; absent when the subject must not resolve."""

    model_config = ConfigDict(extra="forbid")

    type: Literal["thread", "file"]
    id: UUID
    label: str
    file_version_id: UUID | None = None


# --- Semantic projection: authorized display semantics, never identity --------
#
# One discriminated variant per canonical action surface. The fields are
# display strings the Activity region presents; they never carry an id, and
# they exist only under the corresponding subject read authority — an
# unauthorized or unresolved subject keeps the variant with null display
# fields. Navigation stays on `subject`; semantics are additive and
# independent.

_REVISION_CREATED = "revision_created"
_FILE_ADDED = "file_added"
_FILE_REPLACED = "file_replaced"
_FILE_DELETED = "file_deleted"
_FILE_REMOVED = "file_removed"
_THREAD_OPENED = "thread_opened"
_THREAD_CLOSED = "thread_closed"
_THREAD_REOPENED = "thread_reopened"
_RELATED_ADDED = "related_added"
_RELATED_REMOVED = "related_removed"
_THREAD_ARCHIVED = "thread_archived"
_THREAD_RESTORED = "thread_restored"
_UPREV_WITHDRAWN = "uprev_withdrawn"
_REVISION_RELEASED = "revision_released"
_THREAD_COMMENTED = "thread_commented"


class RevisionCreatedSemanticV1(BaseModel):
    """The node's first revision made: "X created Rev 1", or the number it
    was born at (R334)."""

    model_config = ConfigDict(extra="forbid")

    type: Literal["revision_created"] = _REVISION_CREATED
    revision_label: str | None
    # Its first Check-in's note, when it has one.
    note: str | None = None


class RevisionReleasedSemanticV1(BaseModel):
    """A later revision released, a release with no files too (R48): "X
    released Rev 3 · note"; the person is the item's `user_name`."""

    model_config = ConfigDict(extra="forbid")

    type: Literal["revision_released"] = _REVISION_RELEASED
    revision_label: str | None
    note: str | None


class FileAddedSemanticV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["file_added"] = _FILE_ADDED
    file_name: str | None


class FileReplacedSemanticV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["file_replaced"] = _FILE_REPLACED
    previous_file_name: str | None
    file_name: str | None


class FileDeletedSemanticV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["file_deleted"] = _FILE_DELETED
    file_name: str | None


class FileRemovedSemanticV1(BaseModel):
    """A file taken off Revision 1; unlike a deletion, it stays in the project."""

    model_config = ConfigDict(extra="forbid")

    type: Literal["file_removed"] = _FILE_REMOVED
    file_name: str | None


class ThreadOpenedSemanticV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["thread_opened"] = _THREAD_OPENED
    thread_title: str | None


class ThreadClosedSemanticV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["thread_closed"] = _THREAD_CLOSED
    thread_title: str | None
    outcome: str | None


class ThreadReopenedSemanticV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["thread_reopened"] = _THREAD_REOPENED
    thread_title: str | None


class ThreadCommentedSemanticV1(BaseModel):
    """A comment posted on an Issue of this revision: "X commented on T"."""

    model_config = ConfigDict(extra="forbid")

    type: Literal["thread_commented"] = _THREAD_COMMENTED
    thread_title: str | None


class ThreadArchivedSemanticV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["thread_archived"] = _THREAD_ARCHIVED
    thread_title: str | None


class ThreadRestoredSemanticV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["thread_restored"] = _THREAD_RESTORED
    thread_title: str | None


class UprevWithdrawnSemanticV1(BaseModel):
    """An up-rev withdrawn from this revision (R156): "X withdrew the up-rev of
    Draft 2 › 3"; the person is the item's `user_name`."""

    model_config = ConfigDict(extra="forbid")

    type: Literal["uprev_withdrawn"] = _UPREV_WITHDRAWN
    draft_label: str | None


class RelatedAddedSemanticV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["related_added"] = _RELATED_ADDED
    file_name: str | None
    classification: RelatedFileClassification | None


class RelatedRemovedSemanticV1(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["related_removed"] = _RELATED_REMOVED
    file_name: str | None
    classification: RelatedFileClassification | None


RevisionActivitySemanticV1 = Annotated[
    Union[
        RevisionCreatedSemanticV1,
        RevisionReleasedSemanticV1,
        FileAddedSemanticV1,
        FileReplacedSemanticV1,
        FileDeletedSemanticV1,
        FileRemovedSemanticV1,
        ThreadOpenedSemanticV1,
        ThreadClosedSemanticV1,
        ThreadReopenedSemanticV1,
        ThreadCommentedSemanticV1,
        ThreadArchivedSemanticV1,
        ThreadRestoredSemanticV1,
        RelatedAddedSemanticV1,
        RelatedRemovedSemanticV1,
        UprevWithdrawnSemanticV1,
    ],
    Field(discriminator="type"),
]


class RevisionActivityItemV1(BaseModel):
    """One line of a revision's Activity (21-issues-tasks B12; R156, R176)."""

    model_config = ConfigDict(extra="forbid")

    id: UUID
    action: str
    kind: Literal["revision", "file", "thread", "uprev"]
    part_id: UUID
    release_node_id: UUID
    revision_number: int | None
    user_id: UUID | None
    # Null for a person with no name, and for a line with no actor
    # (`user_id` null too).
    user_name: str | None
    user_avatar_url: str | None
    created_at: datetime
    subject: RevisionActivitySubjectV1 | None
    semantic: RevisionActivitySemanticV1
    metadata: dict[str, Any]


class RevisionActivityPageV1(BaseModel):
    model_config = ConfigDict(
        extra="forbid", json_schema_extra=_always_sent("items", "next_cursor")
    )

    items: list[RevisionActivityItemV1] = Field(default_factory=list)
    next_cursor: str | None = None
