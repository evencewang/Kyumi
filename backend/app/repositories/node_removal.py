"""The reads and writes a structure remove or pin needs beyond the usage rows
(12-structure B3; contract section 4.1)."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime
from uuid import UUID

from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.collaboration import Thread
from app.models.drafts import Draft, UprevRequest
from app.models.files import Node


async def removal_draft_counts(
    session: AsyncSession, *, organization_id: UUID, part_ids: Sequence[UUID]
) -> tuple[int, int]:
    """The live drafts and pending asks a remove would take (R112)."""
    if not part_ids:
        return 0, 0
    drafts = (
        await session.execute(
            select(func.count(Draft.id)).where(
                Draft.org_id == organization_id,
                Draft.part_id.in_(part_ids),
                Draft.deleted_at.is_(None),
            )
        )
    ).scalar_one()
    asks = (
        await session.execute(
            select(func.count(UprevRequest.id)).where(
                UprevRequest.org_id == organization_id,
                UprevRequest.part_id.in_(part_ids),
                UprevRequest.state == "pending",
            )
        )
    ).scalar_one()
    return int(drafts), int(asks)


async def pending_ask_ids(
    session: AsyncSession, *, organization_id: UUID, part_ids: Sequence[UUID]
) -> list[UUID]:
    return list(
        (
            await session.execute(
                select(UprevRequest.id)
                .where(
                    UprevRequest.org_id == organization_id,
                    UprevRequest.part_id.in_(part_ids),
                    UprevRequest.state == "pending",
                )
                .order_by(UprevRequest.id)
            )
        ).scalars()
    )


async def live_draft_ids(
    session: AsyncSession, *, organization_id: UUID, part_ids: Sequence[UUID]
) -> list[UUID]:
    return list(
        (
            await session.execute(
                select(Draft.id)
                .where(
                    Draft.org_id == organization_id,
                    Draft.part_id.in_(part_ids),
                    Draft.deleted_at.is_(None),
                )
                .order_by(Draft.id)
            )
        ).scalars()
    )


async def archive_node_threads(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    part_ids: Sequence[UUID],
    actor_user_id: UUID,
    operation_id: UUID,
    now: datetime,
) -> int:
    """Archive the open threads of removed nodes, on any of their revisions
    (R159). Each row's own trigger reports `thread.changed.v1`. A mention is
    not a Queue row (activity-inbox D7), so no one's Queue changes here."""
    await session.execute(
        text("select set_config('request.operation_id', :value, true)"),
        {"value": str(operation_id)},
    )
    revisions = select(Node.id).where(
        Node.org_id == organization_id, Node.part_id.in_(part_ids)
    )
    archived = list(
        (
            await session.execute(
                update(Thread)
                .where(
                    Thread.org_id == organization_id,
                    Thread.project_id == project_id,
                    Thread.archived_at.is_(None),
                    (Thread.part_id.in_(part_ids)) | (Thread.release_node_id.in_(revisions)),
                )
                .values(archived_at=now, archived_by=actor_user_id)
                .returning(Thread.id)
                .execution_options(synchronize_session=False)
            )
        ).scalars()
    )
    return len(archived)


async def invalid_pins(
    session: AsyncSession,
    *,
    organization_id: UUID,
    pins: Sequence[tuple[UUID, UUID]],
) -> set[UUID]:
    """Of `(node id, child part id)` pairs, the node ids that are not a
    released revision of that child (R249: a place pins a release)."""
    if not pins:
        return set()
    wanted = {node_id for node_id, _ in pins}
    releases = {
        (row.id, row.part_id)
        for row in (
            await session.execute(
                select(Node.id, Node.part_id).where(
                    Node.org_id == organization_id,
                    Node.id.in_(wanted),
                    Node.kind == "release",
                )
            )
        ).all()
    }
    return {node_id for node_id, part_id in pins if (node_id, part_id) not in releases}
