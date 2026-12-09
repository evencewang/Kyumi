"""Up-rev routes: send, approve, send back, withdraw, and the request read
(20-uprev; contract section 4.4)."""

from __future__ import annotations

from functools import lru_cache
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Response

from app.api.contracts import IDEMPOTENCY_KEY_HEADER, OPERATION_ID_HEADER
from app.api.dependencies import require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.core.runtime_database import get_runtime_database
from app.schemas.uprev import (
    SendBackCommand,
    SendDraftCommand,
    UprevRequestProjection,
    UprevRequestReadProjection,
)
from app.services.uprev import UprevService


router = APIRouter()


@lru_cache(maxsize=1)
def get_uprev_service() -> UprevService:
    return UprevService(get_runtime_database())


@router.post(
    "/drafts/{draft_id}/send", response_model=UprevRequestProjection, status_code=201
)
async def send_draft(
    draft_id: UUID,
    request: SendDraftCommand,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: UprevService = Depends(get_uprev_service),
) -> UprevRequestProjection:
    """Send an open draft for approval by the people picked, frozen at send;
    with nobody picked it releases at once. 409 `already_pending` while it
    waits, `stale_target` with the corrected pair when the line moved since
    the window opened. A revision that would hold no model and no drawing is
    refused before any ask is stored: 409 `related_files_remain` when the
    draft holds related files alone, `release_files_empty` when a part's
    draft holds nothing (an assembly's releases its structure alone), each
    with `details.to_revision` (batch 03)."""
    response.headers["Cache-Control"] = "private, no-store"
    return await service.send(
        principal,
        draft_id=draft_id,
        command=request,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )


@router.post("/uprev-requests/{request_id}/approve", response_model=UprevRequestProjection)
async def approve_request(
    request_id: UUID,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: UprevService = Depends(get_uprev_service),
) -> UprevRequestProjection:
    """Approve as a person asked who has not answered; the last approval
    releases. 409 `ask_ended` with how the ask ended once it is no longer
    pending."""
    response.headers["Cache-Control"] = "private, no-store"
    return await service.approve(
        principal,
        request_id=request_id,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )


@router.post("/uprev-requests/{request_id}/send-back", response_model=UprevRequestProjection)
async def send_back_request(
    request_id: UUID,
    request: SendBackCommand,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: UprevService = Depends(get_uprev_service),
) -> UprevRequestProjection:
    """Send back as a person asked who has not answered: the ask ends, the
    draft opens, and a Blocker carrying the note stands on the from-revision.
    409 `already_released` after the release, `ask_ended` otherwise."""
    response.headers["Cache-Control"] = "private, no-store"
    return await service.send_back(
        principal,
        request_id=request_id,
        command=request,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )


@router.post("/uprev-requests/{request_id}/withdraw", response_model=UprevRequestProjection)
async def withdraw_request(
    request_id: UUID,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: UprevService = Depends(get_uprev_service),
) -> UprevRequestProjection:
    """Withdraw a pending ask, by anyone in the org: the draft opens and
    every approver is asked again at the next send; one Activity line. 409
    `ask_ended` once it is no longer pending."""
    response.headers["Cache-Control"] = "private, no-store"
    return await service.withdraw(
        principal,
        request_id=request_id,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )


@router.get("/uprev-requests/{request_id}", response_model=UprevRequestReadProjection)
async def get_request(
    request_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: UprevService = Depends(get_uprev_service),
) -> UprevRequestReadProjection:
    """One ask as the Pending, Sent back and Review windows read it: who sent
    it, each answer, what is still open on the from-revision, the files,
    whether the line moved, and the Blockers raised since an approval. 404
    for an ask on a removed node."""
    response.headers["Cache-Control"] = "private, no-store"
    return await service.get(principal, request_id=request_id)
