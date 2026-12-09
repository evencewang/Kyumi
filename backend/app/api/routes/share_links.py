"""Member share management and verified visitor collaboration."""
from __future__ import annotations

from functools import lru_cache
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Response

from app.api.contracts import VersionedApiError
from app.api.dependencies import (get_supabase_storage_service,
    require_supabase_user, resolve_request_authentication)
from app.auth import InteractiveUserPrincipal
from app.core.config import get_settings
from app.core.identity_client import get_identity_client
from app.core.runtime_database import get_runtime_database
from app.schemas.share_links import (CreateShareLinkCommand, UpdateShareLinkCommand, ShareLinkProjection,
    ShareLinkListProjection, ShareEmailRequest, ShareEmailConfirm, ShareEmailChallengeProjection,
    ShareVisitorSessionProjection, ShareCommentCommand, ShareIssueCommand, ShareBundleCommand)
from app.schemas.share_links import ShareCapabilityCommand, ShareEntryProjection, ShareAcceptanceProjection
from app.schemas.cad_bundle import CadBundleReadV1
from app.services.share_access import ShareIdentity
from app.services.share_links import ShareLinkService
from app.services.share_verification import ShareEmailVerificationService


def share_headers(response: Response):
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"


router = APIRouter(dependencies=[Depends(share_headers)])


@lru_cache(maxsize=1)
def get_share_link_service() -> ShareLinkService:
    return ShareLinkService(get_runtime_database(), get_supabase_storage_service(), secret=get_settings().event_cursor_secret)


def optional_share_identity(authorization: str | None = Header(default=None)) -> ShareIdentity:
    if authorization is None:
        return ShareIdentity()
    authentication = resolve_request_authentication(authorization)
    # Email from JWT user_metadata is user-editable. Auth's fresh server-side user is the proof.
    try:
        user = get_identity_client().get_user(authentication.credentials.bearer_token())
    except Exception as error:
        raise VersionedApiError(401, "UNAUTHENTICATED", "Sign in again to continue.") from error
    if user.get("id") != str(authentication.principal.user_id) or user.get("is_anonymous", False):
        raise VersionedApiError(401, "UNAUTHENTICATED", "Sign in with a registered account.")
    email = user.get("email")
    verified = bool(email and user.get("email_confirmed_at"))
    metadata = user.get("user_metadata") or {}
    display_name = str(metadata.get("full_name") or metadata.get("name") or "Visitor").strip()[:200] or "Visitor"
    return ShareIdentity(user_id=authentication.principal.user_id,
        email=email.strip().lower() if email else None, email_verified=verified,
        display_name=display_name, principal=authentication.principal)


@router.post("/projects/{project_id}/share-links", response_model=ShareLinkProjection)
async def create_share_link(project_id: UUID, command: CreateShareLinkCommand,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user), service: ShareLinkService = Depends(get_share_link_service)):
    return await service.create(principal, project_id, command)


@router.post("/public/snapshot-shares/entry", response_model=ShareEntryProjection)
async def share_entry(command: ShareCapabilityCommand,
    service: ShareLinkService = Depends(get_share_link_service)):
    from app.services.project_guest_invites import share_entry as read_entry
    return await read_entry(service, command.capability)


@router.post("/public/snapshot-shares/accept", response_model=ShareAcceptanceProjection)
async def accept_share(command: ShareCapabilityCommand,
    identity: ShareIdentity = Depends(optional_share_identity), service: ShareLinkService = Depends(get_share_link_service)):
    from app.services.project_guest_invites import accept_project_guest
    return await accept_project_guest(service, command.capability, identity)


@router.get("/projects/{project_id}/share-links", response_model=ShareLinkListProjection)
async def list_share_links(project_id: UUID, principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ShareLinkService = Depends(get_share_link_service)):
    return await service.list_links(principal, project_id)


@router.patch("/projects/{project_id}/share-links/{link_id}", response_model=ShareLinkProjection)
async def update_share_link(project_id: UUID, link_id: UUID, command: UpdateShareLinkCommand,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user), service: ShareLinkService = Depends(get_share_link_service)):
    return await service.update(principal, project_id, link_id, command)


@router.post("/projects/{project_id}/share-links/{link_id}/revoke", response_model=ShareLinkProjection)
async def revoke_share_link(project_id: UUID, link_id: UUID, principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: ShareLinkService = Depends(get_share_link_service)):
    return await service.update(principal, project_id, link_id, None)


@router.post("/public/snapshot-shares/verify-email/request", response_model=ShareEmailChallengeProjection)
async def request_share_email(command: ShareEmailRequest, service: ShareLinkService = Depends(get_share_link_service)):
    return await ShareEmailVerificationService(service, get_settings()).request(command)


@router.post("/public/snapshot-shares/verify-email/confirm", response_model=ShareVisitorSessionProjection)
async def confirm_share_email(command: ShareEmailConfirm, service: ShareLinkService = Depends(get_share_link_service)):
    return await ShareEmailVerificationService(service, get_settings()).confirm(command)


@router.post("/public/snapshot-shares/issues/{issue_id}/comments")
async def share_comment(issue_id: UUID, command: ShareCommentCommand, identity: ShareIdentity = Depends(optional_share_identity),
    service: ShareLinkService = Depends(get_share_link_service)):
    return await service.comment(command, issue_id, identity)


@router.post("/public/snapshot-shares/issues")
async def share_issue(command: ShareIssueCommand, identity: ShareIdentity = Depends(optional_share_identity),
    service: ShareLinkService = Depends(get_share_link_service)):
    return await service.create_issue(command, identity)


@router.post("/public/snapshot-shares/cad-bundle", response_model=CadBundleReadV1)
async def share_bundle(command: ShareBundleCommand, identity: ShareIdentity = Depends(optional_share_identity),
    service: ShareLinkService = Depends(get_share_link_service)):
    from app.services.share_viewer import read_share_bundle
    return await read_share_bundle(service, command, identity)
