from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import InteractiveUserPrincipal


@dataclass
class PersonalStateRow:
    preferences_initialized: bool
    recents_initialized: bool
    preferences: dict[str, Any]
    field_versions: dict[str, int]
    recents: list[dict[str, Any]]


class ProjectPersonalStateRepository:
    @staticmethod
    def identity(principal: InteractiveUserPrincipal) -> dict[str, str]:
        return {"org": str(principal.requested_org_id), "user": str(principal.user_id)}

    async def lock(self, session: AsyncSession, principal: InteractiveUserPrincipal) -> PersonalStateRow:
        identity = self.identity(principal)
        # The primary key resolves simultaneous first-use imports, including
        # two transactions which both observed an uninitialized browser state.
        await session.execute(text("""
            insert into public.project_personal_states (org_id, user_id)
            values (cast(:org as uuid), cast(:user as uuid))
            on conflict (org_id, user_id) do nothing
        """), identity)
        row = (await session.execute(text("""
            select preferences_initialized, recents_initialized, preferences,
                   field_versions, recents
            from public.project_personal_states
            where org_id = cast(:org as uuid) and user_id = cast(:user as uuid)
            for update
        """), identity)).mappings().one()
        return PersonalStateRow(**row)

    async def save(self, session: AsyncSession, principal: InteractiveUserPrincipal, state: PersonalStateRow) -> None:
        await session.execute(text("""
            update public.project_personal_states
            set preferences_initialized = :preferences_initialized,
                recents_initialized = :recents_initialized,
                preferences = cast(:preferences as jsonb),
                field_versions = cast(:field_versions as jsonb),
                recents = cast(:recents as jsonb)
            where org_id = cast(:org as uuid) and user_id = cast(:user as uuid)
        """), {
            **self.identity(principal),
            "preferences_initialized": state.preferences_initialized,
            "recents_initialized": state.recents_initialized,
            "preferences": json.dumps(state.preferences),
            "field_versions": json.dumps(state.field_versions),
            "recents": json.dumps(state.recents),
        })

    async def recent_epoch(self, session: AsyncSession, principal: InteractiveUserPrincipal, project_id: str) -> int | None:
        return (await session.execute(text("""
            select recents_epoch from public.projects
            where org_id = cast(:org as uuid) and id = cast(:project as uuid)
              and status = 'active'
        """), {**self.identity(principal), "project": project_id})).scalar_one_or_none()
