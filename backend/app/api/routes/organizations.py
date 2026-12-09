from __future__ import annotations

from functools import lru_cache
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Response, status

from app.api.contracts import OPERATION_ID_HEADER
from app.api.dependencies import require_bootstrap_user, require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.core.config import get_settings
from app.core.runtime_database import get_runtime_database
from app.schemas.organizations import (
    AuthContextProjection,
    BootstrapOrganizationCommand,
    CreateOrganizationInviteCommand,
    InviteResolutionProjection,
    InviteTokenCommand,
    MemberRemovalPreviewProjection,
    ProfileProjection,
    TransferOrganizationOwnershipCommand,
    UpdateOrganizationMemberRoleCommand,
    UpdateProfileCommand,
)
from app.services.invite_email import build_invite_mailer
from app.services.organizations import OrganizationService


router = APIRouter()


@lru_cache(maxsize=1)
def get_organization_service() -> OrganizationService:
    return OrganizationService(
        get_runtime_database(),
        invite_mailer=build_invite_mailer(get_settings()),
    )


@router.get(
    "/auth/context",
    response_model=AuthContextProjection,
)
async def get_auth_context(
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_bootstrap_user),
    service: OrganizationService = Depends(get_organization_service),
) -> AuthContextProjection:
    context = await service.get_auth_context(principal)
    response.headers["Cache-Control"] = "private, no-store"
    return context


@router.patch(
    "/me/profile",
    response_model=ProfileProjection,
    description="Save the caller's own name.",
)
async def update_my_profile(
    command: UpdateProfileCommand,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_bootstrap_user),
    service: OrganizationService = Depends(get_organization_service),
) -> ProfileProjection:
    profile = await service.update_profile(principal, full_name=command.full_name)
    response.headers["Cache-Control"] = "private, no-store"
    return profile


@router.post("/organizations/bootstrap", response_model=dict[str, Any])
async def bootstrap_organization(
    command: BootstrapOrganizationCommand,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_bootstrap_user),
    service: OrganizationService = Depends(get_organization_service),
) -> dict[str, Any]:
    organization = await service.bootstrap(
        principal,
        name=command.name,
        slug=command.slug,
        operation_id=operation_id,
    )
    response.headers["Cache-Control"] = "private, no-store"
    return organization


@router.get(
    "/organizations/{organization_id}/members",
    response_model=list[dict[str, Any]],
)
async def list_organization_members(
    organization_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: OrganizationService = Depends(get_organization_service),
) -> list[dict[str, Any]]:
    members = await service.list_members(principal, organization_id)
    response.headers["Cache-Control"] = "private, no-store"
    return members


@router.patch(
    "/organizations/{organization_id}/members/{user_id}/role",
    response_model=dict[str, Any],
)
async def update_organization_member_role(
    organization_id: UUID,
    user_id: UUID,
    command: UpdateOrganizationMemberRoleCommand,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: OrganizationService = Depends(get_organization_service),
) -> dict[str, Any]:
    del operation_id
    result = await service.update_member_role(
        principal, organization_id=organization_id, user_id=user_id, role_key=command.role_key,
    )
    response.headers["Cache-Control"] = "private, no-store"
    return result


@router.get(
    "/organizations/{organization_id}/invites",
    response_model=list[dict[str, Any]],
)
async def list_organization_invites(
    organization_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: OrganizationService = Depends(get_organization_service),
) -> list[dict[str, Any]]:
    invites = await service.list_invites(principal, organization_id)
    response.headers["Cache-Control"] = "private, no-store"
    return invites


@router.post(
    "/organizations/{organization_id}/invites",
    response_model=dict[str, Any],
)
async def create_organization_invite(
    organization_id: UUID,
    command: CreateOrganizationInviteCommand,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: OrganizationService = Depends(get_organization_service),
) -> dict[str, Any]:
    invite = await service.create_invite(
        principal,
        organization_id=organization_id,
        email=command.email,
        role_key=command.role_key,
        expires_in=command.expires_in,
        operation_id=operation_id,
    )
    response.headers["Cache-Control"] = "private, no-store"
    return invite


@router.delete(
    "/organizations/{organization_id}/invites/{invite_id}",
    response_model=dict[str, Any],
    description="Withdraw a pending invite. Its link stops working; a retry answers the withdrawn invite.",
)
async def withdraw_organization_invite(
    organization_id: UUID,
    invite_id: UUID,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: OrganizationService = Depends(get_organization_service),
) -> dict[str, Any]:
    del operation_id
    invite = await service.withdraw_invite(
        principal,
        organization_id=organization_id,
        invite_id=invite_id,
    )
    response.headers["Cache-Control"] = "private, no-store"
    return invite


@router.post(
    "/organization-invites/resolve",
    response_model=InviteResolutionProjection | None,
    description="A pending invite by its token, or null: its org, role and who sent it.",
)
async def resolve_organization_invite(
    command: InviteTokenCommand,
    response: Response,
    service: OrganizationService = Depends(get_organization_service),
) -> dict[str, Any] | None:
    invite = await service.resolve_invite(command.token)
    response.headers["Cache-Control"] = "private, no-store"
    return invite


@router.post(
    "/organization-invites/accept",
    response_model=dict[str, Any],
)
async def accept_organization_invite(
    command: InviteTokenCommand,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_bootstrap_user),
    service: OrganizationService = Depends(get_organization_service),
) -> dict[str, Any]:
    del operation_id
    accepted = await service.accept_invite(principal, command.token)
    response.headers["Cache-Control"] = "private, no-store"
    return accepted


@router.post(
    "/organizations/{organization_id}/members/{user_id}/remove-preview",
    response_model=MemberRemovalPreviewProjection,
)
async def preview_organization_member_removal(
    organization_id: UUID,
    user_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: OrganizationService = Depends(get_organization_service),
) -> MemberRemovalPreviewProjection:
    preview = await service.remove_member_preview(
        principal,
        organization_id=organization_id,
        user_id=user_id,
    )
    response.headers["Cache-Control"] = "private, no-store"
    return preview


@router.delete(
    "/organizations/{organization_id}/members/{user_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def remove_organization_member(
    organization_id: UUID,
    user_id: UUID,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: OrganizationService = Depends(get_organization_service),
) -> None:
    await service.remove_member(
        principal,
        organization_id=organization_id,
        user_id=user_id,
        operation_id=operation_id,
    )
    response.headers["Cache-Control"] = "private, no-store"


@router.post(
    "/organizations/{organization_id}/ownership-transfer",
    response_model=dict[str, Any],
)
async def transfer_organization_ownership(
    organization_id: UUID,
    command: TransferOrganizationOwnershipCommand,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: OrganizationService = Depends(get_organization_service),
) -> dict[str, Any]:
    del operation_id
    organization = await service.transfer_ownership(
        principal,
        organization_id=organization_id,
        user_id=command.user_id,
    )
    response.headers["Cache-Control"] = "private, no-store"
    return organization
