from __future__ import annotations

import hashlib
import json
from collections.abc import Awaitable, Callable
from typing import Any, TypeVar
from uuid import UUID

from pydantic import BaseModel, TypeAdapter, ValidationError
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer
from app.core.product_analytics import ReportCreated, defer_product_event
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.models.fai import FaiCharacteristicRow, FaiReportRow
from app.repositories.fai import FaiRepository
from app.repositories.organization_project import OrganizationProjectRepository
from app.schemas.fai import (
    CreateFaiReportRequest,
    CreateFaiReportResult,
    FaiCharacteristic,
    FaiCharacteristicMutationResult,
    FaiCharacteristicWithMeasurement,
    FaiMeasurement,
    FaiMeasurementMutationResult,
    FaiReport,
    FaiReportDetail,
    FaiReportPage,
    FaiReportVersion,
    PutFaiCharacteristicRequest,
    PutFaiMeasurementRequest,
)


_Model = TypeVar("_Model", bound=BaseModel)
_Result = TypeVar("_Result")
_ProjectOperation = Callable[[AsyncSession, UUID], Awaitable[_Result]]
_ReportOperation = Callable[[AsyncSession, UUID, FaiReportRow], Awaitable[_Result]]


def _fingerprint(value: Any) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":"), default=str).encode()
    ).hexdigest()


def _row_payload(row: object, model: type[BaseModel]) -> dict[str, object]:
    return {field: getattr(row, field) for field in model.model_fields}


def _decode(value: Any, model: type[_Model]) -> _Model:
    try:
        return model.model_validate(value)
    except ValidationError as error:
        raise VersionedApiError(
            500,
            "fai_projection_invalid",
            "The FAI response could not be reconciled.",
        ) from error


def _report_projection(row: FaiReportRow) -> FaiReport:
    return _decode(_row_payload(row, FaiReport), FaiReport)


def _check_version(report: FaiReportRow, expected_version: int) -> None:
    if report.aggregate_version != expected_version:
        raise VersionedApiError(
            409,
            "fai_version_conflict",
            "The FAI report changed. Refresh and try again.",
            {"current_version": report.aggregate_version},
        )


def _check_draft(report: FaiReportRow) -> None:
    if report.status != "draft":
        raise VersionedApiError(
            409,
            "fai_transition_conflict",
            "Only a draft FAI report can be edited.",
        )


