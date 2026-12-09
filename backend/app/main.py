import asyncio
import logging
import os
import re
from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse

from app.api.dependencies import (
    close_cad_query_client,
    close_file_upload_storage,
    get_app_settings,
    get_durable_cad_bundle_worker,
    get_durable_model_structure_worker,
    get_domain_event_dispatcher,
    get_durable_processing_worker,
    get_durable_report_worker,
)
from app.api.contracts import VersionedApiError, versioned_error
from app.authorization.registry import PolicyConfigurationError
from app.api.middleware import (
    RequestBodyLimitMiddleware,
    ShareResponsePrivacyMiddleware,
    VersionedRequestContextMiddleware,
    request_context_from_scope,
)
from app.api.observability import OperationalLoggingMiddleware, mark_request_error
from app.api.origin_access import OriginAccessMiddleware, OriginAccessVerifier
from app.api.security_headers import ContentTypeOptionsMiddleware
from app.api.router import api_router
from app.core.constants import ErrorCode
from app.core.cad_bundle_database import close_cad_bundle_database, init_cad_bundle_database
from app.core.model_structure_database import close_model_structure_database, init_model_structure_database
from app.core.event_database import close_event_database, get_event_database, init_event_database
from app.services.security_audit_expiry_worker import SecurityAuditExpiryWorker
from app.api.routes.auth_logout import close_auth_logout_service
from app.core.processing_database import (
    close_processing_database,
    init_processing_database,
)
from app.core.errors import ApiError
from app.core.metrics import set_service as set_metric_service
from app.core.observability import OperationalLogger
from app.core.product_analytics import shutdown_product_analytics
from app.core.runtime_database import close_runtime_database, init_runtime_database
from app.core.unit_of_work import TenantContextError
from app.core.report_database import close_report_database, init_report_database
from app.core.notification_database import close_notification_database, init_notification_database
from app.services.durable_notification_worker import get_durable_notification_worker
from app.services.account_review_reminder import get_account_review_reminder
from app.schemas.api import ErrorBody, ErrorResponse
from app.schemas.cad_query import GENERATION_MISMATCH
from app.schemas.cad_query import MAX_BODY_BYTES as CAD_QUERY_MAX_BODY_BYTES
from app.schemas.telemetry import MAX_BODY_BYTES as CAD_OPEN_TIMING_MAX_BODY_BYTES
from app.services.occ_subprocess import kill_active_children, start_warm_children
from app.workers.cad_conversion import WARM_PRELOAD

logger = OperationalLogger(__name__)

