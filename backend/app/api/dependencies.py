from functools import lru_cache
from dataclasses import replace
from typing import Annotated
from uuid import UUID

from fastapi import Depends, Header, Request
from starlette.concurrency import run_in_threadpool

from app.api.contracts import (
    API_KEY_SCOPE_EXTENSION,
    API_SESSION_HEADER,
    ORGANIZATION_ID_HEADER,
    VersionedApiError,
)

from app.auth import (
    InteractiveAuthenticationResolver,
    InteractiveUserPrincipal,
    RequestCredentialContext,
    ResolvedInteractiveAuthentication,
    TenantContextMode,
    api_key_not_accepted,
)
from app.auth.api_keys import is_kyumi_token
from app.core.cad_bundle_database import get_cad_bundle_database
from app.core.model_structure_database import get_model_structure_database
from app.core.config import Settings, get_settings
from app.core.event_database import get_event_database
from app.core.processing_database import get_processing_database
from app.core.report_database import get_report_database
from app.core.runtime_database import get_runtime_database
from app.core.identity_client import get_identity_client
from app.services.ai_qa import AiQaService
from app.services.api_key_access import ApiKeyAccessService
from app.services.ai_synthesis import AiSynthesisService
from app.services.model_structure_extraction import ModelStructureExtractionService
from app.services.model_structure_runtime import (
    ModelStructureProjectionService,
    ModelStructureScheduler,
    DurableModelStructureScheduler,
)
from app.services.cad_bundle.execution import CadBundleExecutionService
from app.services.domain_event_dispatcher import DomainEventDispatcher
from app.services.durable_cad_bundle_worker import DurableCadBundleWorker
from app.services.durable_processing_worker import DurableProcessingWorker
from app.services.durable_model_structure_worker import DurableModelStructureWorker
from app.services.durable_report_worker import DurableReportWorker
from app.services.file_uploads import SupabaseFileUploadStorage
from app.services.pdf_metadata import PdfMetadataService
from app.services.processing import ProcessingService
from app.services.supabase_storage import SupabaseStorageService


_interactive_authentication_resolver = InteractiveAuthenticationResolver()


@lru_cache(maxsize=1)
def get_processing_service() -> ProcessingService:
    return ProcessingService(get_settings())


@lru_cache(maxsize=1)
def get_supabase_storage_service() -> SupabaseStorageService:
    return new_supabase_storage_service()


@lru_cache(maxsize=1)
def get_file_upload_storage() -> SupabaseFileUploadStorage:
    """Upload grants and verified object operations, on the direct Storage host when it
    applies (`Settings.supabase_storage_url`). One instance, so one pooled HTTP client."""
    settings = get_settings()
    return SupabaseFileUploadStorage(
        supabase_url=settings.supabase_storage_url,
        gateway_api_key=settings.supabase_service_role_key,
    )


async def close_file_upload_storage() -> None:
    """Lifespan shutdown: close the upload storage's pooled client, if it was ever created."""
    if get_file_upload_storage.cache_info().currsize:
        await get_file_upload_storage().aclose()


@lru_cache(maxsize=1)
def get_model_structure_extraction_service() -> ModelStructureExtractionService:
    return ModelStructureExtractionService(
        settings=get_settings(),
        storage_service=get_supabase_storage_service(),
    )


@lru_cache(maxsize=1)
def get_durable_model_structure_worker() -> DurableModelStructureWorker:
    return DurableModelStructureWorker(
        get_model_structure_database(),
        get_settings(),
        get_model_structure_extraction_service(),
    )


@lru_cache(maxsize=1)
def get_model_structure_scheduler() -> ModelStructureScheduler:
    worker = get_durable_model_structure_worker()
    return DurableModelStructureScheduler(get_runtime_database(), worker.notify)


@lru_cache(maxsize=1)
def get_durable_cad_bundle_worker() -> DurableCadBundleWorker:
    return DurableCadBundleWorker(
        get_cad_bundle_database(),
        get_settings(),
        CadBundleExecutionService(get_settings(), get_supabase_storage_service(),
                                  upload_storage_factory=new_supabase_storage_service),
    )


def new_supabase_storage_service() -> SupabaseStorageService:
    """A dedicated HTTP connection pool for the CAD upload thread."""
    settings = get_settings()
    return SupabaseStorageService(settings.supabase_url, settings.supabase_service_role_key)


@lru_cache(maxsize=1)
def get_cad_bundle_scheduler() -> object:
    # Local import keeps backend policy integration out of this module's import graph.
    from app.services.cad_bundle_runtime import CadBundleScheduler

    return CadBundleScheduler(get_settings(), get_durable_cad_bundle_worker().notify)


