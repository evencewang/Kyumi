from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import PurePath
from uuid import UUID, uuid4

from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal, RequestCredentialContext
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.models.collaboration import (
    Thread,
    ThreadAttachment,
    ThreadAttachmentDeletion,
    ThreadMessage,
)
from app.repositories.collaboration import CollaborationRepository
from app.services.thread_edit_provenance import stamp_thread_edit
from app.schemas.thread_attachments import ThreadAttachmentState
from app.services.thread_attachments import (
    AttachmentDeletion,
    AttachmentDeletionWork,
    AttachmentDownloadTarget,
    AttachmentOperationStatus,
    AttachmentProjection,
    AttachmentReservation,
    AttachmentStorageError,
    SignedStorageCapability,
    ThreadAttachmentStorageCapabilities,
    _map_storage_failure,
)


_ALLOWED_TYPES: dict[str, frozenset[str]] = {
    "pdf": frozenset({"application/pdf"}),
    "png": frozenset({"image/png"}),
    "jpg": frozenset({"image/jpeg"}),
    "jpeg": frozenset({"image/jpeg"}),
    "webp": frozenset({"image/webp"}),
    "txt": frozenset({"text/plain"}),
    "csv": frozenset({"text/csv"}),
    "doc": frozenset({"application/msword"}),
    "docx": frozenset(
        {"application/vnd.openxmlformats-officedocument.wordprocessingml.document"}
    ),
    "xls": frozenset({"application/vnd.ms-excel"}),
    "xlsx": frozenset(
        {"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}
    ),
    "ppt": frozenset({"application/vnd.ms-powerpoint"}),
    "pptx": frozenset(
        {"application/vnd.openxmlformats-officedocument.presentationml.presentation"}
    ),
    "zip": frozenset({"application/zip"}),
    "step": frozenset({"model/step", "application/octet-stream"}),
    "stp": frozenset({"model/step", "application/octet-stream"}),
    "iges": frozenset({"model/iges", "application/octet-stream"}),
    "igs": frozenset({"model/iges", "application/octet-stream"}),
    "dwg": frozenset({"image/vnd.dwg", "application/octet-stream"}),
    "dxf": frozenset({"image/vnd.dxf", "application/octet-stream"}),
}


def _map_database_failure(error: DBAPIError) -> VersionedApiError:
    message = str(getattr(error, "orig", None) or "").lower()
    sqlstate = getattr(getattr(error, "orig", None), "sqlstate", None)
    if sqlstate in {"55P03", "57014", "40001", "40P01"}:
        return VersionedApiError(
            409,
            "attachment_conflict",
            "The attachment is changing. Please try again.",
        )
    if sqlstate == "23505":
        return VersionedApiError(
            409,
            "attachment_conflict",
            "The attachment reservation conflicts with a recent request.",
        )
    if sqlstate in {"23503", "P0002"} or "not found" in message:
        return VersionedApiError(404, "resource_not_found", "Attachment not found.")
    if sqlstate == "42501" or "permission" in message:
        return VersionedApiError(
            403,
            "attachment_action_forbidden",
            "You do not have permission to change this attachment.",
        )
    return VersionedApiError(
        500,
        "internal_error",
        "The attachment operation could not be completed.",
    )


class RepositoryThreadAttachmentService:
    """Exact-thread attachment lifecycle with backend policy and Storage ports."""

    @staticmethod
    def _deny_archived(thread: Thread) -> None:
        """Archived threads are frozen: a new attachment reservation, grant,
        finalize, or cancellation is refused until an authorized restore.
        Reads and authorized downloads stay available."""
        if thread.archived_at is not None:
            raise VersionedApiError(
                409,
                "thread_archived",
                "This issue is archived and cannot be changed until it is restored.",
            )

    def __init__(
        self,
        database: RuntimeDatabase,
        storage: ThreadAttachmentStorageCapabilities,
        *,
        collaboration: CollaborationRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
    ) -> None:
        self._database = database
        self._storage = storage
        self._collaboration = collaboration or CollaborationRepository()
        self._authorizer = authorizer or TransactionPolicyAuthorizer()

    async def _run(self, principal: InteractiveUserPrincipal, operation: object) -> object:
        try:
            async with principal_transaction(self._database, principal) as session:
                return await operation(session)  # type: ignore[operator]
        except VersionedApiError:
            raise
        except RuntimeDatabaseError as error:
            raise VersionedApiError(
                503,
                "attachment_runtime_unavailable",
                "Attachment operations are temporarily unavailable.",
            ) from error
        except DBAPIError as error:
            raise _map_database_failure(error) from error

    async def _authorize_thread(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        thread_id: UUID,
        action_key: str,
        *,
        lock: bool = False,
    ) -> Thread:
        policy = await self._collaboration.load_thread_policy(
            session, principal, thread_id, action_key, lock=lock
        )
        require_allowed(
            await self._authorizer.evaluate_in_transaction(session, policy.request)
        )
        if policy.thread is None:
            raise VersionedApiError(404, "resource_not_found", "Attachment not found.")
        if policy.thread.quick_review_item_id is not None:
            raise VersionedApiError(422, "validation_error", "Private comments cannot have attachments.")
        return policy.thread

    @staticmethod
    def _validate_reservation(
        file_name: str,
        content_type: str,
        size_bytes: int,
        checksum_sha256: str | None,
    ) -> tuple[str, str]:
        if checksum_sha256 is not None:
            raise VersionedApiError(
                501,
                "attachment_checksum_not_supported",
                "Attachment checksum verification is not available yet.",
            )
        if (
            file_name != file_name.strip()
            or not file_name
            or len(file_name) > 255
            or PurePath(file_name).name != file_name
            or any(ord(character) < 32 for character in file_name)
            or "/" in file_name
            or "\\" in file_name
        ):
            raise VersionedApiError(400, "invalid_attachment_name", "Invalid file name.")
        mime_type = content_type.strip().lower()
        extension = file_name.rsplit(".", 1)[-1].lower() if "." in file_name else ""
        if mime_type != content_type or mime_type not in _ALLOWED_TYPES.get(
            extension, frozenset()
        ):
            raise VersionedApiError(
                415,
                "attachment_type_unsupported",
                "This file type is not supported.",
            )
        if size_bytes < 1 or size_bytes > 50 * 1024 * 1024:
            raise VersionedApiError(
                413,
                "attachment_too_large",
                "The attachment must be between 1 byte and 50 MiB.",
            )
        return file_name, mime_type

    async def reserve(
        self,
        principal: InteractiveUserPrincipal,
        *,
        thread_id: UUID,
        operation_id: UUID,
        file_name: str,
        content_type: str,
        size_bytes: int,
        checksum_sha256: str | None = None,
        message_id: UUID | None = None,
    ) -> AttachmentReservation:
        file_name, content_type = self._validate_reservation(
            file_name, content_type, size_bytes, checksum_sha256
        )

        async def operation(session: AsyncSession) -> AttachmentReservation:
            await self._authorize_thread(
                session,
                principal,
                thread_id,
                "threads.write",
            )
            await activate_app_request_executor(session)
            thread = await self._authorize_thread(
                session,
                principal,
                thread_id,
                "threads.write",
                lock=True,
            )
            # Archived threads are frozen: a new attachment reservation is a
            # new user mutation and is refused until an authorized restore.
            self._deny_archived(thread)
            if message_id is not None:
                # Parent-bound message ownership: validate the exact tenant,
                # thread, and message before any storage operation.
                message = (
                    await session.execute(
                        select(ThreadMessage).where(
                            ThreadMessage.org_id == thread.org_id,
                            ThreadMessage.thread_id == thread.id,
                            ThreadMessage.id == message_id,
                        )
                    )
                ).scalar_one_or_none()
                if message is None:
                    raise VersionedApiError(
                        404, "resource_not_found", "Attachment parent not found."
                    )
            await self._collaboration.advisory_lock(
                session, f"thread-attachment-project:{thread.project_id}"
            )
            await session.execute(
                text("select set_config('request.operation_id', :value, true)"),
                {"value": str(operation_id)},
            )
            existing = (
                await session.execute(
                    select(ThreadAttachment).where(
                        ThreadAttachment.org_id == thread.org_id,
                        ThreadAttachment.uploaded_by == principal.user_id,
                        ThreadAttachment.client_operation_id == operation_id,
                    )
                )
            ).scalar_one_or_none()
            if existing is not None:
                if (
                    existing.thread_id != thread_id
                    or existing.file_name != file_name
                    or existing.mime_type != content_type
                    or existing.size_bytes != size_bytes
                    or existing.message_id != message_id
                ):
                    raise VersionedApiError(
                        409,
                        "idempotency_conflict",
                        "The operation ID was already used for different attachment data.",
                    )
                if existing.status == "ready" or (
                    existing.expires_at is not None
                    and existing.expires_at > datetime.now(UTC)
                ):
                    return self._reservation(existing)
                await session.delete(existing)
                await session.flush()

            expired = list(
                (
                    await session.execute(
                        select(ThreadAttachment)
                        .join(Thread, Thread.id == ThreadAttachment.thread_id)
                        .where(
                            ThreadAttachment.org_id == thread.org_id,
                            Thread.project_id == thread.project_id,
                            ThreadAttachment.status == "pending",
                            ThreadAttachment.expires_at <= func.now(),
                        )
                        .with_for_update(of=ThreadAttachment)
                    )
                ).scalars()
            )
            for item in expired:
                await session.delete(item)
            if expired:
                await session.flush()
            await self._enforce_quotas(
                session,
                thread,
                principal.user_id,
                size_bytes,
            )
            attachment_id = uuid4()
            attachment = ThreadAttachment(
                id=attachment_id,
                thread_id=thread.id,
                message_id=message_id,
                storage_path=(
                    f"{thread.org_id}/{thread.project_id}/{thread.id}/{attachment_id}"
                ),
                file_name=file_name,
                mime_type=content_type,
                size_bytes=size_bytes,
                uploaded_by=principal.user_id,
                status="pending",
                client_operation_id=operation_id,
                expires_at=datetime.now(UTC).replace(microsecond=0)
                + timedelta(minutes=30),
                ready_at=None,
                org_id=thread.org_id,
            )
            session.add(attachment)
            await session.flush()
            await session.refresh(attachment)
            return self._reservation(attachment)

        return await self._run(principal, operation)  # type: ignore[return-value]

    async def upload_grant(
        self,
        principal: InteractiveUserPrincipal,
        credentials: RequestCredentialContext,
        *,
        attachment_id: UUID,
        reservation_version: str,
        thread_id: UUID,
        operation_id: UUID,
        file_name: str,
        content_type: str,
        size_bytes: int,
        checksum_sha256: str | None = None,
        message_id: UUID | None = None,
    ) -> SignedStorageCapability:
        expected_version = reservation_version.strip().strip('"')
        if expected_version != str(attachment_id):
            raise VersionedApiError(
                412,
                "attachment_version_mismatch",
                "The attachment reservation changed. Reserve it again.",
            )
        reservation = await self.reserve(
            principal,
            thread_id=thread_id,
            operation_id=operation_id,
            file_name=file_name,
            content_type=content_type,
            size_bytes=size_bytes,
            checksum_sha256=checksum_sha256,
            message_id=message_id,
        )
        if reservation.attachment_id != attachment_id:
            raise VersionedApiError(
                409,
                "attachment_reservation_replaced",
                "The attachment reservation expired. Reserve it again.",
            )
        if reservation.state is not ThreadAttachmentState.PENDING:
            raise VersionedApiError(
                409,
                "attachment_state_conflict",
                "Only a pending attachment can receive an upload grant.",
            )
        if reservation.expires_at is None or reservation.expires_at <= datetime.now(UTC):
            raise VersionedApiError(410, "upload_url_expired", "The attachment reservation expired.")
        try:
            return await self._storage.create_signed_upload(
                credentials,
                storage_path=reservation.storage_path,
                usable_until=reservation.expires_at,
            )
        except AttachmentStorageError as error:
            raise _map_storage_failure(error) from error

    async def finalize(
        self,
        principal: InteractiveUserPrincipal,
        *,
        attachment_id: UUID,
    ) -> AttachmentProjection:
        async def prepare(session: AsyncSession) -> ThreadAttachment:
            attachment = await self._load_attachment(session, principal, attachment_id)
            await self._authorize_thread(
                session,
                principal,
                attachment.thread_id,
                "threads.write",
            )
            if attachment.status == "ready":
                return attachment
            if attachment.expires_at is None or attachment.expires_at <= datetime.now(UTC):
                raise VersionedApiError(410, "upload_url_expired", "The attachment reservation expired.")
            return attachment

        prepared = await self._run(principal, prepare)
        assert isinstance(prepared, ThreadAttachment)
        if prepared.status != "ready":
            try:
                metadata = await self._storage.inspect_object(
                    storage_path=prepared.storage_path
                )
            except AttachmentStorageError as error:
                raise _map_storage_failure(error) from error
            try:
                size_matches = int(metadata.get("size")) == prepared.size_bytes
            except (TypeError, ValueError):
                size_matches = False
            if not size_matches or metadata.get("content_type") != prepared.mime_type:
                raise VersionedApiError(
                    409,
                    "object_metadata_mismatch",
                    "The uploaded object does not match its reservation.",
                )

        async def commit(session: AsyncSession) -> AttachmentProjection:
            current = await self._load_attachment(session, principal, attachment_id)
            await self._authorize_thread(
                session,
                principal,
                current.thread_id,
                "threads.write",
            )
            await activate_app_request_executor(session)
            thread = await self._authorize_thread(
                session,
                principal,
                current.thread_id,
                "threads.write",
                lock=True,
            )
            self._deny_archived(thread)
            current = (
                await session.execute(
                    select(ThreadAttachment)
                    .where(
                        ThreadAttachment.org_id == thread.org_id,
                        ThreadAttachment.id == attachment_id,
                    )
                    .with_for_update()
                    # Refresh ORM state on the locking reload: this session
                    # already loaded the attachment before the row lock was
                    # acquired, and a concurrent finalizer may have made it
                    # ready in between — without this, the loser of the lock
                    # race would re-see pending and stamp a second time.
                    .execution_options(populate_existing=True)
                )
            ).scalar_one_or_none()
            if current is None:
                raise VersionedApiError(404, "resource_not_found", "Attachment not found.")
            if current.status == "pending":
                if current.expires_at is None or current.expires_at <= datetime.now(UTC):
                    raise VersionedApiError(410, "upload_url_expired", "The attachment reservation expired.")
                if (
                    current.storage_path != prepared.storage_path
                    or current.size_bytes != prepared.size_bytes
                    or current.mime_type != prepared.mime_type
                ):
                    raise VersionedApiError(
                        409,
                        "attachment_conflict",
                        "The attachment reservation changed. Reserve it again.",
                    )
                current.status = "ready"
                current.expires_at = None
                current.ready_at = datetime.now(UTC)
                # Only the real pending -> ready transition stamps; an
                # idempotent finalize of an already-ready attachment skips
                # this block entirely. Reservation and non-ready cancellation
                # never reach it.
                await stamp_thread_edit(session, thread, editor_user_id=principal.user_id)
                await session.flush()
                await session.refresh(current)
            return self._projection(current)

        return await self._run(principal, commit)  # type: ignore[return-value]

    async def cancel(
        self,
        principal: InteractiveUserPrincipal,
        *,
        attachment_id: UUID,
    ) -> AttachmentDeletion:
        async def operation(session: AsyncSession) -> AttachmentDeletion:
            attachment = await self._load_attachment(session, principal, attachment_id)
            await self._authorize_thread(
                session,
                principal,
                attachment.thread_id,
                "threads.write",
            )
            if attachment.uploaded_by != principal.user_id:
                raise VersionedApiError(
                    403,
                    "attachment_action_forbidden",
                    "You do not have permission to change this attachment.",
                )
            if attachment.status == "ready":
                raise VersionedApiError(
                    409,
                    "attachment_state_conflict",
                    "A ready attachment cannot be cancelled.",
                )
            await activate_app_request_executor(session)
            thread = await self._authorize_thread(
                session,
                principal,
                attachment.thread_id,
                "threads.write",
                lock=True,
            )
            self._deny_archived(thread)
            attachment = (
                await session.execute(
                    select(ThreadAttachment)
                    .where(
                        ThreadAttachment.org_id == thread.org_id,
                        ThreadAttachment.id == attachment_id,
                    )
                    .with_for_update()
                )
            ).scalar_one_or_none()
            if attachment is None:
                raise VersionedApiError(404, "resource_not_found", "Attachment not found.")
            if attachment.status == "ready":
                raise VersionedApiError(
                    409,
                    "attachment_state_conflict",
                    "A ready attachment cannot be cancelled.",
                )
            await session.execute(
                text("select set_config('request.operation_id', :value, true)"),
                {"value": str(attachment.client_operation_id)},
            )
            await session.delete(attachment)
            await session.flush()
            deletion = (
                await session.execute(
                    select(ThreadAttachmentDeletion).where(
                        ThreadAttachmentDeletion.org_id == thread.org_id,
                        ThreadAttachmentDeletion.attachment_id == attachment_id,
                    )
                )
            ).scalar_one_or_none()
            if deletion is None:
                raise VersionedApiError(
                    409,
                    "attachment_conflict",
                    "The cancelled attachment could not be reconciled.",
                )
            return AttachmentDeletion(deletion.id, attachment_id, deletion.storage_path)

        return await self._run(principal, operation)  # type: ignore[return-value]

    async def download(
        self,
        principal: InteractiveUserPrincipal,
        credentials: RequestCredentialContext,
        *,
        attachment_id: UUID,
    ) -> tuple[AttachmentDownloadTarget, SignedStorageCapability]:
        async def operation(session: AsyncSession) -> AttachmentDownloadTarget:
            attachment = await self._load_attachment(session, principal, attachment_id)
            await self._authorize_thread(
                session, principal, attachment.thread_id, "threads.read"
            )
            if attachment.status != "ready":
                raise VersionedApiError(404, "resource_not_found", "Attachment not found.")
            return AttachmentDownloadTarget(
                attachment_id=attachment.id,
                storage_path=attachment.storage_path,
                file_name=attachment.file_name,
                content_type=attachment.mime_type,
                size_bytes=attachment.size_bytes,
            )

        target = await self._run(principal, operation)
        assert isinstance(target, AttachmentDownloadTarget)
        try:
            capability = await self._storage.create_signed_download(
                credentials,
                storage_path=target.storage_path,
                file_name=target.file_name,
            )
        except AttachmentStorageError as error:
            raise _map_storage_failure(error) from error
        return target, capability

    async def operation_status(
        self,
        principal: InteractiveUserPrincipal,
        *,
        operation_id: UUID,
    ) -> AttachmentOperationStatus:
        async def operation(session: AsyncSession) -> AttachmentOperationStatus:
            attachment = (
                await session.execute(
                    select(ThreadAttachment).where(
                        ThreadAttachment.org_id == self._active_org(principal),
                        ThreadAttachment.uploaded_by == principal.user_id,
                        ThreadAttachment.client_operation_id == operation_id,
                    )
                )
            ).scalar_one_or_none()
            if attachment is None:
                raise VersionedApiError(
                    404, "resource_not_found", "Attachment operation not found."
                )
            await self._authorize_thread(
                session, principal, attachment.thread_id, "threads.write"
            )
            return AttachmentOperationStatus(
                operation_id=operation_id,
                attachment_id=attachment.id,
                thread_id=attachment.thread_id,
                state=ThreadAttachmentState(attachment.status),
                expires_at=attachment.expires_at,
                ready_at=attachment.ready_at,
            )

        return await self._run(principal, operation)  # type: ignore[return-value]

    async def pending_deletions(
        self,
        principal: InteractiveUserPrincipal,
    ) -> tuple[AttachmentDeletionWork, ...]:
        async def operation(session: AsyncSession) -> tuple[AttachmentDeletionWork, ...]:
            rows = list(
                (
                    await session.execute(
                        select(ThreadAttachmentDeletion)
                        .where(
                            ThreadAttachmentDeletion.org_id == self._active_org(principal),
                            ThreadAttachmentDeletion.requested_by == principal.user_id,
                            ThreadAttachmentDeletion.completed_at.is_(None),
                        )
                        .order_by(
                            ThreadAttachmentDeletion.created_at,
                            ThreadAttachmentDeletion.id,
                        )
                    )
                ).scalars()
            )
            return tuple(
                AttachmentDeletionWork(
                    deletion_id=row.id,
                    project_id=row.project_id,
                    thread_id=row.thread_id,
                    storage_path=row.storage_path,
                    created_at=row.created_at,
                )
                for row in rows
            )

        return await self._run(principal, operation)  # type: ignore[return-value]

    async def acknowledge_deletion(
        self,
        principal: InteractiveUserPrincipal,
        *,
        deletion_id: UUID,
    ) -> bool:
        async def operation(session: AsyncSession) -> bool:
            deletion = (
                await session.execute(
                    select(ThreadAttachmentDeletion).where(
                        ThreadAttachmentDeletion.org_id == self._active_org(principal),
                        ThreadAttachmentDeletion.id == deletion_id,
                        ThreadAttachmentDeletion.requested_by == principal.user_id,
                    )
                )
            ).scalar_one_or_none()
            if deletion is None:
                return False
            if deletion.completed_at is not None:
                return True
            await activate_app_request_executor(session)
            deletion = (
                await session.execute(
                    select(ThreadAttachmentDeletion)
                    .where(
                        ThreadAttachmentDeletion.org_id == self._active_org(principal),
                        ThreadAttachmentDeletion.id == deletion_id,
                        ThreadAttachmentDeletion.requested_by == principal.user_id,
                    )
                    .with_for_update()
                )
            ).scalar_one_or_none()
            if deletion is None:
                return False
            deletion.completed_at = datetime.now(UTC)
            await session.flush()
            return True

        return await self._run(principal, operation)  # type: ignore[return-value]

    async def reconcile_pending_deletions(
        self,
        principal: InteractiveUserPrincipal,
        credentials: RequestCredentialContext,
    ) -> tuple[UUID, ...]:
        failed: list[UUID] = []
        for work in await self.pending_deletions(principal):
            try:
                await self._storage.remove_object(
                    credentials, storage_path=work.storage_path
                )
                acknowledged = await self.acknowledge_deletion(
                    principal, deletion_id=work.deletion_id
                )
            except (AttachmentStorageError, VersionedApiError):
                failed.append(work.deletion_id)
                continue
            if not acknowledged:
                failed.append(work.deletion_id)
        return tuple(failed)

    async def _load_attachment(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        attachment_id: UUID,
    ) -> ThreadAttachment:
        attachment = (
            await session.execute(
                select(ThreadAttachment).where(
                    ThreadAttachment.org_id == self._active_org(principal),
                    ThreadAttachment.id == attachment_id,
                )
            )
        ).scalar_one_or_none()
        if attachment is None:
            raise VersionedApiError(404, "resource_not_found", "Attachment not found.")
        return attachment

    async def _enforce_quotas(
        self,
        session: AsyncSession,
        thread: Thread,
        uploader_id: UUID,
        requested_size: int,
    ) -> None:
        attachment_count = int(
            (
                await session.execute(
                    select(func.count(ThreadAttachment.id)).where(
                        ThreadAttachment.org_id == thread.org_id,
                        ThreadAttachment.thread_id == thread.id,
                    )
                )
            ).scalar_one()
        )
        deletion_count = int(
            (
                await session.execute(
                    select(func.count(ThreadAttachmentDeletion.id)).where(
                        ThreadAttachmentDeletion.org_id == thread.org_id,
                        ThreadAttachmentDeletion.thread_id == thread.id,
                        ThreadAttachmentDeletion.completed_at.is_(None),
                    )
                )
            ).scalar_one()
        )
        if attachment_count + deletion_count + 1 > 10:
            raise VersionedApiError(
                409, "attachment_quota_exceeded", "The attachment quota has been reached."
            )
        thread_bytes = await self._attachment_bytes(
            session, thread.org_id, thread_id=thread.id
        )
        quota = (await session.execute(
            text("select * from private.issue_upload_quota(:org, :project)"),
            {"org": thread.org_id, "project": thread.project_id},
        )).mappings().one()
        project_bytes = quota["project_bytes"]
        uploader_bytes = quota["actor_bytes"]
        if (
            thread_bytes + requested_size > 250 * 1024 * 1024
            or project_bytes + requested_size > 5 * 1024 * 1024 * 1024
            or uploader_bytes + requested_size > 1024 * 1024 * 1024
        ):
            raise VersionedApiError(
                409, "attachment_quota_exceeded", "The attachment quota has been reached."
            )
        if quota["reservations"] >= 100:
            raise VersionedApiError(
                429,
                "attachment_rate_limited",
                "Too many attachment reservations were created. Try again later.",
            )

    @staticmethod
    async def _attachment_bytes(
        session: AsyncSession,
        organization_id: UUID,
        *,
        thread_id: UUID | None = None,
        project_id: UUID | None = None,
        uploader_id: UUID | None = None,
    ) -> int:
        attachment_query = select(func.coalesce(func.sum(ThreadAttachment.size_bytes), 0))
        if project_id is not None:
            attachment_query = attachment_query.join(
                Thread, Thread.id == ThreadAttachment.thread_id
            ).where(Thread.project_id == project_id)
        attachment_query = attachment_query.where(ThreadAttachment.org_id == organization_id)
        deletion_query = select(
            func.coalesce(func.sum(ThreadAttachmentDeletion.size_bytes), 0)
        ).where(
            ThreadAttachmentDeletion.org_id == organization_id,
            ThreadAttachmentDeletion.completed_at.is_(None),
        )
        if thread_id is not None:
            attachment_query = attachment_query.where(
                ThreadAttachment.thread_id == thread_id
            )
            deletion_query = deletion_query.where(
                ThreadAttachmentDeletion.thread_id == thread_id
            )
        if project_id is not None:
            deletion_query = deletion_query.where(
                ThreadAttachmentDeletion.project_id == project_id
            )
        if uploader_id is not None:
            attachment_query = attachment_query.where(
                ThreadAttachment.uploaded_by == uploader_id
            )
            deletion_query = deletion_query.where(
                ThreadAttachmentDeletion.uploaded_by == uploader_id
            )
        current = int((await session.execute(attachment_query)).scalar_one())
        pending_cleanup = int((await session.execute(deletion_query)).scalar_one())
        return current + pending_cleanup

    @staticmethod
    def _reservation(attachment: ThreadAttachment) -> AttachmentReservation:
        return AttachmentReservation(
            attachment_id=attachment.id,
            thread_id=attachment.thread_id,
            message_id=attachment.message_id,
            storage_path=attachment.storage_path,
            expires_at=attachment.expires_at,
            state=ThreadAttachmentState(attachment.status),
            file_name=attachment.file_name,
            content_type=attachment.mime_type,
            size_bytes=attachment.size_bytes,
            operation_id=attachment.client_operation_id or UUID(int=0),
        )

    @staticmethod
    def _projection(attachment: ThreadAttachment) -> AttachmentProjection:
        return AttachmentProjection(
            attachment_id=attachment.id,
            thread_id=attachment.thread_id,
            message_id=attachment.message_id,
            storage_path=attachment.storage_path,
            state=ThreadAttachmentState(attachment.status),
            file_name=attachment.file_name,
            content_type=attachment.mime_type,
            size_bytes=attachment.size_bytes,
            uploaded_by=attachment.uploaded_by,
            created_at=attachment.created_at,
            ready_at=attachment.ready_at,
            operation_id=attachment.client_operation_id or UUID(int=0),
        )

    @staticmethod
    def _active_org(principal: InteractiveUserPrincipal) -> UUID:
        if principal.requested_org_id is None:
            raise ValueError("An active organization is required for attachments.")
        return principal.requested_org_id
