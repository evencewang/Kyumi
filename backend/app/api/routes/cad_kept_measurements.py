"""A person's kept measurements and Measure History on one file version (cad-lab-port-v2 card
6.3; design D8, 28.4A, R2-8A, R3-9A). `GET /v1/files/{file_version_id}/cad-measurements` answers
the caller's saved list (empty when never saved, without inserting); `PUT` saves the whole list,
tagged with the lab bundle id it was made on. Organization and user identity come from the
authenticated principal, never the payload.
"""
from __future__ import annotations

from functools import lru_cache
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Response

from app.api.contracts import VersionedApiError
from app.authorization.integration import DeclaredRouteRequirement, declare_route_actions
from app.core.runtime_database import get_runtime_database
from app.schemas.cad_kept_measurements import CadKeptMeasurements, CadKeptMeasurementsSave
from app.services.cad_kept_measurements import RepositoryCadKeptMeasurementsService

router = APIRouter()
files_read_requirement = declare_route_actions("files.read")


@lru_cache(maxsize=1)
def get_cad_kept_measurements_service() -> RepositoryCadKeptMeasurementsService:
    """Local provider until the shared dependency registry is wired."""
    return RepositoryCadKeptMeasurementsService(get_runtime_database())


def _version_id(file_version_id: str) -> UUID:
    try:
        return UUID(file_version_id)
    except ValueError as error:
        raise VersionedApiError(400, "invalid_request", "A valid file version id is required.") from error


@router.get("/files/{file_version_id}/cad-measurements", response_model=CadKeptMeasurements)
async def get_cad_kept_measurements(
    file_version_id: str,
    response: Response,
    requirement: Annotated[DeclaredRouteRequirement, Depends(files_read_requirement)],
    service: RepositoryCadKeptMeasurementsService = Depends(get_cad_kept_measurements_service),
) -> CadKeptMeasurements:
    """The caller's kept measurements and Measure History on this file version: the lab's list as
    it was saved, with the lab bundle id it was made on (the viewer shows a list from an earlier
    conversion once, then clears it); an empty list and no bundle id when never saved. Anyone who
    may read the file, on any revision."""
    response.headers["Cache-Control"] = "private, no-store"
    return await service.get(requirement.principal, _version_id(file_version_id))


@router.put("/files/{file_version_id}/cad-measurements", response_model=CadKeptMeasurements)
async def put_cad_kept_measurements(
    file_version_id: str,
    command: CadKeptMeasurementsSave,
    response: Response,
    requirement: Annotated[DeclaredRouteRequirement, Depends(files_read_requirement)],
    service: RepositoryCadKeptMeasurementsService = Depends(get_cad_kept_measurements_service),
) -> CadKeptMeasurements:
    """Save the caller's whole list on this file version (the lab's `measurements.save(list)`),
    tagged with the lab bundle id it was made on; the previous list is replaced. At most 50
    records and 256 KiB; the lab owns the records' content."""
    result = await service.save(requirement.principal, _version_id(file_version_id), command=command)
    response.headers["Cache-Control"] = "private, no-store"
    return result
