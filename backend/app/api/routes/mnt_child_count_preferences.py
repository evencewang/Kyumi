"""The per-user MNT children-shown-per-parent default (#72).

`GET /v1/mnt-child-count-preferences/current` answers the caller's own
default (5 when never saved, without inserting); `PUT` accepts only the
strict integer 2..8. Organization and user identity come from the
authenticated principal, never the payload.
"""

from __future__ import annotations

from functools import lru_cache

from fastapi import APIRouter, Depends, Response

from app.api.dependencies import require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.core.runtime_database import get_runtime_database
from app.schemas.mnt_child_count_preferences import (
    MntChildCountPreference,
    SaveMntChildCountPreferenceCommand,
)
from app.services.mnt_child_count_preferences import (
    RepositoryMntChildCountPreferencesService,
)


router = APIRouter()


@lru_cache(maxsize=1)
def get_mnt_child_count_preferences_service() -> (
    RepositoryMntChildCountPreferencesService
):
    """Local provider until the shared dependency registry is wired."""

    return RepositoryMntChildCountPreferencesService(get_runtime_database())


@router.get(
    "/mnt-child-count-preferences/current",
    response_model=MntChildCountPreference,
)
async def get_current_mnt_child_count_preference(
    user: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: RepositoryMntChildCountPreferencesService = Depends(
        get_mnt_child_count_preferences_service
    ),
) -> MntChildCountPreference:
    return await service.get_current(user)


@router.put(
    "/mnt-child-count-preferences/current",
    response_model=MntChildCountPreference,
)
async def put_current_mnt_child_count_preference(
    command: SaveMntChildCountPreferenceCommand,
    response: Response,
    user: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: RepositoryMntChildCountPreferencesService = Depends(
        get_mnt_child_count_preferences_service
    ),
) -> MntChildCountPreference:
    result = await service.put_current(user, command=command)
    response.headers["Cache-Control"] = "private, no-store"
    return result