settings = get_app_settings()


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    event_dispatcher = None
    security_audit_expiry_worker = None
    processing_worker = None
    report_worker = None
    notification_worker = None
    email_job_worker = None
    account_review_reminder = None
    assembly_worker = None
    cad_bundle_worker = None
    ready = False
    set_metric_service("api")  # the Service dimension of this process's EMF lines
    logger.info("Application startup began.", event="application.starting")
    try:
        runtime_ready = await init_runtime_database(settings)
        if not runtime_ready:
            raise RuntimeError("DATABASE_RUNTIME_URL is required.")
        if len(settings.event_cursor_secret) < 32:
            raise RuntimeError("EVENT_CURSOR_SECRET must be at least 32 characters.")
        await init_event_database(settings)
        event_dispatcher = get_domain_event_dispatcher()
        event_dispatcher.start()
        security_audit_expiry_worker = SecurityAuditExpiryWorker(get_event_database())
        security_audit_expiry_worker.start()
        processing_ready = await init_processing_database(settings)
        if not processing_ready:
            raise RuntimeError("PROCESSING_WORKER_DATABASE_URL is required.")
        processing_worker = get_durable_processing_worker()
        processing_worker.start()
        if settings.assembly_view_enabled:
            model_structure_ready = await init_model_structure_database(settings)
            if not model_structure_ready:
                raise RuntimeError("ASSEMBLY_WORKER_DATABASE_URL is required.")
            assembly_worker = get_durable_model_structure_worker()
            assembly_worker.start()
        if settings.cad_query_enabled:
            if not settings.cad_query_service_url:
                raise RuntimeError("CAD_QUERY_SERVICE_URL is required when CAD_QUERY_ENABLED is true.")
            if len(settings.cad_query_hmac_secret) < 32:
                raise RuntimeError("CAD_QUERY_HMAC_SECRET must be at least 32 characters.")
            # httpx logs every request URL at INFO: Storage object paths when links are signed,
            # and the internal service address.
            from app.services.cad_query_runtime import quiet_library_logs

            quiet_library_logs()
        # CAD bundles run as assembly_worker on their own engine, independent of
        # ASSEMBLY_VIEW_ENABLED (add-cad-bundle-foundation). The in-process worker is
        # exclusive with the conversion service by CAD_BUNDLE_WORKER_IN_API (CC49); the
        # read route and the enqueue only need CAD_BUNDLE_ENABLED.
        if settings.cad_bundle_enabled and settings.cad_bundle_worker_in_api:
            cad_bundle_ready = await init_cad_bundle_database(settings)
            if not cad_bundle_ready:
                raise RuntimeError("ASSEMBLY_WORKER_DATABASE_URL is required for CAD bundles.")
            cad_bundle_worker = get_durable_cad_bundle_worker()
            cad_bundle_worker.start()
            # While this process converts, it keeps one warm build child per slot, as the conversion
            # service does (supervise-cad-build-process-tree, design Decision 19): a build skips the
            # child's spawn and the converter's import. kill_active_children() closes it at shutdown.
            start_warm_children("cad_bundle", settings.cad_bundle_concurrency_limit, WARM_PRELOAD)
        report_ready = await init_report_database(settings)
        if not report_ready:
            raise RuntimeError("REPORT_WORKER_DATABASE_URL is required.")
        report_worker = get_durable_report_worker()
        report_worker.start()
        # Email notifications (OpenSpec change email-notifications): on only when SMTP, the app
        # URL, the unsubscribe secret and the worker's login are all configured.
        if settings.notification_email_enabled:
            if not await init_notification_database(settings):
                raise RuntimeError("NOTIFICATION_WORKER_DATABASE_URL is required.")
            notification_worker = get_durable_notification_worker()
            notification_worker.start()
        if settings.email_jobs_enabled:
            from app.api.routes.email_jobs import get_email_job_service
            from app.core.notification_database import get_notification_database
            from app.services.email_job_worker import EmailJobWorker
            if not await init_notification_database(settings):
                raise RuntimeError("NOTIFICATION_WORKER_DATABASE_URL is required for toldem jobs.")
            email_job_worker = EmailJobWorker(get_notification_database(), get_email_job_service())
            email_job_worker.start()
        # The account review reminder (add-product-analytics D6) shares the worker's login. It is
        # on only with an analytics key, and it never stops the API from starting.
        if settings.account_review_reminder_enabled:
            try:
                reminder_ready = await init_notification_database(settings)
            except Exception as error:
                logger.error(
                    "Account review reminder is off: the worker login failed.",
                    event="account_review.disabled",
                    error=error,
                )
                reminder_ready = False
            if reminder_ready:
                account_review_reminder = get_account_review_reminder()
                account_review_reminder.start()
        ready = True
        logger.info("Application is ready.", event="application.ready")
        yield
    except Exception as error:
        logger.error(
            "Application startup or runtime failed.",
            event="application.failed",
            error=error,
        )
        raise
    finally:
        if ready:
            logger.info(
                "Application shutdown drain began.",
                event="application.draining",
            )
        occ_workers = tuple(
            worker
            for worker in (processing_worker, assembly_worker, cad_bundle_worker)
            if worker is not None
        )
        try:
            if occ_workers:
                await asyncio.gather(*(worker.stop() for worker in occ_workers))
        finally:
            # Pending durable tasks have received cancellation, so native stragglers
            # can be killed without recording a deployment as a processing crash.
            kill_active_children()
        if report_worker is not None:
            await report_worker.stop()
        if email_job_worker is not None:
            await email_job_worker.stop()
        if notification_worker is not None:
            await notification_worker.stop()
        if account_review_reminder is not None:
            await account_review_reminder.stop()
        await close_notification_database()
        if event_dispatcher is not None:
            await event_dispatcher.stop()
        if security_audit_expiry_worker is not None:
            await security_audit_expiry_worker.stop()
        await close_event_database()
        await close_auth_logout_service()
        await close_processing_database()
        await close_model_structure_database()
        await close_cad_query_client()
        await close_file_upload_storage()
        await close_cad_bundle_database()
        await close_report_database()
        await close_runtime_database()
        await shutdown_product_analytics()
        if ready:
            logger.info("Application stopped.", event="application.stopped")


