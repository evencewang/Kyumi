"""One lock order for every Product Structure writer."""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

async def lock_product_structure_project(
    session: AsyncSession, project_id: UUID
) -> None:
    """Serialize before row locks in the legacy-compatible global order."""
    await session.execute(
        text(
            "select pg_advisory_xact_lock("
            "hashtextextended('project-policy:' || :project_id, 0))"
        ),
        {"project_id": str(project_id)},
    )
    await session.execute(
        text(
            "select pg_advisory_xact_lock("
            "hashtextextended('product-structure:' || :project_id, 0))"
        ),
        {"project_id": str(project_id)},
    )


async def lock_project_uploads_and_structure(
    session: AsyncSession, project_id: UUID
) -> None:
    """Serialize file-adopting and structural writers in one global order."""
    for namespace in ("project-policy", "project-upload", "product-structure"):
        await session.execute(
            text(
                "select pg_advisory_xact_lock("
                "hashtextextended(:namespace || ':' || :project_id, 0))"
            ),
            {"namespace": namespace, "project_id": str(project_id)},
        )
