from datetime import UTC, datetime, timedelta
from pathlib import PurePath
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.models.files import FileUploadReservation, FileVersion, ProjectFile
from app.models.quick_review import QuickReviewItem
from app.repositories.content_owner import load_content_owner
from app.repositories.files import FileRepository
from app.repositories.organization_project import OrganizationProjectRepository
from app.repositories.quick_review_history import assigned_review_projection, assigned_review_scope
from app.schemas.file_uploads import UploadReservationProjection
from app.schemas.quick_review import (
    QuickReviewCapabilities, QuickReviewCreate, QuickReviewFile,
    QuickReviewListCapabilities, QuickReviewPage, QuickReviewProjection,
)
from app.services.file_lifecycle import _fingerprint
from app.services.quick_review_state import touch_quick_review
from app.services.quick_review_cleanup import retire_quick_review


class QuickReviewService:
    def __init__(self, database: RuntimeDatabase) -> None:
        self._database = database
        self._projects = OrganizationProjectRepository()
        self._files = FileRepository(self._projects)
        self._authorizer = TransactionPolicyAuthorizer()

    async def _run(self, principal: InteractiveUserPrincipal, operation: Any) -> Any:
        if principal.requested_org_id is None:
            raise VersionedApiError(400, "ORGANIZATION_CONTEXT_REQUIRED", "An active organization is required.")
        try:
            async with principal_transaction(self._database, principal) as session:
                return await operation(session)
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise VersionedApiError(503, "QUICK_REVIEW_UNAVAILABLE", "Quick Review is temporarily unavailable.") from error

    async def _item(self, session: AsyncSession, principal: InteractiveUserPrincipal, item_id: UUID, *, lock: bool = False) -> QuickReviewItem:
        owner = await load_content_owner(
            session, principal, project_id=None, quick_review_item_id=item_id,
            action_key="quick_review.use", lock=lock, organization_projects=self._projects,
        )
        require_allowed(await self._authorizer.evaluate_in_transaction(session, owner.request))
        return owner.quick_review_item

    async def _projection(self, session: AsyncSession, item: QuickReviewItem) -> QuickReviewProjection:
        file = (await session.execute(select(ProjectFile).where(
            ProjectFile.org_id == item.org_id, ProjectFile.quick_review_item_id == item.id,
            ProjectFile.deleted_at.is_(None),
        ))).scalar_one_or_none()
        payload = None
        readiness = "uploading"
        progress = None
        if file is not None:
            versions = list((await session.execute(select(FileVersion).where(
                FileVersion.org_id == item.org_id, FileVersion.file_id == file.id,
            ).order_by(FileVersion.version_number))).scalars())
            payload = QuickReviewFile.model_validate({
                **self._files.file_payload(file),
                "versions": [self._files.version_payload(version) for version in versions],
            })
            job = (await session.execute(text("""
                select status from public.processing_jobs
                where org_id = :org_id and file_version_id = :version_id
                order by created_at desc, id desc limit 1
            """), {"org_id": item.org_id, "version_id": file.current_version_id})).mappings().first()
            if job is None:
                readiness = "pending"
            else:
                status = str(job["status"])
                readiness = "ready" if status == "ready" else "error" if status == "failed" else "processing"
        else:
            reservation = (await session.execute(select(FileUploadReservation).where(
                FileUploadReservation.org_id == item.org_id, FileUploadReservation.quick_review_item_id == item.id,
            ))).scalar_one_or_none()
            if reservation is None or reservation.state == "cancelled" or reservation.expires_at <= datetime.now(UTC):
                readiness = "error"
        return QuickReviewProjection(
            id=item.id, org_id=item.org_id, state=item.state, readiness=readiness, progress=progress,
            last_activity_at=item.last_activity_at, expires_at=item.expires_at,
            created_at=item.created_at, updated_at=item.updated_at, file=payload,
            capabilities=QuickReviewCapabilities(can_open=file is not None,
                can_comment=readiness == "ready", can_delete=True, can_assign=readiness == "ready"),
        )

    async def list_items(self, principal: InteractiveUserPrincipal, *, limit: int = 50, offset: int = 0, state: str = "unassigned") -> QuickReviewPage:
        async def operation(session: AsyncSession) -> QuickReviewPage:
            policy = await self._projects.load_organization_policy(
                session, principal, principal.requested_org_id, "quick_review.use",
            )
            decision = await self._authorizer.evaluate_in_transaction(session, policy.request)
            if state == "assigned":
                statement = assigned_review_scope(principal).where(QuickReviewItem.created_by == principal.user_id)
                count = (await session.execute(select(func.count()).select_from(statement.subquery()))).scalar_one()
                rows = (await session.execute(statement.order_by(QuickReviewItem.updated_at.desc(), QuickReviewItem.id)
                                              .offset(offset).limit(limit))).all()
                return QuickReviewPage(items=[assigned_review_projection(row) for row in rows],
                    total_count=count, limit=limit, offset=offset,
                    capabilities=QuickReviewListCapabilities(can_create=decision.allowed))
            if not decision.allowed:
                return QuickReviewPage(items=[], total_count=0, limit=limit, offset=offset,
                                       capabilities=QuickReviewListCapabilities(can_create=False))
            statement = select(QuickReviewItem).where(
                QuickReviewItem.org_id == principal.requested_org_id,
                QuickReviewItem.created_by == principal.user_id,
                QuickReviewItem.state == "unassigned", QuickReviewItem.expires_at > func.now(),
            )
            count = (await session.execute(select(func.count()).select_from(statement.subquery()))).scalar_one()
            items = list((await session.execute(statement.order_by(
                QuickReviewItem.last_activity_at.desc(), QuickReviewItem.id,
            ).offset(offset).limit(limit))).scalars())
            return QuickReviewPage(items=[await self._projection(session, item) for item in items],
                                   total_count=count, limit=limit, offset=offset,
                                   capabilities=QuickReviewListCapabilities(can_create=True))
        return await self._run(principal, operation)

    async def create(self, principal: InteractiveUserPrincipal, *, operation_id: UUID, command: QuickReviewCreate) -> tuple[QuickReviewProjection, UploadReservationProjection]:
        async def operation(session: AsyncSession):
            policy = await self._projects.load_organization_policy(
                session, principal, principal.requested_org_id, "quick_review.use", lock=True,
            )
            require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
            await activate_app_request_executor(session)
            await self._files.advisory_lock(session, f"quick-review-create:{principal.user_id}:{operation_id}")
            request_hash = _fingerprint("quick-review.create", {"org_id": str(principal.requested_org_id)}, command.model_dump(mode="json"))
            reservation = await self._files.operation(session, principal, operation_id)
            if reservation is not None:
                if reservation.owner_kind != "quick_review_file" or reservation.request_hash != request_hash:
                    raise VersionedApiError(409, "IDEMPOTENCY_CONFLICT", "This operation was used for a different upload.")
                item = await self._item(session, principal, reservation.quick_review_item_id, lock=True)
            else:
                now = datetime.now(UTC)
                item = QuickReviewItem(id=uuid4(), org_id=principal.requested_org_id, created_by=principal.user_id,
                    state="unassigned", last_activity_at=now, expires_at=now + timedelta(days=30), created_at=now, updated_at=now)
                session.add(item)
                await session.flush()
                file = command.files[0]
                reservation_id, file_id, version_id = uuid4(), uuid4(), uuid4()
                path = f"{item.org_id}/quick-reviews/{item.id}/{file_id}/{version_id}{PurePath(file.file_name).suffix.lower()}"
                reservation = FileUploadReservation(
                    id=reservation_id, org_id=item.org_id, actor_user_id=principal.user_id,
                    operation_id=operation_id, request_hash=request_hash, owner_kind="quick_review_file",
                    quick_review_item_id=item.id, file_id=file_id, file_version_id=version_id, version_number=1,
                    file_name=file.file_name, file_type=file.file_type.value, content_type=file.content_type,
                    size_bytes=file.size_bytes, checksum_sha256=file.checksum_sha256,
                    staging_bucket="drawings", staging_path=path, committed_bucket="drawings", committed_path=path,
                    expires_at=now + timedelta(hours=2), state="pending", reservation_version=1,
                    object_metadata={}, cad_metadata_form={}, created_at=now, updated_at=now,
                )
                session.add(reservation)
                await session.flush()
            return await self._projection(session, item), UploadReservationProjection.model_validate(self._files.reservation_projection(reservation))
        return await self._run(principal, operation)

    async def get(self, principal: InteractiveUserPrincipal, item_id: UUID, *, opened: bool = False) -> QuickReviewProjection:
        async def operation(session: AsyncSession):
            state = (await session.execute(select(QuickReviewItem.state).where(
                QuickReviewItem.org_id == principal.requested_org_id, QuickReviewItem.id == item_id,
            ))).scalar_one_or_none()
            if state == "assigned":
                row = (await session.execute(assigned_review_scope(principal).where(QuickReviewItem.id == item_id))).first()
                if row is None:
                    raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.")
                return assigned_review_projection(row)
            item = await self._item(session, principal, item_id)
            if opened:
                await activate_app_request_executor(session)
                await touch_quick_review(session, principal, item_id)
            return await self._projection(session, item)
        return await self._run(principal, operation)

    async def delete(self, principal: InteractiveUserPrincipal, item_id: UUID) -> None:
        async def operation(session: AsyncSession) -> None:
            await self._item(session, principal, item_id)
            await activate_app_request_executor(session)
            item = await self._item(session, principal, item_id, lock=True)
            await retire_quick_review(session, item)
        await self._run(principal, operation)
