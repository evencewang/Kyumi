"""GD&T frames, datums, texts, surface finishes and welds on one file version (cad-lab-port-v2
card 7.3; design D8, 28.3A, 29.3A, R3-10A, PK6 A): listed for anyone who may read the file, saved
and removed by anyone who may write it, versioned per item, last save wins. Organization and user
identity come from the authenticated principal, never the payload.
"""
from __future__ import annotations

from functools import lru_cache
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Response, status

from app.api.contracts import VersionedApiError
from app.authorization.integration import DeclaredRouteRequirement, declare_route_actions
from app.core.runtime_database import get_runtime_database
from app.schemas.cad_annotations import CadAnnotationRemove, CadAnnotationSave, CadAnnotationsV1, CadAnnotationView
from app.services.cad_annotations import RepositoryCadAnnotationsService

router = APIRouter()
files_read_requirement = declare_route_actions("files.read")
files_write_requirement = declare_route_actions("files.write")


@lru_cache(maxsize=1)
def get_cad_annotations_service() -> RepositoryCadAnnotationsService:
    """Local provider until the shared dependency registry is wired."""
    return RepositoryCadAnnotationsService(get_runtime_database())


def _uuid(value: str, what: str) -> UUID:
    try:
        return UUID(value)
    except ValueError as error:
        raise VersionedApiError(400, "invalid_request", f"A valid {what} is required.") from error


@router.get("/files/{file_version_id}/cad-annotations", response_model=CadAnnotationsV1)
async def list_cad_annotations(
    file_version_id: str,
    response: Response,
    requirement: Annotated[DeclaredRouteRequirement, Depends(files_read_requirement)],
    service: RepositoryCadAnnotationsService = Depends(get_cad_annotations_service),
) -> CadAnnotationsV1:
    """The file version's annotations (GD&T frames, datums, texts, surface finishes, welds) as the
    viewer keeps them, each with its `id`, `version` and who added it; shared with everyone who may
    read the file. A new revision's file version starts with none (R3-10A)."""
    response.headers["Cache-Control"] = "private, no-store"
    return await service.list(requirement.principal, _uuid(file_version_id, "file version id"))


@router.put("/files/{file_version_id}/cad-annotations/{annotation_id}", response_model=CadAnnotationView)
async def save_cad_annotation(
    file_version_id: str,
    annotation_id: str,
    command: CadAnnotationSave,
    response: Response,
    requirement: Annotated[DeclaredRouteRequirement, Depends(files_write_requirement)],
    service: RepositoryCadAnnotationsService = Depends(get_cad_annotations_service),
) -> CadAnnotationView:
    """Save one annotation under the caller's id (create or replace; the lab's
    `annotations.save(item, expectedVersion?)`), for anyone who may write the file (29.3A). The
    item takes a fresh `version`; with `expectedVersion` the save is refused (409
    `cad_annotation_conflict`) when someone else saved since, which is how an undo step is
    dropped; without it the last save wins (R3-10A). Everyone on the project receives
    `cad_annotations.changed.v1`."""
    item_id = _uuid(annotation_id, "annotation id")
    if not command.names(item_id):
        raise VersionedApiError(422, "annotation_id", "The record's id must match the annotation id in the path.")
    result = await service.save(requirement.principal, _uuid(file_version_id, "file version id"), item_id, command=command)
    response.headers["Cache-Control"] = "private, no-store"
    return result


@router.delete("/files/{file_version_id}/cad-annotations/{annotation_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_cad_annotation(
    file_version_id: str,
    annotation_id: str,
    command: CadAnnotationRemove,
    requirement: Annotated[DeclaredRouteRequirement, Depends(files_write_requirement)],
    service: RepositoryCadAnnotationsService = Depends(get_cad_annotations_service),
) -> Response:
    """Remove one annotation (the lab's `annotations.remove(id, expectedVersion)`): 404 when it is
    gone already, 409 when someone else saved it since the version named; everyone on the project
    receives `cad_annotations.changed.v1`."""
    await service.remove(requirement.principal, _uuid(file_version_id, "file version id"),
                         _uuid(annotation_id, "annotation id"), command=command)
    return Response(status_code=status.HTTP_204_NO_CONTENT, headers={"Cache-Control": "private, no-store"})
