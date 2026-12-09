from __future__ import annotations

import asyncio
from typing import Annotated, Any
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import JSONResponse

from app.api.contracts import VersionedApiError
from app.api.dependencies import (
    get_cad_bundle_read_service,
    get_cad_query_service,
    get_durable_processing_service,
    get_model_structure_projection_service,
    get_pdf_metadata_service,
    require_supabase_user,
)
from app.auth import InteractiveUserPrincipal
from app.authorization.integration import (
    DeclaredRouteRequirement,
    declare_route_actions,
)
from app.core.constants import ErrorCode
from app.core.errors import ApiError
from app.schemas.api import (
    ModelStructureResponse,
    DraftPdfMetadataRequest,
    DraftPdfMetadataResponse,
    EngineeringContextSuggestionsRequest,
    EngineeringContextSuggestionsResponse,
    ExtractedMetadataField,
)
from app.api.middleware import request_context_from_scope
from app.schemas.cad_bundle import CadBundleReadV1, CadBundleRetryV1
from app.schemas.cad_query import CadQueryRequest, CadQueryResponse
from app.schemas.drawing_thumbnail import DrawingThumbnailReadV1
from app.services.model_structure_runtime import ModelStructureProjectionService
from app.services.pdf_metadata import MetadataField, PdfMetadataService


router = APIRouter(prefix="/files")
files_read_requirement = declare_route_actions("files.read")
files_write_requirement = declare_route_actions("files.write")


def _engineering_field(field: MetadataField | None) -> ExtractedMetadataField | None:
    """Map an optional title-block MetadataField to the response schema (None stays None)."""
    if field is None:
        return None
    return ExtractedMetadataField(
        value=field.value, status=field.status, reason=field.reason
    )


@router.get("/{file_version_id}/model-structure", response_model=ModelStructureResponse)
async def get_model_structure(
    file_version_id: str,
    requirement: Annotated[
        DeclaredRouteRequirement,
        Depends(files_read_requirement),
    ],
    service: ModelStructureProjectionService = Depends(get_model_structure_projection_service),
) -> ModelStructureResponse:
    """Version-keyed read of the extracted model structure: the manifest (or a signed URL to it
    when large), or the extraction status/reason when flattened, running, or failed."""
    try:
        version_id = UUID(file_version_id)
    except ValueError as error:
        raise ApiError(
            400, ErrorCode.INVALID_REQUEST, "A valid file version id is required."
        ) from error
    return await service.get_model_structure(requirement.principal, version_id)


@router.get("/{file_version_id}/cad-bundle", response_model=CadBundleReadV1)
async def get_cad_bundle(
    file_version_id: str,
    request: Request,
    response: Response,
    requirement: Annotated[
        DeclaredRouteRequirement,
        Depends(files_read_requirement),
    ],
    queue: Annotated[bool, Query(description=(
        "True (the viewer's open): a missing or stale bundle is queued for conversion. False (a node "
        "card or a list reading the thumbnail): the same answer, and nothing is queued (CC48)."
    ))] = True,
    wait: Annotated[int, Query(ge=0, le=10, description=(
        "Seconds this read may wait for the bundle to change; 0 (the default) answers at once. It waits "
        "only when `after` is the current `stateVersion` and a build is queued or running, and answers "
        "when the bundle record changes or the time is up."
    ))] = 0,
    after: Annotated[int | None, Query(ge=0, description=(
        "The `stateVersion` of the answer the client already has; a missing or different one answers at once."
    ))] = None,
    service: Any = Depends(get_cad_bundle_read_service),
) -> CadBundleReadV1:
    """The CAD bundle of one file version (design D5): status (preparing, ready, stale, failed,
    unsupported), the lab bundle id, short-lived links to its display file and thumbnail, the
    measuring operations enabled, the STEP header's length unit and author system, and the last
    error. Never the retained B-rep. A read by anyone who may read the file queues a missing or
    stale bundle and answers preparing (or stale, keeping the previous bundle) until it converts;
    `queue=false` answers the same without queuing, for cards and lists (cad-lab-port-v2 3.3c).
    With `wait` and `after`, a read of a preparing bundle may wait for its record to change
    (long-poll-cad-bundle-read): `stateVersion`, `waitedMs` and `readyAgeMs` describe the wait."""
    try:
        version_id = UUID(file_version_id)
    except ValueError as error:
        raise VersionedApiError(
            400, "invalid_request", "A valid file version id is required."
        ) from error
    response.headers["Cache-Control"] = "private, no-store"
    return await service.get_cad_bundle(requirement.principal, version_id, queue=queue, wait=wait, after=after,
                                        is_disconnected=request.is_disconnected)


@router.post("/{file_version_id}/cad-bundle/retry", response_model=CadBundleRetryV1, status_code=202)
async def retry_cad_bundle(
    file_version_id: str,
    response: Response,
    requirement: Annotated[
        DeclaredRouteRequirement,
        Depends(files_write_requirement),
    ],
    service: Any = Depends(get_cad_bundle_read_service),
) -> CadBundleRetryV1:
    """Retry the CAD bundle conversion of one file version (cad-lab-port-v2 3.7; CC24): for
    anyone who may write the file, a new conversion is queued and 202 `{status: "pending"}`
    answers, whether the last build failed, the bundle is stale or it is current; the bundle
    read keeps serving the previous bundle until the new one completes. 409 `cad_bundle_busy`
    while a conversion is already queued or running; 403 otherwise; 422 for a file that is
    not a STEP."""
    try:
        version_id = UUID(file_version_id)
    except ValueError as error:
        raise VersionedApiError(
            400, "invalid_request", "A valid file version id is required."
        ) from error
    response.headers["Cache-Control"] = "private, no-store"
    return await service.retry(requirement.principal, version_id)


