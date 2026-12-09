from __future__ import annotations

import asyncio
import hashlib
import json
from typing import Any
from uuid import UUID

from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import InteractiveUserPrincipal, RequestCredentialContext
from app.authorization.transaction import TransactionPolicyAuthorizer
from app.authorization.registry import DEFAULT_POLICY_REGISTRY
from app.core.constants import ErrorCode
from app.core.errors import ApiError
from app.core.observability import OperationalLogger
from app.core.product_analytics import ReportCreated, defer_product_event
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.models.reports import ReportRunRow
from app.repositories.organization_project import OrganizationProjectRepository
from app.repositories.reports import ReportRepository
from app.schemas.api import ReportRunResponse
from app.services.ai_synthesis import AiSynthesisService
from app.services.durable_report_worker import DurableReportWorker


logger = OperationalLogger(__name__)


class RepositoryReportService:
    """Backend-policy owner for interactive report requests and projections."""

    def __init__(
        self,
        database: RuntimeDatabase,
        worker: DurableReportWorker,
        ai_service: AiSynthesisService | None,
        *,
        repository: ReportRepository | None = None,
        organization_projects: OrganizationProjectRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
    ) -> None:
        self._database = database
        self._worker = worker
        self._ai_service = ai_service
        self._repository = repository or ReportRepository()
        self._organization_projects = (
            organization_projects or OrganizationProjectRepository()
        )
        self._authorizer = authorizer or TransactionPolicyAuthorizer()

    @staticmethod
    def _active_org(principal: InteractiveUserPrincipal) -> UUID:
        if principal.requested_org_id is None:
            raise ApiError(
                403,
                ErrorCode.PERMISSION_DENIED,
                "You do not have access to this report.",
            )
        return principal.requested_org_id

    async def _project_access(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        project_id: UUID,
        *,
        lock: bool = False,
    ):
        if (getattr(session, "info", None) or {}).get("kyumi.project_guest"):
            raise ApiError(403, ErrorCode.PERMISSION_DENIED, "Project reports are unavailable for shared-node access.")
        policy = await self._organization_projects.load_project_policy(
            session,
            principal,
            project_id,
            "project.read",
            lock=lock,
        )
        decision = await self._authorizer.evaluate_in_transaction(
            session, policy.request
        )
        # Reports aggregate project-wide data; node invitations cannot read
        # an already generated report or create a new one.
        return policy, decision.allowed and (not lock or policy.membership is not None)

    async def create_project_timeline_report(
        self,
        *,
        project_id: UUID,
        include_ai: bool,
        user: InteractiveUserPrincipal,
        credentials: RequestCredentialContext,
        operation_id: UUID,
        idempotency_key: UUID,
    ) -> ReportRunResponse:
        del credentials
        if include_ai and (self._ai_service is None or not self._ai_service.is_configured):
            raise ApiError(
                501,
                ErrorCode.NOT_IMPLEMENTED,
                "AI synthesis is not configured on this server.",
            )

        fingerprint = _request_fingerprint(project_id, include_ai)
        try:
            async with principal_transaction(self._database, user) as session:
                policy, allowed = await self._project_access(
                    session, user, project_id, lock=True
                )
                if policy.project is None:
                    raise ApiError(
                        404,
                        ErrorCode.PRECONDITION_FAILED,
                        "Project not found.",
                    )
                if not allowed:
                    raise ApiError(
                        403,
                        ErrorCode.PERMISSION_DENIED,
                        "You do not have access to this report.",
                    )

                await activate_app_request_executor(session)
                await self._repository.lock_idempotency(
                    session, user.user_id, idempotency_key
                )
                existing = await self._repository.idempotent_request(
                    session, user.user_id, idempotency_key
                )
                if existing is not None:
                    if existing.request_fingerprint != fingerprint:
                        raise ApiError(
                            409,
                            ErrorCode.IDEMPOTENCY_CONFLICT,
                            "That report request identity was already used for different input.",
                        )
                    report_run_id = existing.id
                else:
                    captured_at, input_set = (
                        await self._repository.capture_project_timeline_inputs(
                            session, policy.project.org_id, project_id
                        )
                    )
                    manifest = {
                        "manifest_version": "report.project_timeline.inputs.v1",
                        "authorization": {
                            "organization_id": str(policy.project.org_id),
                            "project_id": str(project_id),
                            "requested_by_user_id": str(user.user_id),
                            "action_key": "project.read",
                            "policy_registry_version": DEFAULT_POLICY_REGISTRY.version,
                        },
                        "input_set": input_set,
                    }
                    manifest_hash = hashlib.sha256(
                        json.dumps(
                            manifest,
                            sort_keys=True,
                            separators=(",", ":"),
                            default=str,
                        ).encode()
                    ).hexdigest()
                    report = await self._repository.add(
                        session,
                        ReportRunRow(
                            org_id=policy.project.org_id,
                            report_type="project_timeline",
                            project_id=project_id,
                            requested_by_user_id=user.user_id,
                            status="queued",
                            operation_id=operation_id,
                            idempotency_key=idempotency_key,
                            request_fingerprint=fingerprint,
                            include_ai=include_ai,
                            input_snapshot_at=captured_at,
                            input_manifest=manifest,
                            input_manifest_hash=manifest_hash,
                        ),
                    )
                    report_run_id = report.id
                    defer_product_event(
                        session,
                        ReportCreated(
                            org_id=policy.project.org_id,
                            actor_user_id=user.user_id,
                            project_id=project_id,
                            report_type="timeline",
                        ),
                    )
        except ApiError:
            raise
        except RuntimeDatabaseError as error:
            raise ApiError(
                503,
                ErrorCode.PERSISTENCE_FAILED,
                "The report service is temporarily unavailable.",
            ) from error
        except DBAPIError as error:
            raise ApiError(
                500,
                ErrorCode.PERSISTENCE_FAILED,
                "Failed to create report job.",
            ) from error

        logger.info(
            "Report request accepted.",
            event="domain.report_accepted",
            organization_id=str(user.requested_org_id),
            project_id=str(project_id),
            run_id=str(report_run_id),
            operation_id=str(existing.operation_id if existing is not None else operation_id),
            outcome="replayed" if existing is not None else "accepted",
        )
        self._worker.notify()
        return await self._observe_terminal(report_run_id=report_run_id, user=user)

    async def get_report_run(
        self,
        *,
        report_run_id: UUID,
        user: InteractiveUserPrincipal,
        credentials: RequestCredentialContext,
    ) -> ReportRunResponse:
        del credentials
        organization_id = self._active_org(user)
        try:
            async with principal_transaction(self._database, user) as session:
                row = await self._repository.report(
                    session, organization_id, report_run_id
                )
                if row is None:
                    raise self._not_found(report_run_id)
                _, allowed = await self._project_access(
                    session, user, row.project_id
                )
                if not allowed:
                    raise ApiError(
                        403,
                        ErrorCode.PERMISSION_DENIED,
                        "You do not have access to this report.",
                    )
        except ApiError:
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise ApiError(
                503,
                ErrorCode.PERSISTENCE_FAILED,
                "The report could not be loaded right now.",
            ) from error
        return _report_run_response(row)

    async def get_latest_project_timeline_report(
        self,
        *,
        project_id: UUID,
        succeeded_only: bool,
        user: InteractiveUserPrincipal,
        credentials: RequestCredentialContext,
    ) -> ReportRunResponse | None:
        del credentials
        organization_id = self._active_org(user)
        try:
            async with principal_transaction(self._database, user) as session:
                _, allowed = await self._project_access(session, user, project_id)
                if not allowed:
                    return None
                row = await self._repository.latest_project_timeline(
                    session,
                    organization_id,
                    project_id,
                    succeeded_only=succeeded_only,
                )
        except ApiError:
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise ApiError(
                503,
                ErrorCode.PERSISTENCE_FAILED,
                "The report history could not be loaded right now.",
            ) from error
        return _report_run_response(row) if row is not None else None

    async def _observe_terminal(
        self,
        *,
        report_run_id: UUID,
        user: InteractiveUserPrincipal,
    ) -> ReportRunResponse:
        redacted_credentials = RequestCredentialContext("durable-observation")
        while True:
            run = await self.get_report_run(
                report_run_id=report_run_id,
                user=user,
                credentials=redacted_credentials,
            )
            if str(run.status) in {"succeeded", "failed"}:
                return run
            await asyncio.sleep(0.15)

    @staticmethod
    def _not_found(report_run_id: UUID) -> ApiError:
        return ApiError(
            404,
            ErrorCode.REPORT_NOT_FOUND,
            f"No report run exists for id '{report_run_id}'.",
        )


