"""Removing a node at its last place (12-structure B3; R76, R112, R143, R159, R243).

The node is tombstoned with every child placed nowhere else, its places are
retired, its threads are archived and every file is kept. Its pending asks are
withdrawn and its drafts deleted by the drafts module's internals (10-drafts
B1), reached through `NodeRemovalDrafts` in the remove's own transaction.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Protocol
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories import drafts as drafts_repository


REMOVAL_REASON = "node_removed"


@dataclass(frozen=True, slots=True)
class RemovalCounts:
    """What the remove confirm names (R143, R243): the preview answers these
    and the client sends them back with the remove."""

    is_last_place: bool
    children_deleted: int = 0
    children_kept: int = 0
    drafts: int = 0
    open_asks: int = 0


class NodeRemovalDrafts(Protocol):
    """The drafts internals a last-place remove calls (10-drafts B1).

    Each pending ask on a removed node is withdrawn, then each live draft is
    deleted. Both run in the remove's transaction, after the request executor
    is active and after the removed nodes are tombstoned under their row locks,
    and report under the remove's operation. `app.repositories.drafts` has both
    functions with these signatures.
    """

    async def withdraw_request(
        self,
        session: AsyncSession,
        *,
        organization_id: UUID,
        request_id: UUID,
        by: UUID,
        reason: str,
        now: datetime | None = None,
        operation_id: UUID | None = None,
    ) -> object: ...

    async def delete_draft(
        self,
        session: AsyncSession,
        *,
        organization_id: UUID,
        draft_id: UUID,
        by: UUID,
        reason: str = ...,
        now: datetime | None = None,
        operation_id: UUID | None = None,
    ) -> object: ...


def node_removal_drafts() -> NodeRemovalDrafts:
    """The drafts seam the structure service uses: the drafts repository."""
    return drafts_repository  # type: ignore[return-value]