@lru_cache(maxsize=1)
def get_cad_bundle_read_service() -> object:
    from app.services.cad_bundle_runtime import CadBundleReadService

    return CadBundleReadService(
        get_runtime_database(),
        get_settings(),
        get_supabase_storage_service(),
        get_cad_bundle_scheduler(),  # type: ignore[arg-type]
        links=get_cad_query_link_cache(),
    )


@lru_cache(maxsize=1)
def get_cad_query_link_cache() -> object:
    """Signed bundle links, shared in this process by the bundle read (the display file and the
    thumbnail; long-poll-cad-bundle-read) and every geometry query (the retained pack). Keyed by
    object path, so the two never collide."""
    from app.services.cad_query_runtime import SignedLinkCache

    return SignedLinkCache()


@lru_cache(maxsize=1)
def get_cad_query_client() -> object:
    """The signed client for the geometry query service; its HTTP client opens on first use."""
    from app.services.cad_query_runtime import CadQueryClient

    settings = get_settings()
    return CadQueryClient(settings.cad_query_service_url, settings.cad_query_hmac_secret)


@lru_cache(maxsize=1)
def get_cad_query_rate_limiter() -> object:
    from app.services.cad_query_runtime import CadQueryRateLimiter

    return CadQueryRateLimiter()


@lru_cache(maxsize=1)
def get_cad_query_service() -> object:
    from app.services.cad_query_runtime import CadQueryService

    return CadQueryService(
        get_runtime_database(),
        get_settings(),
        get_supabase_storage_service(),
        links=get_cad_query_link_cache(),  # type: ignore[arg-type]
        client=get_cad_query_client(),  # type: ignore[arg-type]
        limiter=get_cad_query_rate_limiter(),  # type: ignore[arg-type]
    )


async def close_cad_query_client() -> None:
    """Lifespan shutdown: close the query client's connections, if it was ever created."""
    if get_cad_query_client.cache_info().currsize:
        await get_cad_query_client().aclose()  # type: ignore[attr-defined]


@lru_cache(maxsize=1)
def get_model_structure_projection_service() -> ModelStructureProjectionService:
    return ModelStructureProjectionService(
        get_runtime_database(),
        get_settings(),
        get_supabase_storage_service(),
    )


@lru_cache(maxsize=1)
def get_activity_service() -> object:
    # Local import keeps the dependency module out of the authorization
    # integration module's import graph.
    from app.services.activity_catalog import RepositoryActivityService

    return RepositoryActivityService(get_runtime_database())


@lru_cache(maxsize=1)
def get_domain_event_service() -> object:
    # Keep backend policy integration out of this dependency module's import graph.
    from app.services.domain_events import DomainEventService

    settings = get_settings()
    return DomainEventService(
        get_runtime_database(),
        cursor_secret=settings.event_cursor_secret,
        retention_seconds=settings.event_retention_seconds,
        batch_size=settings.event_stream_batch_size,
        poll_seconds=settings.event_stream_poll_seconds,
        heartbeat_seconds=settings.event_stream_heartbeat_seconds,
    )


@lru_cache(maxsize=1)
def get_domain_event_dispatcher() -> DomainEventDispatcher:
    settings = get_settings()
    return DomainEventDispatcher(
        get_event_database(),
        batch_size=settings.event_dispatcher_batch_size,
        lease_seconds=settings.event_dispatcher_lease_seconds,
        max_attempts=settings.event_dispatcher_max_attempts,
    )


@lru_cache(maxsize=1)
def get_durable_processing_service() -> object:
    # Keep backend policy integration out of this dependency module's import graph.
    from app.services.processing_runtime import DurableProcessingService

    return DurableProcessingService(
        get_runtime_database(),
        get_settings(),
        get_supabase_storage_service(),
        get_model_structure_scheduler(),
        cad_bundle_scheduler=get_cad_bundle_scheduler(),  # type: ignore[arg-type]
        notify_worker=get_durable_processing_worker().notify,
    )


@lru_cache(maxsize=1)
def get_durable_processing_worker() -> DurableProcessingWorker:
    return DurableProcessingWorker(
        get_processing_database(),
        get_settings(),
        get_processing_service(),
        get_supabase_storage_service(),
    )


@lru_cache(maxsize=1)
def get_ai_synthesis_service() -> AiSynthesisService:
    return AiSynthesisService(get_settings())


@lru_cache(maxsize=1)
def get_ai_qa_service() -> AiQaService:
    return AiQaService(get_settings())


@lru_cache(maxsize=1)
def get_durable_report_worker() -> DurableReportWorker:
    return DurableReportWorker(
        get_report_database(),
        get_settings(),
        get_ai_synthesis_service(),
    )


