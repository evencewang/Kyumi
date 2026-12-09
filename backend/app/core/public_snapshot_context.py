from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.runtime_database import RuntimeDatabase


class PublicSnapshotContextError(RuntimeError):
    """Fail closed when the capability's tenant is not operational."""


@asynccontextmanager
async def public_snapshot_transaction(
    database: RuntimeDatabase,
    organization_id: UUID,
    link_id: UUID,
) -> AsyncIterator[AsyncSession]:
    """Enter the SELECT-only capability role after FastAPI verifies the HMAC."""

    async with database.session() as session:
        async with session.begin():
            await session.execute(
                text(
                    """
                    select
                      set_config('request.jwt.claim.sub', '', true),
                      set_config('request.jwt.claim.role', 'anonymous_snapshot_share', true),
                      set_config('request.jwt.claims', '{}', true),
                      set_config('app.current_user_id', '', true),
                      set_config('app.current_org_id', :organization_id, true),
                      set_config('app.current_access_kind', 'anonymous_snapshot_share', true),
                      set_config('app.current_grant_id', '', true),
                      set_config('app.current_share_link_id', :link_id, true)
                    """
                ),
                {
                    "organization_id": str(organization_id),
                    "link_id": str(link_id),
                },
            )
            await session.execute(text("set local role app_anonymous_share_reader"))
            lifecycle_state = (
                await session.execute(
                    text(
                        """
                        select lifecycle_state
                        from public.organizations
                        where org_id = cast(:organization_id as uuid)
                          and id = cast(:organization_id as uuid)
                        """
                    ),
                    {"organization_id": str(organization_id)},
                )
            ).scalar_one_or_none()
            if lifecycle_state != "active":
                raise PublicSnapshotContextError(
                    "The shared revision tenant is not operational."
                )
            yield session
