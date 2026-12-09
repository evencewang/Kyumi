from __future__ import annotations

from collections.abc import Sequence
from uuid import UUID

from sqlalchemy import delete, func, select, text, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.collaboration import Annotation, Thread
from app.models.fai import (
    ExternalContactRow,
    FaiCharacteristicRow,
    FaiMeasurementRow,
    FaiOperationReceipt,
    FaiReportRow,
)
from app.models.files import FileVersion, ProjectFile
from app.models.reviews import Milestone


class FaiRepository:
    """Tenant-scoped FAI aggregate persistence; policy remains in the service."""

    @staticmethod
    async def lock_project_number(session: AsyncSession, project_id: UUID) -> None:
        await session.execute(
            text(
                "select pg_advisory_xact_lock("
                "hashtextextended(cast(:project_id as text), 2101))"
            ),
            {"project_id": str(project_id)},
        )

    @staticmethod
    async def report(
        session: AsyncSession,
        organization_id: UUID,
        report_id: UUID,
        *,
        lock: bool = False,
    ) -> FaiReportRow | None:
        statement = select(FaiReportRow).where(
            FaiReportRow.org_id == organization_id,
            FaiReportRow.id == report_id,
        )
        if lock:
            statement = statement.with_for_update()
        return (await session.execute(statement)).scalar_one_or_none()

    @staticmethod
    async def list_reports(
        session: AsyncSession,
        organization_id: UUID,
        project_id: UUID,
        milestone_id: UUID | None,
        *,
        offset: int,
        limit: int,
    ) -> list[FaiReportRow]:
        statement = select(FaiReportRow).where(
            FaiReportRow.org_id == organization_id,
            FaiReportRow.project_id == project_id,
        )
        if milestone_id is not None:
            statement = statement.where(FaiReportRow.milestone_id == milestone_id)
        return list(
            (
                await session.execute(
                    statement.order_by(
                        FaiReportRow.report_number.desc(), FaiReportRow.id.desc()
                    )
                    .limit(limit)
                    .offset(offset)
                )
            ).scalars()
        )

    @staticmethod
    async def detail(
        session: AsyncSession,
        organization_id: UUID,
        report_id: UUID,
    ) -> tuple[
        FaiReportRow | None,
        list[tuple[FaiCharacteristicRow, FaiMeasurementRow | None]],
    ]:
        report = await FaiRepository.report(session, organization_id, report_id)
        if report is None:
            return None, []
        rows = (
            await session.execute(
                select(FaiCharacteristicRow, FaiMeasurementRow)
                .outerjoin(
                    FaiMeasurementRow,
                    FaiMeasurementRow.characteristic_id == FaiCharacteristicRow.id,
                )
                .where(
                    FaiCharacteristicRow.org_id == organization_id,
                    FaiCharacteristicRow.report_id == report_id,
                )
                .order_by(FaiCharacteristicRow.sequence, FaiCharacteristicRow.id)
            )
        ).all()
        return report, list(rows)

    @staticmethod
    async def receipt(
        session: AsyncSession,
        organization_id: UUID,
        actor_user_id: UUID,
        method: str,
        route: str,
        idempotency_key: UUID,
    ) -> FaiOperationReceipt | None:
        return (
            await session.execute(
                select(FaiOperationReceipt).where(
                    FaiOperationReceipt.org_id == organization_id,
                    FaiOperationReceipt.actor_user_id == actor_user_id,
                    FaiOperationReceipt.method == method,
                    FaiOperationReceipt.canonical_route == route,
                    FaiOperationReceipt.idempotency_key == idempotency_key,
                )
            )
        ).scalar_one_or_none()

    @staticmethod
    def add_receipt(
        session: AsyncSession,
        *,
        organization_id: UUID,
        actor_user_id: UUID,
        idempotency_key: UUID,
        method: str,
        route: str,
        project_id: UUID,
        report_id: UUID,
        request_fingerprint: str,
        response_payload: dict[str, object],
    ) -> None:
        session.add(
            FaiOperationReceipt(
                org_id=organization_id,
                actor_user_id=actor_user_id,
                idempotency_key=idempotency_key,
                method=method,
                canonical_route=route,
                project_id=project_id,
                report_id=report_id,
                request_fingerprint=request_fingerprint,
                response_payload=response_payload,
            )
        )

    @staticmethod
    async def next_report_number(
        session: AsyncSession, organization_id: UUID, project_id: UUID
    ) -> int:
        value = (
            await session.execute(
                select(func.coalesce(func.max(FaiReportRow.report_number), 0) + 1).where(
                    FaiReportRow.org_id == organization_id,
                    FaiReportRow.project_id == project_id,
                )
            )
        ).scalar_one()
        return int(value)

    @staticmethod
    def add_report(session: AsyncSession, report: FaiReportRow) -> None:
        session.add(report)

    @staticmethod
    async def set_report_status(
        session: AsyncSession,
        organization_id: UUID,
        report_id: UUID,
        *,
        status: str,
        decision: str | None = None,
        decided_by: UUID | None = None,
        decide: bool = False,
    ) -> FaiReportRow | None:
        values: dict[str, object | None] = {"status": status}
        if decide:
            values.update(
                decision=decision,
                decided_by=decided_by,
                decided_at=func.clock_timestamp(),
            )
        return (
            await session.execute(
                update(FaiReportRow)
                .where(
                    FaiReportRow.org_id == organization_id,
                    FaiReportRow.id == report_id,
                )
                .values(**values)
                .returning(FaiReportRow)
                .execution_options(populate_existing=True)
            )
        ).scalar_one_or_none()

    @staticmethod
    async def create_characteristic(
        session: AsyncSession,
        characteristic: FaiCharacteristicRow,
    ) -> FaiCharacteristicRow:
        session.add(characteristic)
        await session.flush()
        return characteristic

    @staticmethod
    async def update_characteristic(
        session: AsyncSession,
        organization_id: UUID,
        report_id: UUID,
        characteristic_id: UUID,
        values: dict[str, object],
    ) -> FaiCharacteristicRow | None:
        return (
            await session.execute(
                update(FaiCharacteristicRow)
                .where(
                    FaiCharacteristicRow.org_id == organization_id,
                    FaiCharacteristicRow.id == characteristic_id,
                    FaiCharacteristicRow.report_id == report_id,
                )
                .values(**values)
                .returning(FaiCharacteristicRow)
            )
        ).scalar_one_or_none()

    @staticmethod
    async def delete_characteristic(
        session: AsyncSession,
        organization_id: UUID,
        report_id: UUID,
        characteristic_id: UUID,
    ) -> bool:
        deleted = (
            await session.execute(
                delete(FaiCharacteristicRow)
                .where(
                    FaiCharacteristicRow.org_id == organization_id,
                    FaiCharacteristicRow.id == characteristic_id,
                    FaiCharacteristicRow.report_id == report_id,
                )
                .returning(FaiCharacteristicRow.id)
            )
        ).scalar_one_or_none()
        return deleted is not None

    @staticmethod
    async def characteristic_exists(
        session: AsyncSession,
        organization_id: UUID,
        report_id: UUID,
        characteristic_id: UUID,
    ) -> bool:
        return (
            await session.execute(
                select(FaiCharacteristicRow.id).where(
                    FaiCharacteristicRow.org_id == organization_id,
                    FaiCharacteristicRow.id == characteristic_id,
                    FaiCharacteristicRow.report_id == report_id,
                )
            )
        ).scalar_one_or_none() is not None

    @staticmethod
    async def put_measurement(
        session: AsyncSession,
        *,
        organization_id: UUID,
        characteristic_id: UUID,
        measured_value: float | None,
        is_pass: bool | None,
        deviation_note: str | None,
        measured_by: UUID,
    ) -> FaiMeasurementRow:
        statement = (
            pg_insert(FaiMeasurementRow)
            .values(
                org_id=organization_id,
                characteristic_id=characteristic_id,
                measured_value=measured_value,
                is_pass=is_pass,
                deviation_note=deviation_note,
                measured_by=measured_by,
                measured_at=func.clock_timestamp(),
            )
            .on_conflict_do_update(
                index_elements=[FaiMeasurementRow.characteristic_id],
                set_={
                    "measured_value": measured_value,
                    "is_pass": is_pass,
                    "deviation_note": deviation_note,
                    "measured_by": measured_by,
                    "measured_at": func.clock_timestamp(),
                },
            )
            .returning(FaiMeasurementRow)
        )
        return (await session.execute(statement)).scalar_one()

    @staticmethod
    async def aggregate_version(
        session: AsyncSession, organization_id: UUID, report_id: UUID
    ) -> int:
        value = (
            await session.execute(
                select(FaiReportRow.aggregate_version).where(
                    FaiReportRow.org_id == organization_id,
                    FaiReportRow.id == report_id,
                )
            )
        ).scalar_one()
        return int(value)

    @staticmethod
    async def create_scope_valid(
        session: AsyncSession,
        organization_id: UUID,
        project_id: UUID,
        milestone_id: UUID,
        file_version_id: UUID,
        external_contact_id: UUID | None,
    ) -> bool:
        milestone_ok = (
            await session.execute(
                select(Milestone.id).where(
                    Milestone.org_id == organization_id,
                    Milestone.id == milestone_id,
                    Milestone.project_id == project_id,
                )
            )
        ).scalar_one_or_none() is not None
        file_ok = (
            await session.execute(
                select(FileVersion.id)
                .join(ProjectFile, ProjectFile.id == FileVersion.file_id)
                .where(
                    FileVersion.org_id == organization_id,
                    FileVersion.id == file_version_id,
                    ProjectFile.org_id == organization_id,
                    ProjectFile.project_id == project_id,
                    ProjectFile.deleted_at.is_(None),
                )
            )
        ).scalar_one_or_none() is not None
        contact_ok = external_contact_id is None or (
            await session.execute(
                select(ExternalContactRow.id).where(
                    ExternalContactRow.org_id == organization_id,
                    ExternalContactRow.id == external_contact_id,
                )
            )
        ).scalar_one_or_none() is not None
        return milestone_ok and file_ok and contact_ok

    @staticmethod
    async def annotation_in_project(
        session: AsyncSession,
        organization_id: UUID,
        project_id: UUID,
        annotation_id: UUID,
    ) -> bool:
        return (
            await session.execute(
                select(Annotation.id)
                .join(Thread, Thread.id == Annotation.thread_id)
                .where(
                    Annotation.org_id == organization_id,
                    Annotation.id == annotation_id,
                    Thread.org_id == organization_id,
                    Thread.project_id == project_id,
                )
            )
        ).scalar_one_or_none() is not None

    @staticmethod
    async def complete_milestone(
        session: AsyncSession, organization_id: UUID, milestone_id: UUID
    ) -> None:
        await session.execute(
            update(Milestone)
            .where(
                Milestone.org_id == organization_id,
                Milestone.id == milestone_id,
            )
            .values(status="completed")
        )