def _report_run_response(row: ReportRunRow) -> ReportRunResponse:
    return ReportRunResponse(
        report_run_id=str(row.id),
        report_type=row.report_type,
        project_id=str(row.project_id),
        review_session_id=_optional_string(row.review_session_id),
        revision_set_id=_optional_string(row.revision_set_id),
        file_id=_optional_string(row.file_id),
        file_version_id=_optional_string(row.file_version_id),
        requested_by_user_id=_optional_string(row.requested_by_user_id),
        status=row.status,
        snapshot_at=row.snapshot_at,
        payload_version=row.payload_version,
        payload_hash=row.payload_hash,
        payload_json=row.payload_json,
        prompt_version=row.prompt_version,
        model_name=row.model_name,
        result_json=row.result_json,
        result_markdown=row.result_markdown,
        error_code=row.error_code,
        error_message=row.error_message,
        retry_count=row.retry_count,
        created_at=row.created_at,
        started_at=row.started_at,
        completed_at=row.completed_at,
    )


def _request_fingerprint(project_id: UUID, include_ai: bool) -> str:
    encoded = json.dumps(
        {"project_id": str(project_id), "include_ai": include_ai},
        sort_keys=True,
        separators=(",", ":"),
    ).encode()
    return hashlib.sha256(encoded).hexdigest()


def _optional_string(value: Any) -> str | None:
    return str(value) if value is not None else None
