import asyncio
from io import BytesIO
from typing import Annotated, Literal
from urllib.parse import quote
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Header, Query, Response, status
from fastapi.responses import StreamingResponse

from app.api.dependencies import (
    get_ai_qa_service,
    get_report_service,
    require_request_credentials,
    require_supabase_user,
)
from app.auth import InteractiveUserPrincipal, RequestCredentialContext
from app.core.constants import ErrorCode
from app.api.observability import note_request_diagnostic
from app.core.observability import OperationalLogger
from app.core.errors import ApiError
from app.schemas.api import (
    AskReportRequest,
    AskReportResponse,
    ProjectTimelineReportRequest,
    ReportRunResponse,
)
from app.services.ai_qa import AiQaService
from app.services.ai_synthesis import AiSynthesisError
from app.services.report_pdf import build_pdf_filename, render_report_pdf
from app.services.report_catalog import RepositoryReportService as DurableReportService


logger = OperationalLogger(__name__)

router = APIRouter(prefix="/reports")


@router.post(
    "/project-timeline",
    response_model=ReportRunResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def create_project_timeline_report(
    request: ProjectTimelineReportRequest,
    response: Response,
    operation_header: Annotated[str | None, Header(alias="X-Operation-ID")] = None,
    idempotency_header: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
    user: InteractiveUserPrincipal = Depends(require_supabase_user),
    credentials: RequestCredentialContext = Depends(require_request_credentials),
    report_service: DurableReportService = Depends(get_report_service),
) -> ReportRunResponse:
    # Temporarily disabled: we are not in a position to generate a solid report
    # yet, so refuse up front rather than enqueue a run the durable worker
    # cannot finish. Accepting the request only creates a report_runs row that
    # retries until it exhausts its attempts. Delete this block to re-enable.
    raise ApiError(
        501,
        ErrorCode.NOT_IMPLEMENTED,
        "Project timeline report generation is temporarily unavailable.",
    )

    operation_id, idempotency_key = _report_command_ids(
        operation_header,
        idempotency_header,
    )
    run = await report_service.create_project_timeline_report(
        project_id=request.project_id,
        include_ai=request.include_ai,
        user=user,
        credentials=credentials,
        operation_id=operation_id,
        idempotency_key=idempotency_key,
    )
    response.headers["X-Operation-ID"] = str(operation_id)
    response.headers["Idempotency-Key"] = str(idempotency_key)
    response.headers["X-Report-Run-ID"] = run.report_run_id
    response.headers["Location"] = f"/reports/{run.report_run_id}"
    response.headers["Cache-Control"] = "private, no-store"
    return run


@router.get("", response_model=ReportRunResponse | None)
async def get_latest_project_timeline_report(
    response: Response,
    project_id: UUID = Query(),
    report_type: Literal["project_timeline"] = Query(default="project_timeline"),
    latest: bool = Query(default=True),
    succeeded_only: bool = Query(default=False),
    user: InteractiveUserPrincipal = Depends(require_supabase_user),
    credentials: RequestCredentialContext = Depends(require_request_credentials),
    report_service: DurableReportService = Depends(get_report_service),
) -> ReportRunResponse | None:
    del report_type
    if not latest:
        raise ApiError(
            400,
            ErrorCode.INVALID_REQUEST,
            "Only the latest report projection is supported.",
        )
    response.headers["Cache-Control"] = "private, no-store"
    return await report_service.get_latest_project_timeline_report(
        project_id=project_id,
        succeeded_only=succeeded_only,
        user=user,
        credentials=credentials,
    )


@router.post("/{report_run_id}/ask", response_model=AskReportResponse)
async def ask_report(
    report_run_id: UUID,
    request: AskReportRequest,
    user: InteractiveUserPrincipal = Depends(require_supabase_user),
    credentials: RequestCredentialContext = Depends(require_request_credentials),
    report_service: DurableReportService = Depends(get_report_service),
    qa_service: AiQaService = Depends(get_ai_qa_service),
) -> AskReportResponse:
    # Same access rule as reading the report run itself.
    run = await report_service.get_report_run(
        report_run_id=report_run_id,
        user=user,
        credentials=credentials,
    )

    if run.status != "succeeded" or not isinstance(run.payload_json, dict):
        raise ApiError(
            409,
            ErrorCode.PRECONDITION_FAILED,
            "Ask Kyumi AI is available after a report run succeeds.",
        )
    if not qa_service.is_configured:
        raise ApiError(
            501,
            ErrorCode.NOT_IMPLEMENTED,
            "AI provider is not configured on this server.",
        )

    try:
        qa = await qa_service.ask(
            payload=run.payload_json,
            result_json=run.result_json if isinstance(run.result_json, dict) else None,
            question=request.question,
            history=[turn.model_dump() for turn in request.history],
        )
    except AiSynthesisError as exc:
        status_code = 504 if exc.code == ErrorCode.AI_TIMEOUT else 502
        raise ApiError(status_code, exc.code, exc.message) from exc

    return AskReportResponse(
        answer=qa.answer,
        cited_event_ids=qa.cited_event_ids,
        model_name=qa.model_name,
        prompt_version=qa.prompt_version,
    )


@router.get("/{report_run_id}", response_model=ReportRunResponse)
async def get_report_run(
    report_run_id: UUID,
    user: InteractiveUserPrincipal = Depends(require_supabase_user),
    credentials: RequestCredentialContext = Depends(require_request_credentials),
    report_service: DurableReportService = Depends(get_report_service),
) -> ReportRunResponse:
    return await report_service.get_report_run(
        report_run_id=report_run_id,
        user=user,
        credentials=credentials,
    )


@router.get("/{report_run_id}/export/pdf")
async def export_report_pdf(
    report_run_id: UUID,
    include_ai: bool = Query(default=True),
    user: InteractiveUserPrincipal = Depends(require_supabase_user),
    credentials: RequestCredentialContext = Depends(require_request_credentials),
    report_service: DurableReportService = Depends(get_report_service),
) -> StreamingResponse:
    run = await report_service.get_report_run(
        report_run_id=report_run_id,
        user=user,
        credentials=credentials,
    )

    if run.payload_json is None:
        raise ApiError(
            400,
            ErrorCode.PRECONDITION_FAILED,
            "PDF export requires a report payload. Generate the report first.",
        )
    if run.status not in ("succeeded", "failed"):
        raise ApiError(
            409,
            ErrorCode.PRECONDITION_FAILED,
            "PDF export is only available after report generation completes.",
        )

    if not isinstance(run.payload_json, dict):
        raise ApiError(
            500,
            ErrorCode.PROCESSING_FAILED,
            "Report payload is malformed.",
        )

    ai_result = run.result_json if include_ai else None

    try:
        pdf_bytes = await asyncio.to_thread(
            render_report_pdf,
            run.payload_json,
            ai_result if isinstance(ai_result, dict) else None,
            include_ai and isinstance(ai_result, dict),
            run.report_type,
        )
    except ValueError as exc:
        logger.warning("PDF rendering was rejected.", event="integration.report_render_failed",
                       report_run_id=str(report_run_id), status=422)
        raise ApiError(422, ErrorCode.PRECONDITION_FAILED, str(exc)) from exc
    except Exception as exc:
        logger.error("PDF rendering failed.", event="integration.report_render_failed",
                     report_run_id=str(report_run_id), status=500, error=exc,
                     diagnostic_id=note_request_diagnostic())
        raise ApiError(500, ErrorCode.EXPORT_FAILED, "PDF generation failed.") from None

    filename = build_pdf_filename(report_type=run.report_type, payload=run.payload_json)
    ascii_safe = (
        filename.encode("ascii", errors="replace").decode("ascii").replace("?", "_")
    )
    utf8_encoded = quote(filename, safe=" -_.~")

    return StreamingResponse(
        BytesIO(pdf_bytes),
        media_type="application/pdf",
        headers={
            "Content-Disposition": f"attachment; filename=\"{ascii_safe}\"; filename*=UTF-8''{utf8_encoded}",
            "Content-Length": str(len(pdf_bytes)),
        },
    )


def _report_command_ids(
    operation_header: str | None,
    idempotency_header: str | None,
) -> tuple[UUID, UUID]:
    if operation_header is None and idempotency_header is None:
        logger.info("legacy_report_create_missing_headers")
        return uuid4(), uuid4()
    if operation_header is None or idempotency_header is None:
        raise ApiError(
            400,
            ErrorCode.INVALID_COMMAND_HEADERS,
            "X-Operation-ID and Idempotency-Key must be provided together.",
        )
    try:
        return UUID(operation_header), UUID(idempotency_header)
    except ValueError as error:
        raise ApiError(
            400,
            ErrorCode.INVALID_COMMAND_HEADERS,
            "Report command headers must be UUIDs.",
        ) from error