app = FastAPI(
    title=settings.app_name,
    version="0.2.0",
    description="Async model ingestion and processing API for Kyumi.",
    lifespan=lifespan,
)

# Compression, and the one thing to check before touching it: **this must never
# apply to the event stream.** `GZipResponder.apply_compression` never flushes,
# so a compressed `text/event-stream` buffers until the response ends — which
# for an SSE stream is never. Every freshness path in the product rides that
# stream, so the failure would present as "the app stopped updating", not as a
# compression bug.
#
# It is safe here for one reason, and it is version-dependent: the pinned
# Starlette 1.0.0 ships `DEFAULT_EXCLUDED_CONTENT_TYPES = ("text/event-stream",)`
# and matches it with `startswith`, which covers the `media_type` that
# `routes/events.py` sets. Bumping Starlette, or hand-rolling a compression
# middleware, means re-checking that exclusion rather than assuming it.
# `tests/test_api_middleware.py` fails if it stops holding.
#
# Second-order and non-breaking: `routes/reports.py` returns `application/pdf`,
# which is not excluded, so report downloads get recompressed and lose their
# explicit `Content-Length`. Correct but wasteful.
app.add_middleware(GZipMiddleware, minimum_size=1024)
# Inside CORS and the versioned request context (Starlette runs the last-added middleware
# outermost), so its 422 carries the request id and the CORS headers.
app.add_middleware(
    RequestBodyLimitMiddleware,
    path_pattern=rf"{settings.api_prefix}/files/[^/]+/cad-bundle/queries",
    limit_bytes=CAD_QUERY_MAX_BODY_BYTES,
)
# The CAD open timing summary (long-poll-cad-bundle-read, design Decision 9): 4 KiB, refused unread.
app.add_middleware(
    RequestBodyLimitMiddleware,
    path_pattern=rf"{settings.api_prefix}/telemetry/cad-open",
    limit_bytes=CAD_OPEN_TIMING_MAX_BODY_BYTES,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_allow_origins,
    allow_credentials=False,
    # A cross-origin fetch can read only these response headers besides the safelisted ones:
    # the wait of a 429 or 503, and the request id to quote in a report.
    expose_headers=["Retry-After", "X-Request-ID"],
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=[
        "Authorization",
        "Cache-Control",
        "Content-Type",
        "Idempotency-Key",
        "If-Match",
        "Last-Event-ID",
        "X-Operation-ID",
        "X-Kyumi-Organization-Id",
        "X-Kyumi-Group-Version",
    ],
    max_age=86400,
)
app.add_middleware(
    VersionedRequestContextMiddleware,
    path_prefixes=(
        f"{settings.api_prefix}/issues/",
        # Email notifications (OpenSpec change email-notifications).
        f"{settings.api_prefix}/notification-preferences/",
        f"{settings.api_prefix}/public/email-unsubscribe",
        f"{settings.api_prefix}/public/snapshot-shares",
        f"{settings.api_prefix}/share-proposals",
        f"{settings.api_prefix}/admin/",
        # Tasks and the caller's own reads (21-issues-tasks B4, B6).
        f"{settings.api_prefix}/tasks/",
        f"{settings.api_prefix}/me/",
        f"{settings.api_prefix}/thread-attachments/",
        f"{settings.api_prefix}/attachment-operations/",
        f"{settings.api_prefix}/projects/",
        f"{settings.api_prefix}/projects",
        f"{settings.api_prefix}/project-access",
        f"{settings.api_prefix}/project-permission-context",
        f"{settings.api_prefix}/project-grant-options",
        f"{settings.api_prefix}/project-role-permission-catalog",
        f"{settings.api_prefix}/external-contacts",
        f"{settings.api_prefix}/organizations/",
        f"{settings.api_prefix}/api-sessions",
        f"{settings.api_prefix}/auth/context",
        f"{settings.api_prefix}/external-collaborator-invitations",
        f"{settings.api_prefix}/reviews/",
        f"{settings.api_prefix}/checkins/",
        f"{settings.api_prefix}/events",
        f"{settings.api_prefix}/processing/",
        f"{settings.api_prefix}/project-drafts/",
        f"{settings.api_prefix}/upload-reservations/",
        f"{settings.api_prefix}/upload-operations/",
        f"{settings.api_prefix}/files/",
        f"{settings.api_prefix}/file-versions/",
        f"{settings.api_prefix}/parts/",
        # Drafts and up-rev asks (10-drafts, 20-uprev).
        f"{settings.api_prefix}/drafts/",
        f"{settings.api_prefix}/uprev-requests/",
        f"{settings.api_prefix}/changes/",
        f"{settings.api_prefix}/file-deletions",
        f"{settings.api_prefix}/project-deletions",
        f"{settings.api_prefix}/deletion-operations/",
        f"{settings.api_prefix}/fai-reports/",
        f"{settings.api_prefix}/documents",
    ),
)
app.add_middleware(OperationalLoggingMiddleware)
app.add_middleware(ShareResponsePrivacyMiddleware, api_prefix=settings.api_prefix)
# Staging only (KYU-335 Phase 2, task 4.3): outside every other middleware but the nosniff header,
# so a request without the origin Access assertion reaches nothing, and its refusal carries nosniff.
if settings.origin_access_enabled:
    app.add_middleware(
        OriginAccessMiddleware,
        verifier=OriginAccessVerifier(settings.origin_access_team, settings.origin_access_audience),
    )
