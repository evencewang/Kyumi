"""Draft routes, the revisions read and the first revision's file writes
(10-drafts; contract sections 4.2, 4.3). The file write paths name the
revision's number, which is 1 unless the node was born at another (R334)."""

from __future__ import annotations

from functools import lru_cache
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Path, Response

from app.api.contracts import IDEMPOTENCY_KEY_HEADER, OPERATION_ID_HEADER
from app.api.dependencies import require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.core.runtime_database import get_runtime_database
from app.schemas.drafts import (
    DraftDeletionProjection,
    DraftProjection,
    PartRevisionsProjection,
    PutDraftFileCommand,
    PutRevisionOneFileCommand,
    RenameDraftCommand,
    RevisionOneFilesProjection,
    StartDraftCommand,
)
from app.services.drafts import DraftService


router = APIRouter()


@lru_cache(maxsize=1)
def get_draft_service() -> DraftService:
    return DraftService(get_runtime_database())


@router.get("/parts/{part_id}/revisions", response_model=PartRevisionsProjection)
async def get_part_revisions(
    part_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DraftService = Depends(get_draft_service),
) -> PartRevisionsProjection:
    """Released revisions newest first with note, release, approvals or
    `no_approval`, `from_revision` and `files_editable`; then the live drafts,
    in review included, each with its moved line."""
    response.headers["Cache-Control"] = "private, no-store"
    return await service.revisions(principal, part_id=part_id)


@router.post(
    "/parts/{part_id}/revisions/{revision_number}/files",
    response_model=RevisionOneFilesProjection,
)
async def put_revision_one_file(
    part_id: UUID,
    revision_number: Annotated[int, Path(ge=1)],
    request: PutRevisionOneFileCommand,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DraftService = Depends(get_draft_service),
) -> RevisionOneFilesProjection:
    """Fill or replace the first revision's model or drawing with a file's
    current version while no draft is on the node and nothing has been
    released since; otherwise 409 `revision_read_only`. The number is the
    node's first, which is 1 unless it was born at another (R334); any other
    number answers `revision_read_only`."""
    response.headers["Cache-Control"] = "private, no-store"
    return await service.put_revision_one_file(
        principal,
        part_id=part_id,
        revision_number=revision_number,
        command=request,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )


@router.delete(
    "/parts/{part_id}/revisions/{revision_number}/files/{file_id}",
    response_model=RevisionOneFilesProjection,
)
async def delete_revision_one_file(
    part_id: UUID,
    revision_number: Annotated[int, Path(ge=1)],
    file_id: UUID,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DraftService = Depends(get_draft_service),
) -> RevisionOneFilesProjection:
    """Take a file off the node's first revision under the same condition; the
    file and its versions stay. The last model or drawing stays while related
    files stand (409 `related_files_remain`)."""
    response.headers["Cache-Control"] = "private, no-store"
    return await service.delete_revision_one_file(
        principal,
        part_id=part_id,
        revision_number=revision_number,
        file_id=file_id,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )


@router.get("/drafts/{draft_id}", response_model=DraftProjection)
async def get_draft(
    draft_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DraftService = Depends(get_draft_service),
) -> DraftProjection:
    """A draft with its files, the note seed, what is still open on its
    from-revision and whether the line moved."""
    response.headers["Cache-Control"] = "private, no-store"
    return await service.get(principal, draft_id=draft_id)


@router.post("/parts/{part_id}/drafts", response_model=DraftProjection, status_code=201)
async def start_draft(
    part_id: UUID,
    request: StartDraftCommand,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DraftService = Depends(get_draft_service),
) -> DraftProjection:
    """Up-rev: a draft from a picked base revision (the current one when
    none is named), aiming at a chosen number (the latest plus one when none
    is named), named at once, with no files. A base that is not one of the
    node's revisions answers 422 `base_revision_invalid`; a number at or
    below the latest 409 `target_taken` with `{latest, next}`; a part whose
    first revision has no model 409 `rev1_empty`; a node with no revision
    422. `carry_file_ids` is ignored (batch 03, no carry-over)."""
    response.headers["Cache-Control"] = "private, no-store"
    return await service.start(
        principal,
        part_id=part_id,
        command=request,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )


@router.patch("/drafts/{draft_id}", response_model=DraftProjection)
async def rename_draft(
    draft_id: UUID,
    request: RenameDraftCommand,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DraftService = Depends(get_draft_service),
) -> DraftProjection:
    """Name a draft; 409 `draft_in_review` while it is sent."""
    response.headers["Cache-Control"] = "private, no-store"
    return await service.rename(
        principal,
        draft_id=draft_id,
        command=request,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )


@router.delete("/drafts/{draft_id}", response_model=DraftDeletionProjection)
async def delete_draft(
    draft_id: UUID,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DraftService = Depends(get_draft_service),
) -> DraftDeletionProjection:
    """Delete a draft, withdrawing its pending ask first; its file versions stay."""
    response.headers["Cache-Control"] = "private, no-store"
    return await service.delete(
        principal,
        draft_id=draft_id,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )


@router.put("/drafts/{draft_id}/files/{slot}", response_model=DraftProjection)
async def put_draft_file(
    draft_id: UUID,
    slot: Literal["model", "drawing", "related"],
    request: PutDraftFileCommand,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DraftService = Depends(get_draft_service),
) -> DraftProjection:
    """Replace the model or drawing, or add a related row; 409 `draft_in_review`
    while the draft is sent."""
    response.headers["Cache-Control"] = "private, no-store"
    return await service.put_file(
        principal,
        draft_id=draft_id,
        slot=slot,
        command=request,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )


@router.delete("/drafts/{draft_id}/files/{row_id}", response_model=DraftProjection)
async def delete_draft_file(
    draft_id: UUID,
    row_id: UUID,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DraftService = Depends(get_draft_service),
) -> DraftProjection:
    """Take one file row off the draft; 409 `draft_in_review` while it is sent."""
    response.headers["Cache-Control"] = "private, no-store"
    return await service.delete_file(
        principal,
        draft_id=draft_id,
        row_id=row_id,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )
