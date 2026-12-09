"""The authorized roots and per-revision permissions of shared-node access."""
from uuid import UUID

from pydantic import BaseModel, Field


class GuestScopeRoot(BaseModel):
    share_link_id: UUID
    part_id: UUID
    release_node_id: UUID
    draft_id: UUID | None = None


class GuestNodePermission(BaseModel):
    part_id: UUID
    release_node_id: UUID
    draft_id: UUID | None = None
    permissions: list[str] = Field(default_factory=list)
