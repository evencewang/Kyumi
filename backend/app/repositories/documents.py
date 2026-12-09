from __future__ import annotations

from uuid import UUID

from sqlalchemy import BigInteger, case, func, literal, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.documents import Document
from app.models.files import FileVersion
from app.models.tenancy import Profile, Project


class DocumentRepository:
    """Tenant-scoped controlled-document persistence and exact visibility."""

    @staticmethod
    async def advisory_lock(
        session: AsyncSession, actor_user_id: UUID, operation_id: UUID
    ) -> None:
        await session.execute(
            text(
                "select pg_advisory_xact_lock("
                "hashtextextended(:key, 0))"
            ),
            {"key": f"document-upload:{actor_user_id}:{operation_id}"},
        )

    @staticmethod
    def _projection_statement():
        uploader_fallback = case(
            (Document.uploaded_by.is_(None), "System"), else_="Unknown"
        )
        return (
            select(
                Document.id,
                Document.project_id,
                Document.file_version_id,
                Document.file_name,
                Document.category,
                Document.revision,
                Document.uploaded_by,
                Document.status,
                Document.created_at,
                func.coalesce(Profile.full_name, uploader_fallback).label(
                    "uploader_name"
                ),
                Project.name.label("project_name"),
                literal(1, type_=BigInteger).label("version"),
                Document.storage_path.is_not(None).label("download_available"),
            )
            .select_from(Document)
            .outerjoin(Profile, Profile.id == Document.uploaded_by)
            .outerjoin(Project, Project.id == Document.project_id)
            .outerjoin(FileVersion, FileVersion.id == Document.file_version_id)
        )

    @staticmethod
    async def by_operation(
        session: AsyncSession,
        organization_id: UUID,
        actor_user_id: UUID,
        operation_id: UUID,
        *,
        lock: bool = False,
    ) -> Document | None:
        statement = select(Document).where(
            Document.org_id == organization_id,
            Document.uploaded_by == actor_user_id,
            Document.upload_operation_id == operation_id,
        )
        if lock:
            statement = statement.with_for_update()
        return (await session.execute(statement)).scalar_one_or_none()

    async def projection_by_id(
        self,
        session: AsyncSession,
        organization_id: UUID,
        document_id: UUID,
    ):
        return (
            await session.execute(
                self._projection_statement().where(
                    Document.org_id == organization_id,
                    Document.id == document_id,
                )
            )
        ).mappings().one_or_none()

    async def page(
        self,
        session: AsyncSession,
        organization_id: UUID,
        project_ids: tuple[UUID, ...],
        *,
        offset: int,
        limit: int,
    ) -> list[object]:
        if not project_ids:
            return []
        statement = self._projection_statement().where(
            Document.org_id == organization_id,
            Document.project_id.in_(project_ids),
        )
        return list(
            (
                await session.execute(
                    statement.order_by(Document.created_at.desc(), Document.id.desc())
                    .limit(limit)
                    .offset(offset)
                )
            ).mappings()
        )

    @staticmethod
    async def source(
        session: AsyncSession,
        organization_id: UUID,
        document_id: UUID,
    ):
        return (
            await session.execute(
                select(
                    Document.id,
                    Document.project_id,
                    Document.file_name,
                    Document.storage_path,
                    FileVersion.file_id,
                )
                .outerjoin(FileVersion, FileVersion.id == Document.file_version_id)
                .where(
                    Document.org_id == organization_id,
                    Document.id == document_id,
                )
            )
        ).mappings().one_or_none()

    @staticmethod
    def add(session: AsyncSession, document: Document) -> None:
        session.add(document)
