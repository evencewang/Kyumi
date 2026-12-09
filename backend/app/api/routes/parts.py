from __future__ import annotations

from functools import lru_cache
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Response

from app.api.contracts import IDEMPOTENCY_KEY_HEADER, OPERATION_ID_HEADER, VersionedErrorEnvelope
from app.schemas.placement_quantity import EditPartPlacementCommand, EditPartPlacementResult
from app.schemas.structure_captures import ReleaseStructureSnapshotProjection
from app.api.dependencies import get_supabase_storage_service, require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.core.runtime_database import get_runtime_database
from app.schemas.parts import (
    CreateNodeCommand,
    NodeProjection,
    PartPage,
    PartProjection,
    PartTree,
    UpdatePartCommand,
)
from app.schemas.versions import SaveViewerPreferencesCommand, ViewerPreferences
from app.services.part_catalog import RepositoryPartService as PartService


router = APIRouter()


@lru_cache(maxsize=1)
def get_part_service() -> PartService:
    return PartService(get_runtime_database(), get_supabase_storage_service())


@router.get("/projects/{project_id}/tree", response_model=PartTree)
async def get_project_tree(
    project_id: UUID,
    response: Response,
    include: Annotated[
        list[Literal["revisions"]] | None,
        Query(
            description=(
                "Extra sections to fold into this read. `revisions` adds every "
                "visible Part's version graph, which the Versions screen would "
                "otherwise fetch one Part at a time."
            ),
        ),
    ] = None,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PartService = Depends(get_part_service),
) -> PartTree:
    """The whole containment tree in one request, root first, depth-first.

    The lanes fold in here rather than onto a route of their own because the
    screen that draws them already makes this call — so they cost no extra
    request — and because their id set is then this read's own visibility
    result, which a separate endpoint could only inherit by restating the rule.
    """
    response.headers["Cache-Control"] = "private, no-store"
    return await service.get_project_tree(
        principal,
        project_id=project_id,
        include_revisions="revisions" in (include or ()),
    )


@router.get("/projects/{project_id}/parts", response_model=PartPage)
async def list_project_parts(
    project_id: UUID,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PartService = Depends(get_part_service),
) -> PartPage:
    return await service.list_project_parts(principal, project_id=project_id)


@router.post(
    "/projects/{project_id}/nodes",
    response_model=NodeProjection,
    status_code=201,
)
async def create_node(
    project_id: UUID,
    request: CreateNodeCommand,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PartService = Depends(get_part_service),
) -> NodeProjection:
    """A part or component under a parent, born at Revision 1 with its optional
    file; a part number held in the project answers 409 `part_number_taken`.
    The structure operation it writes carries the command's Operation-ID."""
    response.headers["Cache-Control"] = "private, no-store"
    return await service.create_node(
        principal,
        project_id=project_id,
        command=request,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )


@router.patch("/parts/{part_id}", response_model=NodeProjection)
async def update_part(
    part_id: UUID,
    request: UpdatePartCommand,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PartService = Depends(get_part_service),
) -> NodeProjection:
    """Edit node: name and part number; a kind in the body answers 422 and a
    part number held in the project 409 `part_number_taken`. A repeated
    Idempotency-Key replays the first answer."""
    response.headers["Cache-Control"] = "private, no-store"
    return await service.update_part(
        principal,
        part_id=part_id,
        command=request,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )


@router.get("/parts/{part_id}", response_model=PartProjection)
async def get_part(
    part_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PartService = Depends(get_part_service),
) -> PartProjection:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.get_part(principal, part_id=part_id)


@router.patch(
    "/parts/{part_id}/placements/{usage_id}",
    response_model=EditPartPlacementResult,
    operation_id="editPartPlacement",
    responses={status: {"model": VersionedErrorEnvelope} for status in (400, 401, 403, 404, 409, 422, 500, 503)},
)
async def edit_part_placement(
    part_id: UUID,
    usage_id: UUID,
    request: EditPartPlacementCommand,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PartService = Depends(get_part_service),
) -> EditPartPlacementResult:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.edit_part_placement(
        principal, part_id=part_id, usage_id=usage_id, command=request,
        operation_id=operation_id, idempotency_key=idempotency_key,
    )


@router.get(
    "/parts/{part_id}/revisions/{revision_number}/structure",
    response_model=ReleaseStructureSnapshotProjection,
    operation_id="getReleaseStructureSnapshot",
    responses={status: {"model": VersionedErrorEnvelope} for status in (401, 403, 404, 409, 500)},
)
async def get_release_structure_snapshot(
    part_id: UUID,
    revision_number: int,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PartService = Depends(get_part_service),
) -> ReleaseStructureSnapshotProjection:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.get_release_structure_snapshot(principal, part_id=part_id, revision_number=revision_number)


@router.get(
    "/parts/{part_id}/viewer-preferences",
    response_model=ViewerPreferences,
)
async def get_part_viewer_preferences(
    part_id: UUID,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PartService = Depends(get_part_service),
) -> ViewerPreferences:
    return await service.get_part_viewer_preferences(principal, part_id=part_id)


@router.put(
    "/parts/{part_id}/viewer-preferences",
    response_model=ViewerPreferences,
)
async def put_part_viewer_preferences(
    part_id: UUID,
    request: SaveViewerPreferencesCommand,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PartService = Depends(get_part_service),
) -> ViewerPreferences:
    return await service.put_part_viewer_preferences(
        principal, part_id=part_id, command=request
    )
