"""The Product Structure epoch: one advance per committed structural change.

The internal epoch lives on `project_product_roots.structure_epoch` and backs
the opaque public `structure_version` token. Every committed transaction that
changes the normalized Product Structure projection — definition
create/archive, usage mutation — advances it exactly once, regardless of batch
size. A failed command or an idempotent replay never advances it. The operation
executor owns the bump; one logical commit must never double-advance.

A database trigger enforces the exact +1 per statement; behavior tests pin
the exactly-once-per-transaction property this module cannot see alone.
"""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.files import ProjectProductRoot


async def bump_structure_epoch(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
) -> int | None:
    """Advance the project's epoch by exactly one, in the caller's transaction.

    Returns the new epoch, or None when the project has no root association
    yet — an unbackfilled residue project has no normalized projection to
    invalidate, and failing the serving command over that would turn missing
    bookkeeping into an outage.
    """
    result = await session.execute(
        update(ProjectProductRoot)
        .where(
            ProjectProductRoot.org_id == organization_id,
            ProjectProductRoot.project_id == project_id,
        )
        .values(structure_epoch=ProjectProductRoot.structure_epoch + 1)
        .returning(ProjectProductRoot.structure_epoch)
    )
    return result.scalar_one_or_none()


async def read_structure_epoch(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
) -> int | None:
    """The current epoch, or None for a project with no root association."""
    from sqlalchemy import select

    result = await session.execute(
        select(ProjectProductRoot.structure_epoch).where(
            ProjectProductRoot.org_id == organization_id,
            ProjectProductRoot.project_id == project_id,
        )
    )
    return result.scalar_one_or_none()
