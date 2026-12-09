"""Organization API keys and API sessions (kyumi-app#128).

Signed in (a member, in the active organization):
- `GET /v1/organizations/{organization_id}/api-keys`: the caller's keys, or every
  member's for the owner.
- `POST /v1/organizations/{organization_id}/api-keys`: a key for the caller; the
  answer is the only time the key is sent.
- `DELETE /v1/organizations/{organization_id}/api-keys/{api_key_id}`: revoke.
- `GET /v1/organizations/{organization_id}/api-sessions/{user_code}`: what the
  approval page shows the key's issuer.
- `POST /v1/organizations/{organization_id}/api-sessions/{user_code}/decision`:
  the issuer approves (for one hour) or denies.

With an API key alone (these refuse a signed-in session):
- `POST /v1/api-sessions`: start a session for the key's issuer to approve.
- `GET /v1/api-sessions/current`: where that session stands (`X-Kyumi-Api-Session`).

Every response is `private, no-store`.
"""

from __future__ import annotations

from functools import lru_cache
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Request, Response

from app.api.contracts import API_SESSION_HEADER, OPERATION_ID_HEADER, VersionedApiError
from app.api.dependencies import get_api_key_access_service, require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.auth.api_keys import API_KEY_PREFIX
from app.core.runtime_database import get_runtime_database
from app.schemas.api_keys import (
    ApiKeyList,
    ApiKeyProjection,
    ApiSessionDecisionCommand,
    ApiSessionRequestProjection,
    ApiSessionStarted,
    ApiSessionState,
    CreateApiKeyCommand,
    CreatedApiKeyProjection,
)
from app.services.api_key_access import ApiKeyAccessService
from app.services.api_keys import ApiKeyService


router = APIRouter()

_NO_STORE = "private, no-store"


@lru_cache(maxsize=1)
def get_api_key_service() -> ApiKeyService:
    return ApiKeyService(get_runtime_database())


def require_api_key(authorization: str | None = Header(default=None)) -> str:
    """The bearer API key itself; a signed-in session is refused here."""
    scheme, _, token = (authorization or "").partition(" ")
    if scheme.lower() != "bearer" or not token.startswith(API_KEY_PREFIX):
        raise VersionedApiError(401, "API_KEY_REQUIRED", "This endpoint takes an API key.")
    return token


def _requested_ip(request: Request) -> str | None:
    """Shown to the issuer on the approval page; informative, not trusted."""
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    return forwarded or (request.client.host if request.client else None)


@router.get("/organizations/{organization_id}/api-keys", response_model=ApiKeyList)
async def list_api_keys(
    organization_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ApiKeyService = Depends(get_api_key_service),
) -> ApiKeyList:
    result = await service.list_keys(principal, organization_id)
    response.headers["Cache-Control"] = _NO_STORE
    return result


@router.post("/organizations/{organization_id}/api-keys", response_model=CreatedApiKeyProjection)
async def create_api_key(
    organization_id: UUID,
    command: CreateApiKeyCommand,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ApiKeyService = Depends(get_api_key_service),
) -> CreatedApiKeyProjection:
    # No receipt: replaying the answer would mean storing the key.
    del operation_id
    result = await service.create_key(principal, organization_id, command)
    response.headers["Cache-Control"] = _NO_STORE
    return result


@router.delete("/organizations/{organization_id}/api-keys/{api_key_id}", response_model=ApiKeyProjection)
async def revoke_api_key(
    organization_id: UUID,
    api_key_id: UUID,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ApiKeyService = Depends(get_api_key_service),
) -> ApiKeyProjection:
    del operation_id
    result = await service.revoke_key(principal, organization_id, api_key_id)
    response.headers["Cache-Control"] = _NO_STORE
    return result


@router.get(
    "/organizations/{organization_id}/api-sessions/{user_code}",
    response_model=ApiSessionRequestProjection,
)
async def read_api_session_request(
    organization_id: UUID,
    user_code: str,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ApiKeyService = Depends(get_api_key_service),
) -> ApiSessionRequestProjection:
    result = await service.session_request(principal, organization_id, user_code)
    response.headers["Cache-Control"] = _NO_STORE
    return result


@router.post(
    "/organizations/{organization_id}/api-sessions/{user_code}/decision",
    response_model=ApiSessionRequestProjection,
)
async def decide_api_session(
    organization_id: UUID,
    user_code: str,
    command: ApiSessionDecisionCommand,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ApiKeyService = Depends(get_api_key_service),
) -> ApiSessionRequestProjection:
    del operation_id
    result = await service.decide_session(
        principal, organization_id, user_code, approve=command.approve
    )
    response.headers["Cache-Control"] = _NO_STORE
    return result


@router.post("/api-sessions", response_model=ApiSessionStarted)
async def start_api_session(
    request: Request,
    response: Response,
    token: str = Depends(require_api_key),
    service: ApiKeyAccessService = Depends(get_api_key_access_service),
) -> ApiSessionStarted:
    result = await service.start_session(
        token,
        requested_ip=_requested_ip(request),
        requested_user_agent=request.headers.get("user-agent"),
    )
    response.headers["Cache-Control"] = _NO_STORE
    return result


@router.get("/api-sessions/current", response_model=ApiSessionState)
async def read_api_session(
    response: Response,
    token: str = Depends(require_api_key),
    session_token: Annotated[str | None, Header(alias=API_SESSION_HEADER)] = None,
    service: ApiKeyAccessService = Depends(get_api_key_access_service),
) -> ApiSessionState:
    result = await service.session_state(token, session_token)
    response.headers["Cache-Control"] = _NO_STORE
    return result
