"""Bounded project identity reads; numbers are labels, never access grants."""
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import InteractiveUserPrincipal
from app.models.tenancy import Project
from app.repositories.organization_project import OrganizationProjectRepository


async def duplicate_project_numbers(
    session: AsyncSession,
    principal: InteractiveUserPrincipal,
    number: str | None,
    *,
    exclude_id: UUID,
) -> list[dict[str, object]]:
    if not number:
        return []
    rows = (await session.execute(
        OrganizationProjectRepository().visible_projects_statement(principal)
        .where(Project.project_number == number, Project.id != exclude_id)
        .with_only_columns(Project.id, Project.name)
        .order_by(Project.name, Project.id)
        .limit(10)
    )).all()
    return [{"id": row.id, "name": row.name} for row in rows]
