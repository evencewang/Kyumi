"""The Queue on the wire (30-queue; contract section 4.5).

Nothing is stored for the Queue: every row is derived at read time, for the
caller, within the active org (R56, R241). Every row field is present on the
wire; a missing value is null, never an absent key.

Mentions left the Queue for the Inbox (activity-inbox D7). For one release the
wire keeps their shape, always empty, so an app tab loaded before the Inbox
still reads its Queue until it reloads: the `mentions` tab and count, and the
row's Issue fields. All of them go in the next release.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal, TypeAlias
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


# The Queue's two tabs.
QueueTab: TypeAlias = Literal["waiting_on_me", "i_asked_for"]
# What `?tab=` accepts: the two tabs and, for one release, the retired
# `mentions`, which answers an empty page.
QueueTabName: TypeAlias = Literal["waiting_on_me", "i_asked_for", "mentions"]
# approval_pending: an ask waiting on the caller's answer (Waiting on me).
# approver_waiting: one approver still waiting on an ask the caller sent;
# sent_back: the caller's draft whose last ask was sent back (I asked for).
QueueRowKind: TypeAlias = Literal["approval_pending", "approver_waiting", "sent_back"]

_RETIRED = "Deprecated: mentions moved to the Inbox; always {}. Removed in the next release."


class _QueueModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class QueuePersonV1(_QueueModel):
    """The other person on a row: the asker, the waiting approver, or the
    approver who sent it back, a member on every row the Queue serves now
    (`kind` visitor, a guest's writing, came only on mention rows). A member's
    `name` follows the null rule ("Someone" is the front end's word)."""

    kind: Literal["member", "visitor"]
    user_id: UUID | None
    name: str | None


class QueueRowV1(_QueueModel):
    """One Queue row, with everything the page words and its deep link needs
    (`/project/{project_id}?node={part_id}&rev={n|draft:{draft_id}}&window=...`)."""

    # Stable within the tab: `approval:{request}`, `waiting:{request}:{user}`,
    # `sent_back:{request}`.
    id: str
    kind: QueueRowKind
    project_id: UUID
    project_name: str | None
    part_id: UUID
    node_name: str
    part_number: str | None
    # The live next number, the node's latest plus one, never the ask's
    # stored target.
    revision_number: int = Field(ge=1)
    draft_id: UUID | None
    request_id: UUID | None
    thread_id: UUID | None = Field(description=_RETIRED.format("null"))
    thread_title: str | None = Field(description=_RETIRED.format("null"))
    mention_id: UUID | None = Field(description=_RETIRED.format("null"))
    person: QueuePersonV1
    # Sent time; send-back time on a sent_back row.
    at: datetime


class QueueCountsV1(_QueueModel):
    waiting_on_me: int = Field(ge=0)
    i_asked_for: int = Field(ge=0)
    mentions: int = Field(ge=0, description=_RETIRED.format("0"))


class QueueTabPageV1(_QueueModel):
    """One tab's rows, newest first (R19), and the cursor to the next page."""

    rows: list[QueueRowV1]
    next_cursor: str | None


class QueueProjectionV1(_QueueModel):
    """`GET /me/queue`: the badge's `count` (waiting on me; R97), each tab's
    count, and each tab's page. A tab's page is null when this read did not
    read it: another tab was named, or `limit` was 0. The `limit` 0 read is
    the badge's: `count` alone, `counts` null."""

    count: int = Field(ge=0)
    counts: QueueCountsV1 | None
    waiting_on_me: QueueTabPageV1 | None
    i_asked_for: QueueTabPageV1 | None
    mentions: QueueTabPageV1 | None = Field(
        description=_RETIRED.format("an empty page when read, null otherwise")
    )


class QueueMentionClearedV1(_QueueModel):
    """`POST /me/queue/mentions/{id}/clear`: the caller's mention, now
    cleared, and the Queue badge's count after it (waiting on me)."""

    mention_id: UUID
    thread_id: UUID
    cleared_at: datetime
    count: int = Field(ge=0)