# The outermost middleware this app adds, so every response it writes carries
# the header: file bytes, signed-URL grants, and every refusal answered by a
# handler (R336; the code review, finding 2.9). Starlette's own
# `ServerErrorMiddleware` sits above all of these, so the plain-text 500 it
# writes for an unhandled exception does not carry it; that body is Starlette's
# own text, not a file, and covering it would mean owning the 500 body for the
# whole service (the re-review, N2).
app.add_middleware(ContentTypeOptionsMiddleware)

app.include_router(api_router, prefix=settings.api_prefix)


def _log_request_error(request: Request, exc: Exception, status: int) -> None:
    context = request_context_from_scope(request.scope)
    code = getattr(exc, "code", None)
    if code not in tuple(ErrorCode):
        code = "internal_error" if status >= 500 else "request_rejected"
    reasons = {
        400: "Request was invalid.",
        401: "Request rejected: authentication required.",
        403: "Request rejected: permission denied.",
        404: "Requested resource was not found.",
        409: "Request conflicted with the current state.",
        422: "Request validation failed.",
        503: "Request failed: service temporarily unavailable.",
    }
    message = reasons.get(status, "Request failed." if status >= 500 else "Request rejected.")
    if mark_request_error(
        request.scope, error=exc if status >= 500 else None, code=code, message=message
    ):
        return
    logger.log(
        logging.ERROR if status >= 500 else logging.WARNING,
        message,
        event="http.request_failed" if status >= 500 else "http.request_rejected",
        error=exc if status >= 500 else None,
        status=status,
        route=getattr(request.scope.get("route"), "path", "unmatched"),
        request_id=context.request_id if context is not None else "unavailable",
        error_code=code,
    )


