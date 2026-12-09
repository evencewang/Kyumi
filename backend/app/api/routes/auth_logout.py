from functools import lru_cache
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Response

from app.api.contracts import OPERATION_ID_HEADER
from app.api.dependencies import require_bootstrap_user, require_request_credentials
from app.auth import InteractiveUserPrincipal, RequestCredentialContext
from app.core.config import get_settings
from app.core.runtime_database import get_runtime_database
from app.schemas.auth_logout import AuthLogoutCommand, AuthLogoutResult
from app.services.auth_logout import AuthLogoutService, SupabaseLogoutGateway


router = APIRouter()


@lru_cache(maxsize=1)
def get_auth_logout_service() -> AuthLogoutService:
    settings = get_settings()
    return AuthLogoutService(get_runtime_database(), SupabaseLogoutGateway(
        settings.supabase_url, settings.supabase_service_role_key,
    ))


async def close_auth_logout_service() -> None:
    if get_auth_logout_service.cache_info().currsize:
        await get_auth_logout_service().aclose()


@router.post("/auth/logout", response_model=AuthLogoutResult)
async def logout(
    command: AuthLogoutCommand,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_bootstrap_user),
    credentials: RequestCredentialContext = Depends(require_request_credentials),
    service: AuthLogoutService = Depends(get_auth_logout_service),
) -> AuthLogoutResult:
    result = await service.logout(principal, credentials, operation_id=operation_id, scope=command.scope)
    response.headers["Cache-Control"] = "private, no-store"
    return result
