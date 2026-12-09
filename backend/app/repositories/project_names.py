"""Serialize backend-owned name namespaces without rewriting legacy records."""
from __future__ import annotations

from uuid import UUID
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.api.contracts import VersionedApiError
from app.models.tenancy import Project
from app.repositories.organization_project import OrganizationProjectRepository


def normalized_name(value: str | None) -> str:
    return (value or "").strip().casefold()


async def require_available_project_name(session: AsyncSession, organization_id: UUID, name: str | None, *, current: Project | None = None) -> None:
    # The same lock covers every supported create/rename path. Comparison is
    # Python Unicode strip/casefold for both old persisted and proposed names.
    # No uniqueness index/backfill can safely grandfather legacy collisions.
    await OrganizationProjectRepository._lock_scope(session, f"project-names:{organization_id}")
    candidate = normalized_name(name)
    if not candidate:
        return  # Legacy unnamed upload drafts retain their existing default behavior.
    if current is not None and normalized_name(current.name) == candidate:
        return
    rows = (await session.execute(select(Project.id, Project.name).where(Project.org_id == organization_id))).all()
    if any(pid != (current.id if current else None) and normalized_name(existing) == candidate for pid, existing in rows):
        raise VersionedApiError(409, "PROJECT_NAME_CONFLICT", "That project name is already in use. Choose another name.")