@app.exception_handler(ApiError)
async def handle_api_error(request: Request, exc: ApiError) -> JSONResponse:
    _log_request_error(request, exc, exc.status_code)
    payload = ErrorResponse(
        error=ErrorBody(code=exc.code, message=exc.message, details=exc.details)
    )
    return JSONResponse(
        status_code=exc.status_code, content=payload.model_dump(mode="json")
    )


@app.exception_handler(VersionedApiError)
async def handle_versioned_api_error(
    request: Request, exc: VersionedApiError
) -> JSONResponse:
    _log_request_error(request, exc, exc.status_code)
    context = request_context_from_scope(request.scope)
    request_id = context.request_id if context is not None else "unavailable"
    payload = versioned_error(
        code=exc.code,
        message=exc.message,
        request_id=request_id,
        details=exc.details,
    )
    return JSONResponse(
        status_code=exc.status_code,
        content=payload.model_dump(mode="json"),
        headers=exc.headers,
    )


@app.exception_handler(TenantContextError)
async def handle_tenant_context_error(
    request: Request, exc: TenantContextError
) -> JSONResponse:
    _log_request_error(request, exc, exc.status_code)
    context = request_context_from_scope(request.scope)
    request_id = context.request_id if context is not None else "unavailable"
    payload = versioned_error(
        code=exc.code,
        message=exc.message,
        request_id=request_id,
    )
    return JSONResponse(
        status_code=exc.status_code,
        content=payload.model_dump(mode="json"),
    )


@app.exception_handler(PolicyConfigurationError)
async def handle_policy_configuration_error(
    request: Request, exc: PolicyConfigurationError
) -> JSONResponse:
    """Stored authorization state referencing an unknown key.

    The engine fails closed on unrecognized override/role/plan keys; that is
    an operator problem (a missed data migration), not the caller's. Answer
    with a retryable 503 that names nothing about the stored state instead of
    leaking a 500 — and log loudly, because every decision for the affected
    member fails until the data is repaired.
    """
    _log_request_error(request, exc, 503)
    context = request_context_from_scope(request.scope)
    request_id = context.request_id if context is not None else "unavailable"
    payload = versioned_error(
        code="authorization_unavailable",
        message="Authorization is temporarily unavailable.",
        request_id=request_id,
    )
    return JSONResponse(status_code=503, content=payload.model_dump(mode="json"))


