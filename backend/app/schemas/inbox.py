"""The Inbox on the wire (OpenSpec change activity-inbox, design D6; spec activity-inbox).

One item per Issue command that concerned the caller, in the active organization, newest first,
with read state. Only items on Issues the caller can still read are served, and read items more
than 90 days old are not. Every field is present on the wire; a missing value is null, never an
absent key.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal, TypeAlias
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


InboxFilter: TypeAlias = Literal["unread", "all"]
# The most direct reason first (`issue_inbox.KIND_RANK`): an @mention, a task given to the person,
# then activity on an Issue they follow, then a new Issue they asked to hear about.
InboxItemKind: TypeAlias = Literal["mentioned", "task_assigned", "commented", "closed", "reopened", "raised"]


class _InboxModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class InboxActorV1(_InboxModel):
    """Who made the change. `kind` visitor is a share-link guest's writing: `user_id` null, `name`
    the name they wrote under. A member's `name` is null when their profile has none ("Someone" is
    the front end's word)."""

    kind: Literal["member", "visitor"]
    user_id: UUID | None
    name: str | None


class InboxProjectV1(_InboxModel):
    id: UUID
    name: str | None


class InboxIssueV1(_InboxModel):
    """The Issue, with what its deep link needs
    (`/project/{project}?node={part_id}&rev={revision_number}&window=issue:{id}`)."""

    id: UUID
    title: str
    part_id: UUID | None
    part_name: str | None
    revision_number: int | None


class InboxItemV1(_InboxModel):
    id: UUID
    kind: InboxItemKind
    created_at: datetime
    read: bool
    actor: InboxActorV1
    project: InboxProjectV1
    issue: InboxIssueV1
    # The comment's first 160 characters, its whitespace collapsed, when the change was a comment
    # that still exists.
    excerpt: str | None
    # A `mentioned` item's mention, while it exists (an edit that drops the name keeps the item).
    mention_id: UUID | None


class InboxPageV1(_InboxModel):
    """`GET /me/inbox`: the unread count (the badge) and a page of items newest first, with the
    cursor to the next page. The `limit` 0 read is the badge's: `items` and `next_cursor` null."""

    unread_count: int = Field(ge=0)
    items: list[InboxItemV1] | None
    next_cursor: str | None


class InboxReadAllCommand(_InboxModel):
    """Mark read every unread item up to this one, the newest the person was shown."""

    through_id: UUID


class InboxItemStateV1(_InboxModel):
    """`POST /me/inbox/{id}/read|unread`: the item's read state now and the unread count after."""

    id: UUID
    read: bool
    unread_count: int = Field(ge=0)


class InboxReadAllV1(_InboxModel):
    """`POST /me/inbox/read-all`: how many items this call read, the unread count after, and
    whether unread items up to `through_id` are left on other Issues. One call reads those on a
    bounded number of Issues, the ones with the newest items; while `more` is true, send the
    command again, with a new operation id."""

    marked: int = Field(ge=0)
    unread_count: int = Field(ge=0)
    more: bool
