"""External proposal commands and authenticated organization review."""
from functools import lru_cache
from uuid import UUID

from fastapi import APIRouter, Depends, Response

from app.api.dependencies import get_file_upload_storage, get_durable_processing_service, require_request_credentials, require_supabase_user
from app.api.routes.share_links import get_share_link_service, optional_share_identity
from app.auth import InteractiveUserPrincipal, RequestCredentialContext
from app.core.runtime_database import get_runtime_database
from app.schemas.share_proposals import (
    CreateShareProposalCommand, ProposalCapabilityCommand, ProposalReviewCommand,
    ProposalUploadCommand, ProposalUploadProjection, ShareProposalProjection, ShareProposalsProjection, ProposalDownloadProjection,
)
from app.services.share_access import ShareIdentity
from app.services.share_proposals import ShareProposalService

router = APIRouter()


@lru_cache(maxsize=1)
def get_share_proposal_service() -> ShareProposalService:
    return ShareProposalService(get_runtime_database(), get_share_link_service(), get_file_upload_storage(), processing=get_durable_processing_service())


def _private(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["Referrer-Policy"] = "no-referrer"


@router.post("/public/snapshot-shares/proposals/list", response_model=ShareProposalsProjection)
async def list_shared_proposals(command: ProposalCapabilityCommand, response: Response,
    identity: ShareIdentity = Depends(optional_share_identity), service: ShareProposalService = Depends(get_share_proposal_service)):
    _private(response)
    return await service.list_shared(command.capability, identity)


@router.post("/public/snapshot-shares/proposals", response_model=ShareProposalProjection, status_code=201)
async def create_share_proposal(command: CreateShareProposalCommand, response: Response,
    identity: ShareIdentity = Depends(optional_share_identity), service: ShareProposalService = Depends(get_share_proposal_service)):
    _private(response)
    return await service.create(command, identity)


@router.post("/public/snapshot-shares/proposals/{proposal_id}/uploads", response_model=ProposalUploadProjection, status_code=201)
async def reserve_proposal_upload(proposal_id: UUID, command: ProposalUploadCommand, response: Response,
    identity: ShareIdentity = Depends(optional_share_identity), credentials: RequestCredentialContext = Depends(require_request_credentials),
    service: ShareProposalService = Depends(get_share_proposal_service)):
    _private(response)
    return await service.reserve(proposal_id, command, identity, credentials)


@router.post("/public/snapshot-shares/proposals/{proposal_id}/uploads/{upload_id}/finalize", response_model=ShareProposalProjection)
async def finalize_proposal_upload(proposal_id: UUID, upload_id: UUID, command: ProposalCapabilityCommand, response: Response,
    identity: ShareIdentity = Depends(optional_share_identity), service: ShareProposalService = Depends(get_share_proposal_service)):
    _private(response)
    return await service.finalize(proposal_id, upload_id, command.capability, identity)


@router.post("/public/snapshot-shares/proposals/{proposal_id}/submit", response_model=ShareProposalProjection)
async def submit_proposal(proposal_id: UUID, command: ProposalCapabilityCommand, response: Response,
    identity: ShareIdentity = Depends(optional_share_identity), service: ShareProposalService = Depends(get_share_proposal_service)):
    _private(response)
    return await service.submit(proposal_id, command.capability, identity)


@router.get("/parts/{part_id}/share-proposals", response_model=ShareProposalsProjection)
async def list_member_proposals(part_id: UUID, response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user), service: ShareProposalService = Depends(get_share_proposal_service)):
    _private(response)
    return await service.list_member(principal, part_id)


@router.post("/share-proposals/{proposal_id}/review", response_model=ShareProposalProjection)
async def review_proposal(proposal_id: UUID, command: ProposalReviewCommand, response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user), service: ShareProposalService = Depends(get_share_proposal_service)):
    _private(response)
    result = await service.review(principal, proposal_id, command)
    service.wake_processing()
    return result


@router.get("/share-proposals/{proposal_id}/uploads/{upload_id}/download", response_model=ProposalDownloadProjection)
async def download_proposed_file(proposal_id: UUID, upload_id: UUID, response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user), credentials: RequestCredentialContext = Depends(require_request_credentials),
    service: ShareProposalService = Depends(get_share_proposal_service)):
    _private(response)
    return await service.download_member(principal, credentials, proposal_id, upload_id)
