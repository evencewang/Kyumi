from __future__ import annotations

from functools import lru_cache
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Response

from app.api.contracts import IDEMPOTENCY_KEY_HEADER, OPERATION_ID_HEADER, api_key_scope
from app.authorization.integration import DeclaredRouteRequirement, declare_route_actions
from app.api.dependencies import (
    get_durable_processing_service,
    get_supabase_storage_service,
    require_supabase_user,
)
from app.auth import InteractiveUserPrincipal
from app.core.runtime_database import get_runtime_database
from app.schemas.cad_orientation import CadOrientationV1, SaveCadOrientation
from app.schemas.versions import (
    FilePage,
    FileVersionDownloadProjection,
    FileVersionPage,
    SaveViewerPreferencesCommand,
    VersionDisplayProjection,
    ViewerPreferences,
)
from app.schemas.parts import (
    FileVersionPartContextsProjection,
    RelatedFileCommand,
    RelatedFileMutationProjection,
)
from app.schemas.processing import (
    ProcessingArtifactAccessV1,
    ProcessingArtifactMetadataV1,
)
from app.services.cad_orientation import RepositoryCadOrientationService
from app.services.part_catalog import RepositoryPartService as PartService
from app.services.processing_runtime import DurableProcessingService
from app.services.related_file_catalog import RepositoryRelatedFileService


router = APIRouter()
files_read_requirement = declare_route_actions("files.read")
files_write_requirement = declare_route_actions("files.write")


@lru_cache(maxsize=1)
def get_part_service() -> PartService:
    """Local provider until the shared dependency registry is wired."""

    database = get_runtime_database()
    return PartService(
        database,
        get_supabase_storage_service(),
    )


@lru_cache(maxsize=1)
def get_cad_orientation_service() -> RepositoryCadOrientationService:
    """Local provider until the shared dependency registry is wired."""

    return RepositoryCadOrientationService(get_runtime_database())


@lru_cache(maxsize=1)
def get_related_file_service() -> RepositoryRelatedFileService:
    """Local provider until the shared dependency registry is wired."""

    return RepositoryRelatedFileService(get_runtime_database())


@router.get(
    "/projects/{project_id}/files",
    response_model=FilePage,
    openapi_extra=api_key_scope("files:read"),
)
async def list_project_files(
    project_id: UUID,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PartService = Depends(get_part_service),
) -> FilePage:
    return await service.list_project_files(principal, project_id=project_id)


@router.get(
    "/files/{file_id}/versions",
    response_model=FileVersionPage,
    openapi_extra=api_key_scope("files:read"),
)
async def list_file_versions(
    file_id: UUID,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PartService = Depends(get_part_service),
) -> FileVersionPage:
    return await service.list_file_versions(principal, file_id=file_id)


@router.post(
    "/file-versions/{file_version_id}/download-grant",
    response_model=FileVersionDownloadProjection,
    openapi_extra=api_key_scope("files:read"),
)
async def create_file_version_download(
    file_version_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PartService = Depends(get_part_service),
) -> FileVersionDownloadProjection:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.create_file_version_download(
        principal,
        file_version_id=file_version_id,
    )


@router.post(
    "/parts/{part_id}/checkins/{checkin_id}/file-versions/{file_version_id}/download-grant",
    response_model=FileVersionDownloadProjection,
)
async def create_snapshot_file_download(
    part_id: UUID,
    checkin_id: UUID,
    file_version_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PartService = Depends(get_part_service),
) -> FileVersionDownloadProjection:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.create_snapshot_file_download(
        principal,
        part_id=part_id,
        checkin_id=checkin_id,
        file_version_id=file_version_id,
    )


@router.post(
    "/parts/{part_id}/checkins/{checkin_id}/related-files",
    response_model=RelatedFileMutationProjection,
)
async def mutate_related_files(
    part_id: UUID,
    checkin_id: UUID,
    command: RelatedFileCommand,
    response: Response,
    operation_id: Annotated[UUID, Header(alias=OPERATION_ID_HEADER)],
    idempotency_key: Annotated[str, Header(alias=IDEMPOTENCY_KEY_HEADER)],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: RepositoryRelatedFileService = Depends(get_related_file_service),
) -> RelatedFileMutationProjection:
    """Associate or soft-remove one Related supplemental file (#64).

    Association binds an already-uploaded File Version to the exact Check-in
    with one canonical classification; removal soft-removes only the
    association — the underlying project file is never deleted. Retries carry
    the standard idempotency headers and replay the original outcome.
    """
    result = await service.mutate_related_file(
        principal,
        part_id=part_id,
        checkin_id=checkin_id,
        command=command,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )
    response.headers["Cache-Control"] = "private, no-store"
    return result


