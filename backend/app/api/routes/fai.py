from __future__ import annotations

from functools import lru_cache
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Response

from app.api.contracts import VersionedApiError
from app.api.dependencies import require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.core.runtime_database import get_runtime_database
from app.schemas.fai import (
    CreateFaiReportRequest,
    CreateFaiReportResult,
    DecideFaiReportRequest,
    EmptyFaiCommand,
    FaiCharacteristicMutationResult,
    FaiMeasurementMutationResult,
    FaiReport,
    FaiReportDetail,
    FaiReportPage,
    FaiReportVersion,
    PutFaiCharacteristicRequest,
    PutFaiMeasurementRequest,
)
from app.services.fai_catalog import RepositoryFaiService as FaiService


router = APIRouter()


@lru_cache(maxsize=1)
def get_fai_service() -> FaiService:
    return FaiService(get_runtime_database())


def _version(value: str | None) -> int:
    if not value or len(value) < 3 or value[0] != '"' or value[-1] != '"':
        raise VersionedApiError(
            428,
            "fai_version_required",
            "A quoted FAI aggregate version is required.",
        )
    try:
        version = int(value[1:-1])
    except ValueError as error:
        raise VersionedApiError(
            428,
            "fai_version_required",
            "A quoted FAI aggregate version is required.",
        ) from error
    if version < 1:
        raise VersionedApiError(
            428,
            "fai_version_required",
            "A quoted FAI aggregate version is required.",
        )
    return version


@router.get("/projects/{project_id}/fai-reports", response_model=FaiReportPage)
async def list_fai_reports(
    project_id: UUID,
    response: Response,
    milestone_id: UUID | None = None,
    cursor: str | None = None,
    limit: int = Query(default=100, ge=1, le=200),
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: FaiService = Depends(get_fai_service),
) -> FaiReportPage:
    page = await service.list_reports(principal, project_id, milestone_id, cursor, limit)
    response.headers["Cache-Control"] = "private, no-store"
    return page


@router.get("/fai-reports/{report_id}", response_model=FaiReportDetail)
async def get_fai_report(
    report_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: FaiService = Depends(get_fai_service),
) -> FaiReportDetail:
    detail = await service.get_report(principal, report_id)
    response.headers["ETag"] = f'"{detail.report.aggregate_version}"'
    response.headers["Cache-Control"] = "private, no-store"
    return detail


@router.post(
    "/projects/{project_id}/fai-reports",
    response_model=CreateFaiReportResult,
)
async def create_fai_report(
    project_id: UUID,
    command: CreateFaiReportRequest,
    idempotency_key: Annotated[UUID, Header(alias="Idempotency-Key")],
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: FaiService = Depends(get_fai_service),
) -> CreateFaiReportResult:
    return await service.create_report(principal, project_id, idempotency_key, command)


@router.post(
    "/fai-reports/{report_id}/characteristics",
    response_model=FaiCharacteristicMutationResult,
)
async def create_fai_characteristic(
    report_id: UUID,
    command: PutFaiCharacteristicRequest,
    idempotency_key: Annotated[UUID, Header(alias="Idempotency-Key")],
    if_match: Annotated[str | None, Header(alias="If-Match")] = None,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: FaiService = Depends(get_fai_service),
) -> FaiCharacteristicMutationResult:
    return await service.put_characteristic(
        principal,
        report_id,
        None,
        _version(if_match),
        idempotency_key,
        command,
    )


@router.put(
    "/fai-reports/{report_id}/characteristics/{characteristic_id}",
    response_model=FaiCharacteristicMutationResult,
)
async def update_fai_characteristic(
    report_id: UUID,
    characteristic_id: UUID,
    command: PutFaiCharacteristicRequest,
    idempotency_key: Annotated[UUID, Header(alias="Idempotency-Key")],
    if_match: Annotated[str | None, Header(alias="If-Match")] = None,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: FaiService = Depends(get_fai_service),
) -> FaiCharacteristicMutationResult:
    return await service.put_characteristic(
        principal,
        report_id,
        characteristic_id,
        _version(if_match),
        idempotency_key,
        command,
    )


@router.delete(
    "/fai-reports/{report_id}/characteristics/{characteristic_id}",
    response_model=FaiReportVersion,
)
async def delete_fai_characteristic(
    report_id: UUID,
    characteristic_id: UUID,
    idempotency_key: Annotated[UUID, Header(alias="Idempotency-Key")],
    if_match: Annotated[str | None, Header(alias="If-Match")] = None,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: FaiService = Depends(get_fai_service),
) -> FaiReportVersion:
    return await service.delete_characteristic(
        principal,
        report_id,
        characteristic_id,
        _version(if_match),
        idempotency_key,
    )


@router.put(
    "/fai-reports/{report_id}/characteristics/{characteristic_id}/measurement",
    response_model=FaiMeasurementMutationResult,
)
async def put_fai_measurement(
    report_id: UUID,
    characteristic_id: UUID,
    command: PutFaiMeasurementRequest,
    idempotency_key: Annotated[UUID, Header(alias="Idempotency-Key")],
    if_match: Annotated[str | None, Header(alias="If-Match")] = None,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: FaiService = Depends(get_fai_service),
) -> FaiMeasurementMutationResult:
    return await service.put_measurement(
        principal,
        report_id,
        characteristic_id,
        _version(if_match),
        idempotency_key,
        command,
    )


@router.post("/fai-reports/{report_id}/submit", response_model=FaiReport)
async def submit_fai_report(
    report_id: UUID,
    _command: EmptyFaiCommand,
    idempotency_key: Annotated[UUID, Header(alias="Idempotency-Key")],
    if_match: Annotated[str | None, Header(alias="If-Match")] = None,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: FaiService = Depends(get_fai_service),
) -> FaiReport:
    return await service.submit(principal, report_id, _version(if_match), idempotency_key)


@router.post("/fai-reports/{report_id}/decision", response_model=FaiReport)
async def decide_fai_report(
    report_id: UUID,
    command: DecideFaiReportRequest,
    idempotency_key: Annotated[UUID, Header(alias="Idempotency-Key")],
    if_match: Annotated[str | None, Header(alias="If-Match")] = None,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: FaiService = Depends(get_fai_service),
) -> FaiReport:
    return await service.decide(
        principal,
        report_id,
        _version(if_match),
        idempotency_key,
        command.decision,
    )