class RepositoryFaiService:
    """Backend-policy owner for the FAI aggregate and its version clock."""

    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        repository: FaiRepository | None = None,
        organization_projects: OrganizationProjectRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
    ) -> None:
        self._database = database
        self._repository = repository or FaiRepository()
        self._organization_projects = (
            organization_projects or OrganizationProjectRepository()
        )
        self._authorizer = authorizer or TransactionPolicyAuthorizer()

    @staticmethod
    def _active_org(principal: InteractiveUserPrincipal) -> UUID:
        if principal.requested_org_id is None:
            raise VersionedApiError(
                403,
                "org_context_not_available",
                "Select an organization before accessing FAI reports.",
            )
        return principal.requested_org_id

    async def _authorize(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        project_id: UUID,
        action_key: str,
        *,
        lock: bool = False,
    ):
        if (getattr(session, "info", None) or {}).get("kyumi.project_guest"):
            raise VersionedApiError(403, "fai_scope_forbidden", "FAI reports are unavailable for shared-node access.")
        policy = await self._organization_projects.load_project_policy(
            session, principal, project_id, action_key, lock=lock
        )
        decision = await self._authorizer.evaluate_in_transaction(
            session, policy.request
        )
        if not decision.allowed or (lock and policy.membership is None):
            raise self._not_found()
        return policy

    async def list_reports(
        self,
        principal: InteractiveUserPrincipal,
        project_id: UUID,
        milestone_id: UUID | None,
        cursor: str | None,
        limit: int,
    ) -> FaiReportPage:
        offset = self._offset(cursor)
        organization_id = self._active_org(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                await self._authorize(
                    session, principal, project_id, "reviews.read"
                )
                rows = await self._repository.list_reports(
                    session,
                    organization_id,
                    project_id,
                    milestone_id,
                    offset=offset,
                    limit=limit + 1,
                )
            items = TypeAdapter(list[FaiReport]).validate_python(
                [_row_payload(row, FaiReport) for row in rows[:limit]]
            )
        except VersionedApiError:
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise self._unavailable("FAI reports are temporarily unavailable.") from error
        except ValidationError as error:
            raise VersionedApiError(
                500,
                "fai_projection_invalid",
                "The FAI report list could not be reconciled.",
            ) from error
        return FaiReportPage(
            items=items,
            next_cursor=str(offset + limit) if len(rows) > limit else None,
        )

    async def get_report(
        self,
        principal: InteractiveUserPrincipal,
        report_id: UUID,
    ) -> FaiReportDetail:
        organization_id = self._active_org(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                report = await self._repository.report(
                    session, organization_id, report_id
                )
                if report is None:
                    raise self._not_found()
                await self._authorize(
                    session, principal, report.project_id, "reviews.read"
                )
                report, rows = await self._repository.detail(
                    session, organization_id, report_id
                )
        except VersionedApiError:
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise self._unavailable(
                "The FAI report is temporarily unavailable."
            ) from error
        if report is None:
            raise self._not_found()
        return FaiReportDetail(
            report=_report_projection(report),
            characteristics=[
                FaiCharacteristicWithMeasurement(
                    characteristic=_decode(
                        _row_payload(characteristic, FaiCharacteristic),
                        FaiCharacteristic,
                    ),
                    measurement=(
                        _decode(
                            _row_payload(measurement, FaiMeasurement),
                            FaiMeasurement,
                        )
                        if measurement is not None
                        else None
                    ),
                )
                for characteristic, measurement in rows
            ],
        )

    async def create_report(
        self,
        principal: InteractiveUserPrincipal,
        project_id: UUID,
        idempotency_key: UUID,
        command: CreateFaiReportRequest,
    ) -> CreateFaiReportResult:
        paired = (command.supersede_id is None) == (
            command.supersede_expected_version is None
        )
        if not paired:
            raise VersionedApiError(
                422,
                "invalid_fai_input",
                "Superseding a report requires its expected version.",
            )
        route = "/projects/{project_id}/fai-reports"
        fingerprint = _fingerprint(
            {"project_id": project_id, "body": command.model_dump(mode="json")}
        )

        async def operation(
            session: AsyncSession, organization_id: UUID
        ) -> CreateFaiReportResult:
            replay = await self._replay(
                session,
                organization_id=organization_id,
                principal=principal,
                method="POST",
                route=route,
                idempotency_key=idempotency_key,
                fingerprint=fingerprint,
                model=CreateFaiReportResult,
            )
            if replay is not None:
                return replay
            await self._repository.lock_project_number(session, project_id)
            if not await self._repository.create_scope_valid(
                session,
                organization_id,
                project_id,
                command.milestone_id,
                command.file_version_id,
                command.external_contact_id,
            ):
                raise self._scope_mismatch(
                    "The selected FAI resources do not belong to this project."
                )

            superseded: FaiReportVersion | None = None
            if command.supersede_id is not None:
                previous = await self._repository.report(
                    session,
                    organization_id,
                    command.supersede_id,
                    lock=True,
                )
                if previous is None or previous.project_id != project_id:
                    raise self._scope_mismatch(
                        "The superseded report does not belong to this project."
                    )
                _check_version(previous, command.supersede_expected_version or 0)

            report = FaiReportRow(
                org_id=organization_id,
                project_id=project_id,
                milestone_id=command.milestone_id,
                file_version_id=command.file_version_id,
                external_contact_id=command.external_contact_id,
                tool_version=command.tool_version.strip(),
                report_number=await self._repository.next_report_number(
                    session, organization_id, project_id
                ),
                created_by=principal.user_id,
            )
            self._repository.add_report(session, report)
            defer_product_event(
                session,
                ReportCreated(
                    org_id=organization_id,
                    actor_user_id=principal.user_id,
                    project_id=project_id,
                    report_type="fai",
                ),
            )
            await session.flush()

            if command.supersede_id is not None:
                previous = await self._repository.set_report_status(
                    session,
                    organization_id,
                    command.supersede_id,
                    status="superseded",
                )
                assert previous is not None
                superseded = FaiReportVersion(
                    report_id=previous.id,
                    aggregate_version=previous.aggregate_version,
                )

            result = CreateFaiReportResult(
                report=_report_projection(report),
                superseded_report=superseded,
            )
            self._store_receipt(
                session,
                organization_id=organization_id,
                principal=principal,
                method="POST",
                route=route,
                idempotency_key=idempotency_key,
                project_id=project_id,
                report_id=report.id,
                fingerprint=fingerprint,
                response=result,
            )
            return result

        return await self._project_command(
            principal,
            project_id,
            "threads.write",
            idempotency_key,
            operation,
        )

    async def put_characteristic(
        self,
        principal: InteractiveUserPrincipal,
        report_id: UUID,
        characteristic_id: UUID | None,
        expected_version: int,
        idempotency_key: UUID,
        command: PutFaiCharacteristicRequest,
    ) -> FaiCharacteristicMutationResult:
        method = "PUT" if characteristic_id else "POST"
        route = "/fai-reports/{report_id}/characteristics"
        fingerprint = _fingerprint(
            {
                "report_id": report_id,
                "characteristic_id": characteristic_id,
                "expected_version": expected_version,
                "body": command.model_dump(mode="json"),
            }
        )

        async def operation(
            session: AsyncSession,
            organization_id: UUID,
            report: FaiReportRow,
        ) -> FaiCharacteristicMutationResult:
            replay = await self._replay(
                session,
                organization_id=organization_id,
                principal=principal,
                method=method,
                route=route,
                idempotency_key=idempotency_key,
                fingerprint=fingerprint,
                model=FaiCharacteristicMutationResult,
            )
            if replay is not None:
                return replay
            _check_version(report, expected_version)
            _check_draft(report)
            if command.annotation_id is not None and not await self._repository.annotation_in_project(
                session,
                organization_id,
                report.project_id,
                command.annotation_id,
            ):
                raise self._scope_mismatch(
                    "The selected annotation does not belong to this project."
                )
            values = command.model_dump(mode="python")
            if characteristic_id is None:
                characteristic = await self._repository.create_characteristic(
                    session,
                    FaiCharacteristicRow(
                        org_id=organization_id,
                        report_id=report.id,
                        **values,
                    ),
                )
            else:
                characteristic = await self._repository.update_characteristic(
                    session,
                    organization_id,
                    report.id,
                    characteristic_id,
                    values,
                )
                if characteristic is None:
                    raise self._scope_mismatch(
                        "The characteristic does not belong to this report."
                    )
            version = await self._repository.aggregate_version(
                session, organization_id, report.id
            )
            result = FaiCharacteristicMutationResult(
                characteristic=_decode(
                    _row_payload(characteristic, FaiCharacteristic),
                    FaiCharacteristic,
                ),
                report_id=report.id,
                aggregate_version=version,
            )
            self._store_receipt(
                session,
                organization_id=organization_id,
                principal=principal,
                method=method,
                route=route,
                idempotency_key=idempotency_key,
                project_id=report.project_id,
                report_id=report.id,
                fingerprint=fingerprint,
                response=result,
            )
            return result

        return await self._report_command(
            principal,
            report_id,
            "threads.write",
            idempotency_key,
            operation,
        )

    async def delete_characteristic(
        self,
        principal: InteractiveUserPrincipal,
        report_id: UUID,
        characteristic_id: UUID,
        expected_version: int,
        idempotency_key: UUID,
    ) -> FaiReportVersion:
        route = "/fai-reports/{report_id}/characteristics/{characteristic_id}"
        fingerprint = _fingerprint(
            {
                "report_id": report_id,
                "characteristic_id": characteristic_id,
                "expected_version": expected_version,
            }
        )

        async def operation(
            session: AsyncSession,
            organization_id: UUID,
            report: FaiReportRow,
        ) -> FaiReportVersion:
            replay = await self._replay(
                session,
                organization_id=organization_id,
                principal=principal,
                method="DELETE",
                route=route,
                idempotency_key=idempotency_key,
                fingerprint=fingerprint,
                model=FaiReportVersion,
            )
            if replay is not None:
                return replay
            _check_version(report, expected_version)
            _check_draft(report)
            if not await self._repository.delete_characteristic(
                session,
                organization_id,
                report.id,
                characteristic_id,
            ):
                raise self._scope_mismatch(
                    "The characteristic does not belong to this report."
                )
            version = await self._repository.aggregate_version(
                session, organization_id, report.id
            )
            result = FaiReportVersion(
                report_id=report.id, aggregate_version=version
            )
            self._store_receipt(
                session,
                organization_id=organization_id,
                principal=principal,
                method="DELETE",
                route=route,
                idempotency_key=idempotency_key,
                project_id=report.project_id,
                report_id=report.id,
                fingerprint=fingerprint,
                response=result,
            )
            return result

        return await self._report_command(
            principal,
            report_id,
            "threads.write",
            idempotency_key,
            operation,
        )

    async def put_measurement(
        self,
        principal: InteractiveUserPrincipal,
        report_id: UUID,
        characteristic_id: UUID,
        expected_version: int,
        idempotency_key: UUID,
        command: PutFaiMeasurementRequest,
    ) -> FaiMeasurementMutationResult:
        route = "/fai-reports/{report_id}/characteristics/{characteristic_id}/measurement"
        fingerprint = _fingerprint(
            {
                "report_id": report_id,
                "characteristic_id": characteristic_id,
                "expected_version": expected_version,
                "body": command.model_dump(mode="json"),
            }
        )

        async def operation(
            session: AsyncSession,
            organization_id: UUID,
            report: FaiReportRow,
        ) -> FaiMeasurementMutationResult:
            replay = await self._replay(
                session,
                organization_id=organization_id,
                principal=principal,
                method="PUT",
                route=route,
                idempotency_key=idempotency_key,
                fingerprint=fingerprint,
                model=FaiMeasurementMutationResult,
            )
            if replay is not None:
                return replay
            _check_version(report, expected_version)
            _check_draft(report)
            if not await self._repository.characteristic_exists(
                session, organization_id, report.id, characteristic_id
            ):
                raise self._scope_mismatch(
                    "The characteristic does not belong to this report."
                )
            measurement = await self._repository.put_measurement(
                session,
                organization_id=organization_id,
                characteristic_id=characteristic_id,
                measured_value=command.measured_value,
                is_pass=command.is_pass,
                deviation_note=command.deviation_note,
                measured_by=principal.user_id,
            )
            version = await self._repository.aggregate_version(
                session, organization_id, report.id
            )
            result = FaiMeasurementMutationResult(
                measurement=_decode(
                    _row_payload(measurement, FaiMeasurement), FaiMeasurement
                ),
                report_id=report.id,
                aggregate_version=version,
            )
            self._store_receipt(
                session,
                organization_id=organization_id,
                principal=principal,
                method="PUT",
                route=route,
                idempotency_key=idempotency_key,
                project_id=report.project_id,
                report_id=report.id,
                fingerprint=fingerprint,
                response=result,
            )
            return result

        return await self._report_command(
            principal,
            report_id,
            "threads.write",
            idempotency_key,
            operation,
        )

    async def submit(
        self,
        principal: InteractiveUserPrincipal,
        report_id: UUID,
        expected_version: int,
        idempotency_key: UUID,
    ) -> FaiReport:
        return await self._transition(
            principal=principal,
            report_id=report_id,
            expected_version=expected_version,
            idempotency_key=idempotency_key,
            decision=None,
        )

    async def decide(
        self,
        principal: InteractiveUserPrincipal,
        report_id: UUID,
        expected_version: int,
        idempotency_key: UUID,
        decision: str,
    ) -> FaiReport:
        return await self._transition(
            principal=principal,
            report_id=report_id,
            expected_version=expected_version,
            idempotency_key=idempotency_key,
            decision=decision,
        )

    async def _transition(
        self,
        *,
        principal: InteractiveUserPrincipal,
        report_id: UUID,
        expected_version: int,
        idempotency_key: UUID,
        decision: str | None,
    ) -> FaiReport:
        is_decision = decision is not None
        route = (
            "/fai-reports/{report_id}/decision"
            if is_decision
            else "/fai-reports/{report_id}/submit"
        )
        action_key = "reviews.manage" if is_decision else "threads.write"
        fingerprint = _fingerprint(
            {
                "report_id": report_id,
                "expected_version": expected_version,
                "decision": decision,
            }
        )

        async def operation(
            session: AsyncSession,
            organization_id: UUID,
            report: FaiReportRow,
        ) -> FaiReport:
            replay = await self._replay(
                session,
                organization_id=organization_id,
                principal=principal,
                method="POST",
                route=route,
                idempotency_key=idempotency_key,
                fingerprint=fingerprint,
                model=FaiReport,
            )
            if replay is not None:
                return replay
            _check_version(report, expected_version)
            required_status = "submitted" if is_decision else "draft"
            if report.status != required_status:
                raise VersionedApiError(
                    409,
                    "fai_transition_conflict",
                    "The FAI report is not in the required state.",
                )
            if is_decision and decision != "fail":
                await self._authorize(
                    session,
                    principal,
                    report.project_id,
                    "threads.write",
                )
            if is_decision:
                updated = await self._repository.set_report_status(
                    session,
                    organization_id,
                    report.id,
                    status="rejected" if decision == "fail" else "approved",
                    decision=decision,
                    decided_by=principal.user_id,
                    decide=True,
                )
                if updated is not None and decision != "fail":
                    await self._repository.complete_milestone(
                        session, organization_id, updated.milestone_id
                    )
            else:
                updated = await self._repository.set_report_status(
                    session,
                    organization_id,
                    report.id,
                    status="submitted",
                )
            if updated is None:
                raise self._not_found()
            result = _report_projection(updated)
            self._store_receipt(
                session,
                organization_id=organization_id,
                principal=principal,
                method="POST",
                route=route,
                idempotency_key=idempotency_key,
                project_id=updated.project_id,
                report_id=updated.id,
                fingerprint=fingerprint,
                response=result,
            )
            return result

        return await self._report_command(
            principal,
            report_id,
            action_key,
            idempotency_key,
            operation,
        )

    async def _project_command(
        self,
        principal: InteractiveUserPrincipal,
        project_id: UUID,
        action_key: str,
        operation_id: UUID,
        operation: _ProjectOperation[_Result],
    ) -> _Result:
        organization_id = self._active_org(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                await self._authorize(
                    session, principal, project_id, action_key, lock=True
                )
                await activate_app_request_executor(session)
                await self._set_operation(session, operation_id)
                return await operation(session, organization_id)
        except VersionedApiError:
            raise
        except RuntimeDatabaseError as error:
            raise self._unavailable(
                "The FAI operation is temporarily unavailable."
            ) from error
        except DBAPIError as error:
            raise self._map_database_error(error) from error

    async def _report_command(
        self,
        principal: InteractiveUserPrincipal,
        report_id: UUID,
        action_key: str,
        operation_id: UUID,
        operation: _ReportOperation[_Result],
    ) -> _Result:
        organization_id = self._active_org(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                source = await self._repository.report(
                    session, organization_id, report_id
                )
                if source is None:
                    raise self._not_found()
                await self._authorize(
                    session, principal, source.project_id, action_key, lock=True
                )
                await activate_app_request_executor(session)
                await self._set_operation(session, operation_id)
                report = await self._repository.report(
                    session, organization_id, report_id, lock=True
                )
                if report is None or report.project_id != source.project_id:
                    raise self._not_found()
                return await operation(session, organization_id, report)
        except VersionedApiError:
            raise
        except RuntimeDatabaseError as error:
            raise self._unavailable(
                "The FAI operation is temporarily unavailable."
            ) from error
        except DBAPIError as error:
            raise self._map_database_error(error) from error

    async def _replay(
        self,
        session: AsyncSession,
        *,
        organization_id: UUID,
        principal: InteractiveUserPrincipal,
        method: str,
        route: str,
        idempotency_key: UUID,
        fingerprint: str,
        model: type[_Model],
    ) -> _Model | None:
        receipt = await self._repository.receipt(
            session,
            organization_id,
            principal.user_id,
            method,
            route,
            idempotency_key,
        )
        if receipt is None:
            return None
        if receipt.request_fingerprint != fingerprint:
            raise VersionedApiError(
                409,
                "idempotency_conflict",
                "That operation identity was already used for a different command.",
            )
        return _decode(receipt.response_payload, model)

    def _store_receipt(
        self,
        session: AsyncSession,
        *,
        organization_id: UUID,
        principal: InteractiveUserPrincipal,
        method: str,
        route: str,
        idempotency_key: UUID,
        project_id: UUID,
        report_id: UUID,
        fingerprint: str,
        response: BaseModel,
    ) -> None:
        self._repository.add_receipt(
            session,
            organization_id=organization_id,
            actor_user_id=principal.user_id,
            idempotency_key=idempotency_key,
            method=method,
            route=route,
            project_id=project_id,
            report_id=report_id,
            request_fingerprint=fingerprint,
            response_payload=response.model_dump(mode="json"),
        )

    @staticmethod
    async def _set_operation(session: AsyncSession, operation_id: UUID) -> None:
        await session.execute(
            text("select set_config('request.operation_id', :value, true)"),
            {"value": str(operation_id)},
        )

    @staticmethod
    def _offset(cursor: str | None) -> int:
        try:
            offset = int(cursor or "0")
            if offset < 0:
                raise ValueError
            return offset
        except ValueError as error:
            raise VersionedApiError(
                422, "invalid_fai_input", "Invalid cursor."
            ) from error

    @staticmethod
    def _not_found() -> VersionedApiError:
        return VersionedApiError(
            404,
            "fai_report_not_found_or_not_visible",
            "FAI report not found.",
        )

    @staticmethod
    def _scope_mismatch(message: str) -> VersionedApiError:
        return VersionedApiError(422, "fai_resource_scope_mismatch", message)

    @staticmethod
    def _unavailable(message: str) -> VersionedApiError:
        return VersionedApiError(
            503, "operation_temporarily_unavailable", message
        )

    @staticmethod
    def _map_database_error(error: DBAPIError) -> VersionedApiError:
        sqlstate = getattr(getattr(error, "orig", None), "sqlstate", None)
        if sqlstate == "42501":
            return VersionedApiError(
                403,
                "permission_denied",
                "You do not have permission to change this FAI report.",
            )
        if sqlstate in {"23503", "23505", "23514", "22P02"}:
            return VersionedApiError(
                422, "invalid_fai_input", "The FAI input is invalid."
            )
        if sqlstate in {"40001", "40P01", "55P03"}:
            return VersionedApiError(
                409,
                "fai_version_conflict",
                "The FAI report changed. Refresh and try again.",
            )
        return VersionedApiError(
            500,
            "fai_operation_failed",
            "The FAI operation could not be completed.",
        )