@lru_cache(maxsize=1)
def get_durable_report_service() -> object:
    # Local import keeps the dependency module out of the authorization
    # integration module's import graph.
    from app.services.report_catalog import RepositoryReportService

    return RepositoryReportService(
        get_runtime_database(),
        get_durable_report_worker(),
        get_ai_synthesis_service(),
    )


def get_report_service() -> object:
    return get_durable_report_service()


@lru_cache(maxsize=1)
def get_pdf_metadata_service() -> PdfMetadataService:
    return PdfMetadataService(
        settings=get_settings(),
        database=get_runtime_database(),
        storage_service=get_supabase_storage_service(),
    )


def resolve_request_authentication(
    authorization: str | None = Header(default=None),
) -> ResolvedInteractiveAuthentication:
    return _interactive_authentication_resolver.resolve(
        authorization,
        identity=get_identity_client(),
    )


@lru_cache(maxsize=1)
def get_api_key_access_service() -> ApiKeyAccessService:
    return ApiKeyAccessService(get_runtime_database(), app_url=get_settings().app_url)


def _organization_selector(value: str) -> UUID:
    try:
        return UUID(value)
    except (TypeError, ValueError) as error:
        raise VersionedApiError(
            400,
            "ORG_CONTEXT_INVALID",
            "The organization context is invalid.",
        ) from error


def _require_path_organization(request: Request, organization_id: UUID) -> None:
    path_organization_id = request.path_params.get("organization_id")
    if path_organization_id is not None:
        if _organization_selector(str(path_organization_id)) != organization_id:
            raise VersionedApiError(
                409,
                "ORG_CONTEXT_CONFLICT",
                "The organization context does not match this request.",
            )


def _api_key_route_scope(request: Request) -> str | None:
    extra = getattr(request.scope.get("route"), "openapi_extra", None) or {}
    return extra.get(API_KEY_SCOPE_EXTENSION)


async def require_supabase_user(
    request: Request,
    # Declared in the order OpenAPI has always listed them.
    organization_id_header: Annotated[
        str | None,
        Header(alias=ORGANIZATION_ID_HEADER),
    ] = None,
    authorization: str | None = Header(default=None),
) -> InteractiveUserPrincipal:
    """Return an authenticated principal with an untrusted tenant selector.

    An API key is taken only on a route that names the scope it needs
    (`api_key_scope`, kyumi-app#128); it then acts as its issuer in the key's
    organization, so the organization header is optional and must agree."""

    scheme, _, token = (authorization or "").partition(" ")
    if scheme.lower() == "bearer" and is_kyumi_token(token):
        scope = _api_key_route_scope(request)
        if scope is None:
            raise api_key_not_accepted()
        principal = await get_api_key_access_service().authenticate(
            token,
            request.headers.get(API_SESSION_HEADER),
            scope=scope,
        )
        assert principal.requested_org_id is not None
        if (
            organization_id_header is not None
            and _organization_selector(organization_id_header) != principal.requested_org_id
        ):
            raise VersionedApiError(
                409,
                "ORG_CONTEXT_CONFLICT",
                "The organization context does not match this request.",
            )
        _require_path_organization(request, principal.requested_org_id)
        return principal

    authentication = await run_in_threadpool(resolve_request_authentication, authorization)
    if organization_id_header is None:
        raise VersionedApiError(
            400,
            "ORG_CONTEXT_REQUIRED",
            "Choose an organization before continuing.",
        )
    organization_id = _organization_selector(organization_id_header)
    _require_path_organization(request, organization_id)

    return replace(
        authentication.principal,
        requested_org_id=organization_id,
        tenant_context_mode=TenantContextMode.REQUIRED,
    )


def require_bootstrap_user(
    authentication: Annotated[
        ResolvedInteractiveAuthentication,
        Depends(resolve_request_authentication),
    ],
) -> InteractiveUserPrincipal:
    """Authenticate a relationship-bootstrap request without trusting an org header."""

    return replace(
        authentication.principal,
        requested_org_id=None,
        tenant_context_mode=TenantContextMode.BOOTSTRAP,
    )


def optional_supabase_user(
    authorization: str | None = Header(default=None),
) -> InteractiveUserPrincipal | None:
    if authorization is None:
        return None
    principal = _interactive_authentication_resolver.resolve(
        authorization,
        identity=get_identity_client(),
    ).principal
    return replace(
        principal,
        requested_org_id=None,
        tenant_context_mode=TenantContextMode.BOOTSTRAP,
    )


def require_request_credentials(
    authentication: Annotated[
        ResolvedInteractiveAuthentication,
        Depends(resolve_request_authentication),
    ],
) -> RequestCredentialContext:
    return authentication.credentials


def get_app_settings() -> Settings:
    return get_settings()