@router.get("/{file_version_id}/drawing-thumbnail", response_model=DrawingThumbnailReadV1)
async def get_drawing_thumbnail(
    file_version_id: str,
    response: Response,
    requirement: Annotated[
        DeclaredRouteRequirement,
        Depends(files_read_requirement),
    ],
    service: Any = Depends(get_durable_processing_service),
) -> DrawingThumbnailReadV1:
    """The drawing thumbnail of one file version (cad-lab-port-v2 3.8d, 58.15 A): for a PDF or an
    image, the first page fitted into a 512 px square (the sheet on its white paper, transparent
    around it), served as a short-lived signed link the way the bundle read serves a model's
    thumbnail. `ready`: the drawing's processing has finished; `thumbnail` is the link when a
    picture was made (a reprocess keeps the previous picture served) and null when the render was
    skipped; `preparing`: queued, running or not started; `failed`: the last processing failed and
    no picture exists; `unsupported`: a file that is not a drawing. The read never queues
    processing (the upload's kickoff and Retry do)."""
    try:
        version_id = UUID(file_version_id)
    except ValueError as error:
        raise VersionedApiError(
            400, "invalid_request", "A valid file version id is required."
        ) from error
    response.headers["Cache-Control"] = "private, no-store"
    return await service.read_drawing_thumbnail(requirement.principal, file_version_id=version_id)


async def cad_query_received() -> float:
    """Receipt of a geometry query: its total deadline counts from here. Declared first, so it
    runs before authentication."""
    return asyncio.get_running_loop().time()


@router.post("/{file_version_id}/cad-bundle/queries", response_model=CadQueryResponse,
             responses={422: {"model": CadQueryResponse, "description": "The lab's own failure (ok: false)."}})
async def query_cad_bundle(
    received: Annotated[float, Depends(cad_query_received)],
    file_version_id: UUID,
    body: CadQueryRequest,
    request: Request,
    requirement: Annotated[
        DeclaredRouteRequirement,
        Depends(files_read_requirement),
    ],
    service: Any = Depends(get_cad_query_service),
) -> JSONResponse:
    """Measure the displayed CAD bundle of one file version with the lab's own request: one
    operation per call (references, reference_frame, aggregate_length, aggregate_area, inspect,
    angle, properties or section_profile_v1; the lab's own request names), the body passed through to the
    lab's measuring code and the lab's answer returned unchanged, in model millimetres: 200 with the
    result, or 422 with the lab's failure (`ok: false`, `code`, `error`). The request names the lab
    bundle id it was prepared against; anything but the bundle the bundle read serves is 409
    cad_bundle_stale. 429 and 503 carry Retry-After and details.retryAfterSeconds; a quick operation
    is answered within 10 s, properties and section_profile_v1 within 30 s (504 cad_query_timeout)."""
    context = request_context_from_scope(request.scope)
    answer = await service.query(
        requirement.principal, file_version_id, body, received=received,
        request_id=context.request_id if context is not None else str(uuid4()),
    )
    return JSONResponse(status_code=answer.status, content=answer.body,
                        headers={"Cache-Control": "private, no-store"})


@router.post("/draft-pdf-metadata", response_model=DraftPdfMetadataResponse)
async def extract_draft_pdf_metadata(
    request: DraftPdfMetadataRequest,
    user: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PdfMetadataService = Depends(get_pdf_metadata_service),
) -> DraftPdfMetadataResponse:
    result = await service.extract_draft_pdf_metadata(
        draft_file_id=str(request.draft_file_id),
        user=user,
    )
    return DraftPdfMetadataResponse(
        draft_file_id=result.draft_file_id,
        source_file_name=result.source_file_name,
        part_name=ExtractedMetadataField(
            value=result.part_name.value,
            status=result.part_name.status,
            reason=result.part_name.reason,
        ),
        material=_engineering_field(result.material),
        surface_finish=_engineering_field(result.surface_finish),
        tolerances=_engineering_field(result.tolerances),
        revision=_engineering_field(result.revision),
        purpose=_engineering_field(result.purpose),
        model_name=result.model_name,
        prompt_version=result.prompt_version,
    )


@router.post(
    "/engineering-context-suggestions",
    response_model=EngineeringContextSuggestionsResponse,
)
async def suggest_engineering_context(
    request: EngineeringContextSuggestionsRequest,
    requirement: Annotated[
        DeclaredRouteRequirement,
        Depends(files_read_requirement),
    ],
    service: PdfMetadataService = Depends(get_pdf_metadata_service),
) -> EngineeringContextSuggestionsResponse:
    result = await service.suggest_engineering_context(
        project_id=request.project_id,
        user=requirement.principal,
        project_name=request.project_name,
        material_options=request.material_options,
        manufacturing_process_options=request.manufacturing_process_options,
        files=[file.model_dump() for file in request.files],
    )
    return EngineeringContextSuggestionsResponse(
        material=ExtractedMetadataField(
            value=result.material.value,
            status=result.material.status,
            reason=result.material.reason,
        ),
        manufacturing_process=ExtractedMetadataField(
            value=result.manufacturing_process.value,
            status=result.manufacturing_process.status,
            reason=result.manufacturing_process.reason,
        ),
        model_name=result.model_name,
        prompt_version=result.prompt_version,
    )
