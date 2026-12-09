"""Compatibility writers and loaders for the Product Structure foundation.

Project root creation mirrors to `project_product_roots` in the same
transaction. (The legacy move, delete, create and pin writers this module also
mirrored are deleted by the rebuild; the executor writes both representations
itself.)

Every placement has a random ID: the operations route takes the ID its caller
allocated, and Quick Review's assignment draws its own, so one node can sit
under many parents, twice under one parent included (R190, R207, R248).
"""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.files import AssemblyUsage, ProjectProductRoot

__all__ = [
    "load_root",
    "load_usages",
    "mirror_root_created",
]


async def mirror_root_created(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    root_part_id: UUID,
    actor_user_id: UUID | None,
    now: datetime,
) -> None:
    """Mirror a new project's root assembly into its explicit association."""
    await session.execute(
        pg_insert(ProjectProductRoot)
        .values(
            project_id=project_id,
            org_id=organization_id,
            root_part_id=root_part_id,
            created_by=actor_user_id,
            created_at=now,
        )
        # Root creation is not retried through this path today, but an
        # idempotent insert costs nothing and a duplicate-key surprise inside
        # project creation would take the whole project down with it.
        .on_conflict_do_nothing(index_elements=["project_id"])
    )


# ---------------------------------------------------------------------------
# Loaders. Read-only; the kernel snapshot loads through them.
# ---------------------------------------------------------------------------


async def load_root(
    session: AsyncSession, *, organization_id: UUID, project_id: UUID
) -> ProjectProductRoot | None:
    return (
        await session.execute(
            select(ProjectProductRoot).where(
                ProjectProductRoot.org_id == organization_id,
                ProjectProductRoot.project_id == project_id,
            )
        )
    ).scalar_one_or_none()


async def load_usages(
    session: AsyncSession,
    *,
    organization_id: UUID,
    project_id: UUID,
    include_retired: bool = False,
) -> list[AssemblyUsage]:
    statement = select(AssemblyUsage).where(
        AssemblyUsage.org_id == organization_id,
        AssemblyUsage.project_id == project_id,
    )
    if not include_retired:
        statement = statement.where(AssemblyUsage.retired_at.is_(None))
    return list(
        (await session.execute(statement.order_by(AssemblyUsage.id))).scalars()
    )
