"""The per-person CAD viewer settings (cad-lab-port-v2 card 3.10; design D9, R4-5A).

`GET /v1/cad-viewer-preferences/current` answers the caller's saved settings (`{}` when never
saved, without inserting); `PATCH` saves the fields sent, field by field, and pushes
`cad_viewer_settings.changed.v1` to the caller's other tabs. Organization and user identity come
from the authenticated principal, never the payload.
"""

from __future__ import annotations

from functools import lru_cache

from fastapi import APIRouter, Depends, Response

from app.api.dependencies import require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.core.runtime_database import get_runtime_database
from app.schemas.cad_viewer_preferences import CadViewerPreferences, CadViewerSettingsPatch
from app.services.cad_viewer_preferences import RepositoryCadViewerPreferencesService

router = APIRouter()


@lru_cache(maxsize=1)
def get_cad_viewer_preferences_service() -> RepositoryCadViewerPreferencesService:
    """Local provider until the shared dependency registry is wired."""

    return RepositoryCadViewerPreferencesService(get_runtime_database())


@router.get("/cad-viewer-preferences/current", response_model=CadViewerPreferences)
async def get_current_cad_viewer_preferences(
    response: Response,
    user: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: RepositoryCadViewerPreferencesService = Depends(get_cad_viewer_preferences_service),
) -> CadViewerPreferences:
    """The caller's saved CAD viewer settings: the fields they have set; an absent field means
    the viewer's default."""
    response.headers["Cache-Control"] = "private, no-store"
    return await service.get_current(user)


@router.patch("/cad-viewer-preferences/current", response_model=CadViewerPreferences)
async def patch_current_cad_viewer_preferences(
    command: CadViewerSettingsPatch,
    response: Response,
    user: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: RepositoryCadViewerPreferencesService = Depends(get_cad_viewer_preferences_service),
) -> CadViewerPreferences:
    """Save the settings sent, field by field, keeping every other saved field; the caller's
    other tabs receive `cad_viewer_settings.changed.v1` on the organization stream."""
    result = await service.patch_current(user, command=command)
    response.headers["Cache-Control"] = "private, no-store"
    return result