@router.get(
    "/projects/{project_id}/file-versions/{file_version_id}/part-contexts",
    response_model=FileVersionPartContextsProjection,
)
async def get_file_version_part_contexts(
    project_id: UUID,
    file_version_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PartService = Depends(get_part_service),
) -> FileVersionPartContextsProjection:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.file_version_part_contexts(
        principal,
        project_id=project_id,
        file_version_id=file_version_id,
    )


@router.get(
    "/parts/{part_id}/checkins/{checkin_id}/file-versions/{file_version_id}/processing-artifacts",
    response_model=list[ProcessingArtifactMetadataV1],
)
async def list_snapshot_processing_artifacts(
    part_id: UUID,
    checkin_id: UUID,
    file_version_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DurableProcessingService = Depends(get_durable_processing_service),
) -> list[ProcessingArtifactMetadataV1]:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.list_snapshot_artifacts(
        principal,
        part_id=part_id,
        checkin_id=checkin_id,
        file_version_id=file_version_id,
    )


@router.post(
    "/parts/{part_id}/checkins/{checkin_id}/processing-artifacts/{artifact_id}/access",
    response_model=ProcessingArtifactAccessV1,
)
async def access_snapshot_processing_artifact(
    part_id: UUID,
    checkin_id: UUID,
    artifact_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: DurableProcessingService = Depends(get_durable_processing_service),
) -> ProcessingArtifactAccessV1:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.access_snapshot_artifact(
        principal,
        part_id=part_id,
        checkin_id=checkin_id,
        artifact_id=artifact_id,
    )


@router.get(
    "/projects/{project_id}/version-display",
    response_model=VersionDisplayProjection,
)
async def get_project_version_display(
    project_id: UUID,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PartService = Depends(get_part_service),
) -> VersionDisplayProjection:
    return await service.get_project_version_display(
        principal,
        project_id=project_id,
    )


@router.get(
    "/file-versions/{file_version_id}/viewer-preferences",
    response_model=ViewerPreferences,
)
async def get_viewer_preferences(
    file_version_id: UUID,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PartService = Depends(get_part_service),
) -> ViewerPreferences:
    return await service.get_viewer_preferences(
        principal,
        file_version_id=file_version_id,
    )


@router.put(
    "/file-versions/{file_version_id}/viewer-preferences",
    response_model=ViewerPreferences,
)
async def put_viewer_preferences(
    file_version_id: UUID,
    request: SaveViewerPreferencesCommand,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: PartService = Depends(get_part_service),
) -> ViewerPreferences:
    return await service.put_viewer_preferences(
        principal,
        file_version_id=file_version_id,
        command=request,
    )


@router.get(
    "/file-versions/{file_version_id}/orientation",
    response_model=CadOrientationV1,
)
async def get_file_version_orientation(
    file_version_id: UUID,
    response: Response,
    requirement: Annotated[DeclaredRouteRequirement, Depends(files_read_requirement)],
    service: RepositoryCadOrientationService = Depends(get_cad_orientation_service),
) -> CadOrientationV1:
    """The revision's Up and Front, shared by everyone who may read the file, with who set it and
    when, and `canEdit` (the caller may write the file). A revision nobody turned answers +Z up,
    -Y front with `setBy` and `setAt` null; a new revision always starts there."""
    response.headers["Cache-Control"] = "private, no-store"
    return await service.get(requirement.principal, file_version_id)


@router.put(
    "/file-versions/{file_version_id}/orientation",
    response_model=CadOrientationV1,
)
async def put_file_version_orientation(
    file_version_id: UUID,
    command: SaveCadOrientation,
    response: Response,
    requirement: Annotated[DeclaredRouteRequirement, Depends(files_write_requirement)],
    service: RepositoryCadOrientationService = Depends(get_cad_orientation_service),
) -> CadOrientationV1:
    """Save the revision's Up and Front for everyone on the file (anyone who may write the file, on
    any revision; the last save wins). Front must be square to Up (422). The default, +Z up and -Y
    front, resets the revision. A change reaches everyone on the project as
    `cad_orientation.changed.v1`; saving the value already stored changes nothing."""
    response.headers["Cache-Control"] = "private, no-store"
    return await service.put(requirement.principal, file_version_id, command=command)
