"""Up-rev asks on the wire (20-uprev; contract section 4.4).

A draft is sent with a note and the people picked to approve it, frozen at
send; all must approve, and the last answer releases (R26, R42, R43, R45). A
send back ends the ask at once (R47). Every row field is present on the wire;
a missing value is null, never an absent key.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal, TypeAlias
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.drafts import (
    DraftInheritedFileProjection,
    DraftSlotFileProjection,
    LineMovedProjection,
    StillOpenProjection,
)


UprevState: TypeAlias = Literal["pending", "approved", "sent_back", "withdrawn"]
UprevAnswer: TypeAlias = Literal["approved", "sent_back"]


class _Command(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class _Projection(BaseModel):
    model_config = ConfigDict(extra="allow")


def _required_text(value: str) -> str:
    text = value.strip()
    if not text:
        raise ValueError("The note is required.")
    return text


class SendDraftCommand(_Command):
    """Send a draft for up-rev (R42, R146, R147).

    `to_revision` is the number the window showed; when someone released
    meanwhile the send is refused once with `stale_target` and the corrected
    pair, and the next press sends (R151).
    """

    note: str = Field(max_length=20000)
    # Everyone picked, frozen at send; all must approve (R26, R43). Never the
    # sender (R42). Required: only an explicit empty list, nobody picked,
    # releases at once (R45), so a body that drops the key releases nothing.
    approver_ids: list[UUID] = Field(max_length=100)
    to_revision: int = Field(ge=2)

    @field_validator("note")
    @classmethod
    def note_required(cls, value: str) -> str:
        return _required_text(value)

    @field_validator("approver_ids")
    @classmethod
    def unique_approvers(cls, value: list[UUID]) -> list[UUID]:
        if len(set(value)) != len(value):
            raise ValueError("A person can be asked once.")
        return value


class SendBackCommand(_Command):
    """Send back an ask: "What has to change?" (R47, R55). The note becomes
    the Blocker's title on the from-revision (R36)."""

    severity: Literal["crit", "maj", "min"]
    note: str = Field(max_length=2000)

    @field_validator("note")
    @classmethod
    def note_required(cls, value: str) -> str:
        return _required_text(value)


class UprevApproverProjection(_Projection):
    """One person asked, and their answer once given (R43, R47)."""

    user_id: UUID
    name: str | None
    answer: UprevAnswer | None
    answered_at: datetime | None
    # A send back's words, for the Sent back window (R80).
    answer_note: str | None


class UprevRequestProjection(_Projection):
    """One ask as its commands answer it (R42, R80, R148).

    `target_revision_number` is the revision the ask would release, and the
    one it released once approved; `released_node_id` names that release.
    """

    id: UUID
    part_id: UUID
    project_id: UUID
    draft_id: UUID
    state: UprevState
    note: str
    sent_by: UUID
    sent_by_name: str | None
    sent_at: datetime
    closed_by: UUID | None
    closed_by_name: str | None
    closed_at: datetime | None
    from_revision: int = Field(ge=1)
    target_revision_number: int = Field(ge=2)
    released_node_id: UUID | None
    # The Blocker a send back raised on the from-revision (R36, R240).
    blocker_thread_id: UUID | None
    approvers: list[UprevApproverProjection]


class RaisedSinceProjection(_Projection):
    """A Blocker raised on the from-revision after the ask's first approval:
    one "Raised since" tile in the Pending window (R80)."""

    thread_id: UUID
    title: str
    # Null for a Blocker nobody in the org wrote (Kyumi's, a guest's).
    author: UUID | None
    author_name: str | None
    raised_at: datetime


class UprevRequestReadProjection(UprevRequestProjection):
    """One ask as the Pending, Sent back and Review windows read it
    (`GET /uprev-requests/{id}`; R80, R148, R151). The commands keep their
    own answer, so a stored receipt still replays.

    `files` are in the draft read's shape: the draft's rows while it lives;
    the release's Check-in once approved; none when the draft went without a
    release. `inherited_model` and `inherited_drawing` are always null: a
    revision holds nothing from its base (batch 03, 8 Oct). `line_moved` is
    set while the ask waits and someone released its number or above.
    `raised_since` is empty until someone approved.
    """

    still_open: StillOpenProjection
    files: list[DraftSlotFileProjection]
    inherited_model: DraftInheritedFileProjection | None
    inherited_drawing: DraftInheritedFileProjection | None
    line_moved: LineMovedProjection | None
    raised_since: list[RaisedSinceProjection]