@app.exception_handler(RequestValidationError)
async def handle_validation_error(
    request: Request, exc: RequestValidationError
) -> JSONResponse:
    _log_request_error(request, exc, 422)
    context = request_context_from_scope(request.scope)
    if context is not None and getattr(request.scope.get("route"), "name", None) == "query_cad_bundle":
        return _cad_query_validation_error(context.request_id, exc)
    if getattr(request.scope.get("route"), "name", None) == "edit_part_placement":
        from app.schemas.placement_quantity import MAX_QUANTITY, QUANTITY_LINE
        errors = exc.errors()
        quantity_error = any(tuple(error["loc"]) == ("body", "quantity") for error in errors)
        payload = versioned_error(
            code="INVALID_QUANTITY" if quantity_error else "INVALID_PLACEMENT_EDIT",
            message=QUANTITY_LINE if quantity_error else "Request validation failed.",
            request_id=context.request_id if context else "unavailable",
            details={"field": "quantity", "min": 1, "max": MAX_QUANTITY} if quantity_error else {
                "fields": [{"field": ".".join(map(str, error["loc"])), "code": error["type"], "message": error["msg"]} for error in errors]
            },
        )
        return JSONResponse(status_code=422, content=payload.model_dump(mode="json"))
    if (
        context is not None
        and getattr(request.scope.get("route"), "name", None) == "edit_issue_comment"
        and any(tuple(error["loc"]) == ("body", "expected_version") for error in exc.errors())
    ):
        payload = versioned_error(
            code="validation_error", message="Comment edits require a timezone-aware expected_version.",
            request_id=context.request_id, details={"field": "expected_version"},
        )
        return JSONResponse(status_code=422, content=payload.model_dump(mode="json"))
    if (
        context is not None
        and getattr(request.scope.get("route"), "name", None) == "patch_issue"
        and isinstance(exc.body, dict) and "thread_type" in exc.body
    ):
        for field, message in (
            ("thread_type", "Choose Question, Finding, Blocker or Note."),
            ("expected_version", "Kind edits require a timezone-aware expected_version."),
        ):
            if any(tuple(error["loc"]) == ("body", field) for error in exc.errors()):
                payload = versioned_error(
                    code="validation_error", message=message,
                    request_id=context.request_id, details={"field": field},
                )
                return JSONResponse(status_code=422, content=payload.model_dump(mode="json"))
    if context is not None and any(tuple(error["loc"]) == ("body", "severity") for error in exc.errors()):
        payload = versioned_error(
            code="validation_error", message="Choose Critical, Major or Minor.",
            request_id=context.request_id, details={"field": "severity"},
        )
        return JSONResponse(status_code=422, content=payload.model_dump(mode="json"))
    if context is not None and any(
        tuple(error["loc"]) == ("body", "expected_version") and error["type"] == "severity_expected_version"
        for error in exc.errors()
    ):
        payload = versioned_error(
            code="validation_error", message="Severity edits require expected_version.",
            request_id=context.request_id, details={"field": "expected_version"},
        )
        return JSONResponse(status_code=422, content=payload.model_dump(mode="json"))
    if context is not None:
        payload = versioned_error(
            code="invalid_request",
            message="Request validation failed.",
            request_id=context.request_id,
        )
        return JSONResponse(status_code=422, content=payload.model_dump(mode="json"))
    payload = ErrorResponse(
        error=ErrorBody(
            code=ErrorCode.INVALID_REQUEST,
            message="Request validation failed.",
            details={"errors": exc.errors()},
        )
    )
    return JSONResponse(status_code=422, content=payload.model_dump(mode="json"))


def _cad_query_validation_error(request_id: str, exc: RequestValidationError) -> JSONResponse:
    """422 invalid_request naming each refused field of the lab's request envelope (bundleId,
    generation, operation, contractVersion); the rest of the body is the lab's to check. Messages
    are pydantic's or ours; the refused input is never echoed."""
    errors = exc.errors()
    details: dict[str, object] = {"fields": [
        {"field": ".".join(map(str, error["loc"])), "code": error["type"], "message": error["msg"]}
        for error in errors
    ]}
    if any(error["type"] == GENERATION_MISMATCH for error in errors):
        details["reason"] = GENERATION_MISMATCH
    payload = versioned_error(code="invalid_request", message="Request validation failed.",
                              request_id=request_id, details=details)
    return JSONResponse(status_code=422, content=payload.model_dump(mode="json"))


@app.exception_handler(Exception)
async def handle_generic_error(request: Request, exc: Exception) -> JSONResponse:
    _log_request_error(request, exc, 500)
    context = request_context_from_scope(request.scope)
    if context is not None:
        payload = versioned_error(
            code="internal_error",
            message="An internal error occurred.",
            request_id=context.request_id,
        )
        return JSONResponse(status_code=500, content=payload.model_dump(mode="json"))
    payload = ErrorResponse(
        error=ErrorBody(
            code=ErrorCode.PROCESSING_FAILED,
            message="An internal error occurred.",
        )
    )
    return JSONResponse(status_code=500, content=payload.model_dump(mode="json"))


@app.get("/health")
async def healthcheck() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/version")
async def release_version() -> dict[str, str]:
    """Public build identity; no configuration, credentials or database access."""
    sha = os.environ.get("KYUMI_RELEASE_SHA", "")
    return {"git_sha": sha if re.fullmatch(r"[0-9a-f]{40}", sha) else "unknown"}
