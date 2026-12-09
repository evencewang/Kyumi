from __future__ import annotations

from datetime import datetime
from uuid import UUID

from sqlalchemy import select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.security_audit import OrganizationSecurityAuditEvent as Event


class SecurityAuditRepository:
    async def page(self, session: AsyncSession, *, organization_id: UUID, watermark: datetime,
                   category: str | None, actor_user_id: UUID | None, target_user_id: UUID | None,
                   project_id: UUID | None, start: datetime | None, end: datetime | None,
                   position: tuple[datetime, UUID] | None, limit: int) -> list[Event]:
        statement = select(Event).where(Event.org_id == organization_id, Event.recorded_at <= watermark)
        for column, value in ((Event.category, category), (Event.actor_user_id, actor_user_id),
                              (Event.target_user_id, target_user_id), (Event.project_id, project_id)):
            if value is not None:
                statement = statement.where(column == value)
        if start is not None:
            statement = statement.where(Event.occurred_at >= start)
        if end is not None:
            statement = statement.where(Event.occurred_at < end)
        if position is not None:
            statement = statement.where(tuple_(Event.occurred_at, Event.id) < tuple_(*position))
        return list((await session.execute(statement.order_by(Event.occurred_at.desc(), Event.id.desc()).limit(limit + 1))).scalars())
