from __future__ import annotations

from pathlib import PurePosixPath

import hashlib
import json
from datetime import UTC, datetime
from time import perf_counter
from typing import Any
from uuid import UUID


from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.core.constants import ASSEMBLY_STEP_SUFFIXES
from app.auth import InteractiveUserPrincipal, RequestCredentialContext
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.observability import OperationalLogger
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.models.files import FileUploadReservation, ProjectDraft
from app.repositories.files import (
    OTHER_FILE_CONTENT_TYPE,
    FileRepository,
    FileRepositoryError,
    blocked_file_extension,
)
from app.repositories.organization_project import OrganizationProjectRepository
from app.repositories.project_properties import duplicate_project_numbers
from app.schemas.project_access import CreateProjectCommand, DuplicateProjectNumber
from app.schemas.file_uploads import (
    DraftFileReservationCommand,
    DraftPatchCommand,
    ProjectDraftProjection,
    SignedDownloadProjection,
    SignedUploadProjection,
    UploadFinalizeProjection,
    UploadOperationProjection,
    UploadReservationCommand,
    UploadReservationProjection,
    UpRevReservationCommand,
)
from app.services.file_uploads import (
    FileUploadStorageError,
    SupabaseFileUploadStorage,
)


logger = OperationalLogger(__name__)


def _canonical_json(value: dict[str, Any]) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def _fingerprint(
    kind: str, resource: dict[str, str], payload: dict[str, Any]
) -> str:
    encoded = _canonical_json({"kind": kind, "resource": resource, "payload": payload})
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def _repository_error(error: FileRepositoryError) -> VersionedApiError:
    if error.code == "idempotency_conflict":
        return VersionedApiError(
            409,
            "IDEMPOTENCY_CONFLICT",
            "That operation was reused for a different upload.",
        )
    if error.code == "file_extension_mismatch":
        return VersionedApiError(
            422,
            "FILE_EXTENSION_MISMATCH",
            "Choose a file in the same format as the existing file.",
        )
    if error.code in {
        "draft_not_found",
        "draft_file_not_found",
        "file_not_found",
    }:
        return VersionedApiError(
            404, "RESOURCE_NOT_FOUND", "The upload resource was not found."
        )
    if error.code == "reservation_changed":
        return VersionedApiError(
            412, "UPLOAD_STATE_CONFLICT", "The upload reservation changed."
        )
    if error.code == "draft_empty":
        return VersionedApiError(
            422, "PROJECT_DRAFT_EMPTY", "Add at least one file before continuing."
        )
    if error.code == "projection_invalid":
        return VersionedApiError(
            500, "UPLOAD_PROJECTION_INVALID", "The upload response was invalid."
        )
    return VersionedApiError(
        409,
        "UPLOAD_STATE_CONFLICT",
        "The upload is no longer in the expected state.",
    )


def _storage_error(error: FileUploadStorageError) -> VersionedApiError:
    if error.code == "object_not_found":
        return VersionedApiError(
            409, "OBJECT_NOT_FOUND", "The uploaded object was not found."
        )
    if error.code == "object_metadata_mismatch":
        return VersionedApiError(
            409,
            "OBJECT_METADATA_MISMATCH",
            "The uploaded object does not match the reservation.",
        )
    if error.code == "storage_forbidden":
        return VersionedApiError(
            403, "UPLOAD_ACTION_FORBIDDEN", "That upload action is not available."
        )
    return VersionedApiError(
        error.status_code,
        "UPLOAD_STORAGE_UNAVAILABLE",
        "File storage is temporarily unavailable.",
    )


def _require_keepable(file_name: str) -> None:
    """What may be kept at all (R336): nothing that runs, nothing a browser
    would run from the store, and nothing with no extension to say what it
    is. The model and drawing slots narrow it further by their own lists."""

    if blocked_file_extension(file_name):
        raise VersionedApiError(422, "validation_error", "That file type can't be added.")


def _require_step_for_model(file_name: str, file_type: Any) -> None:
    """Only STEP opens as 3D (cad-lab-port-v2 D5, R3-7A, 29.1A, 39 M3B). A file reserved as
    `cad` is the model slot's or a new component's first file, so it must be `.step` or `.stp`;
    IGES, STL, GLB and OBJ are refused here, on the server, whatever the client sent. PDFs,
    drawings and images upload as today; related files are `other` (any keepable extension,
    never opened in 3D, 29.2), so a native CAD file still comes in as one."""

    kind = str(getattr(file_type, "value", file_type))
    if kind == "cad" and PurePosixPath(file_name.strip()).suffix.lower() not in ASSEMBLY_STEP_SUFFIXES:
        raise VersionedApiError(
            422, "validation_error", f"{file_name} is not a STEP file.", {"field": "file_name"}
        )


def _require_octet_stream(content_type: str) -> str:
    """A file of type `other` is stored and served as an attachment, never as
    a type a browser would run (R336).

    It is uploaded as `application/octet-stream`: the caller declares that
    here, and the object must carry it too. The finalize seals the object
    against the reservation
    (`SupabaseFileUploadStorage._validate_object`, called from `seal`), so a
    client that PUTs the bytes as `image/svg+xml` answers 409
    `object_metadata_mismatch` and no file version is ever written. The
    reservation's declaration and the stored object therefore agree on every
    file that exists (the code review, finding 2.11).
    """

    if str(content_type).strip().lower() != OTHER_FILE_CONTENT_TYPE:
        raise VersionedApiError(
            422,
            "validation_error",
            "A file of this kind is uploaded as application/octet-stream.",
        )
    return OTHER_FILE_CONTENT_TYPE


def _kept_content_type(command: Any) -> str:
    """The content type an upload is reserved with."""

    file_type = getattr(command, "file_type", None)
    if file_type is not None and str(getattr(file_type, "value", file_type)) == "other":
        return _require_octet_stream(command.content_type)
    return str(command.content_type)


class RepositoryFileUploadService:
    """Backend-policy file and draft commands backed by SQLAlchemy units of work."""

    def __init__(
        self,
        database: RuntimeDatabase,
        storage: SupabaseFileUploadStorage,
        *,
        repository: FileRepository | None = None,
        organization_projects: OrganizationProjectRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
    ) -> None:
        self._database = database
        self._storage = storage
        self._organization_projects = (
            organization_projects or OrganizationProjectRepository()
        )
        self._repository = repository or FileRepository(self._organization_projects)
        self._authorizer = authorizer or TransactionPolicyAuthorizer()

    async def _run(
        self,
        principal: InteractiveUserPrincipal,
        operation: Any,
    ) -> Any:
        try:
            async with principal_transaction(self._database, principal) as session:
                return await operation(session)
        except VersionedApiError:
            raise
        except FileRepositoryError as error:
            raise _repository_error(error) from error
        except RuntimeDatabaseError as error:
            raise VersionedApiError(
                503,
                "UPLOAD_UNAVAILABLE",
                "Upload services are temporarily unavailable.",
            ) from error
        except DBAPIError as error:
            raise VersionedApiError(
                409,
                "UPLOAD_STATE_CONFLICT",
                "The upload could not be reconciled.",
            ) from error

    async def current_draft(
        self, principal: InteractiveUserPrincipal
    ) -> ProjectDraftProjection | None:
        async def operation(session: AsyncSession) -> ProjectDraftProjection | None:
            await self._require_project_create(session, principal)
            draft = await self._repository.current_draft(session, principal)
            if draft is None:
                return None
            files = await self._repository.draft_files(session, draft.id)
            return ProjectDraftProjection.model_validate(
                self._repository.draft_projection(draft, files)
            )

        return await self._run(principal, operation)

    async def patch_draft(
        self,
        principal: InteractiveUserPrincipal,
        *,
        operation_id: UUID,
        command: DraftPatchCommand,
    ) -> ProjectDraftProjection:
        del operation_id

        async def operation(session: AsyncSession) -> ProjectDraftProjection:
            organization_id = self._active_org(principal)
            if (
                command.organization_id is not None
                and command.organization_id != organization_id
            ):
                raise VersionedApiError(
                    404, "RESOURCE_NOT_FOUND", "The project draft was not found."
                )
            await self._require_project_create(session, principal, lock=True)
            await activate_app_request_executor(session)
            draft, files = await self._repository.patch_draft(
                session,
                principal,
                organization_id=organization_id,
                template_id_present="template_id" in command.model_fields_set,
                template_id=command.template_id,
                extracted=command.extracted,
                form_fields=command.form_fields,
                expected_representative_file_id=(
                    command.expected_representative_file_id
                ),
            )
            return ProjectDraftProjection.model_validate(
                self._repository.draft_projection(draft, files)
            )

        return await self._run(principal, operation)

    async def reserve_draft_file(
        self,
        principal: InteractiveUserPrincipal,
        *,
        draft_id: UUID,
        operation_id: UUID,
        idempotency_key: str,
        command: DraftFileReservationCommand,
    ) -> UploadReservationProjection:
        self._require_matching_identity(operation_id, idempotency_key)
        _require_keepable(command.file_name)
        _require_step_for_model(command.file_name, command.file_type)
        payload = command.model_dump(mode="json")

        async def operation(session: AsyncSession) -> UploadReservationProjection:
            await self._require_project_create(session, principal, lock=True)
            await self._require_draft(session, principal, draft_id)
            await activate_app_request_executor(session)
            draft = await self._require_draft(session, principal, draft_id, lock=True)
            reservation = await self._repository.reserve_draft_file(
                session,
                principal,
                draft=draft,
                operation_id=operation_id,
                request_hash=_fingerprint(
                    "draft-file.reserve", {"draft_id": str(draft_id)}, payload
                ),
                file_name=command.file_name,
                file_type=command.file_type.value,
                content_type=_kept_content_type(command),
                size_bytes=command.size_bytes,
                checksum_sha256=command.checksum_sha256,
                replace_draft_file_id=command.replace_draft_file_id,
            )
            return self._reservation_projection(reservation)

        return await self._run(principal, operation)

    async def reserve_initial_file(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        operation_id: UUID,
        idempotency_key: str,
        command: UploadReservationCommand,
    ) -> UploadReservationProjection:
        self._require_matching_identity(operation_id, idempotency_key)
        _require_keepable(command.file_name)
        _require_step_for_model(command.file_name, command.file_type)
        payload = command.model_dump(mode="json")

        async def operation(session: AsyncSession) -> UploadReservationProjection:
            policy = await self._organization_projects.load_project_policy(
                session, principal, project_id, "files.write", lock=True
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            if policy.project is None:
                raise VersionedApiError(
                    404, "RESOURCE_NOT_FOUND", "The project was not found."
                )
            await activate_app_request_executor(session)
            reservation = await self._repository.reserve_initial_file(
                session,
                principal,
                project=policy.project,
                operation_id=operation_id,
                request_hash=_fingerprint(
                    "initial-file.reserve", {"project_id": str(project_id)}, payload
                ),
                file_name=command.file_name,
                file_type=command.file_type.value,
                content_type=_kept_content_type(command),
                size_bytes=command.size_bytes,
                checksum_sha256=command.checksum_sha256,
            )
            return self._reservation_projection(reservation)

        return await self._run(principal, operation)

    async def reserve_uprev(
        self,
        principal: InteractiveUserPrincipal,
        *,
        file_id: UUID,
        operation_id: UUID,
        idempotency_key: str,
        command: UpRevReservationCommand,
    ) -> UploadReservationProjection:
        self._require_matching_identity(operation_id, idempotency_key)
        _require_keepable(command.file_name)
        payload = command.model_dump(mode="json")

        async def operation(session: AsyncSession) -> UploadReservationProjection:
            policy = await self._repository.load_file_policy(
                session, principal, file_id, "files.write"
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            if policy.file is None:
                raise VersionedApiError(
                    404, "RESOURCE_NOT_FOUND", "The file was not found."
                )
            await activate_app_request_executor(session)
            # Membership commands take the project-policy advisory lock before
            # Part and file rows. Match that order before load_file_policy locks
            # the file so a concurrent membership command cannot deadlock with
            # this ordinary unassigned-File revision.
            project_policy = await self._organization_projects.load_project_policy(
                session,
                principal,
                policy.file.project_id,
                "files.write",
                lock=True,
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(
                    session, project_policy.request
                )
            )
            policy = await self._repository.load_file_policy(
                session, principal, file_id, "files.write", lock=True
            )
            require_allowed(
                await self._authorizer.evaluate_in_transaction(session, policy.request)
            )
            if policy.file is None:
                raise VersionedApiError(
                    404, "RESOURCE_NOT_FOUND", "The file was not found."
                )
            _require_step_for_model(command.file_name, policy.file.file_type)
            reservation = await self._repository.reserve_uprev(
                session,
                principal,
                file=policy.file,
                operation_id=operation_id,
                request_hash=_fingerprint(
                    "file-version.reserve", {"file_id": str(file_id)}, payload
                ),
                file_name=command.file_name,
                content_type=(
                    _require_octet_stream(command.content_type)
                    if policy.file.file_type == "other"
                    else command.content_type
                ),
                size_bytes=command.size_bytes,
                checksum_sha256=command.checksum_sha256,
                change_summary=command.change_summary,
                cad_metadata_form=command.cad_metadata_form,
            )
            return self._reservation_projection(reservation)

        return await self._run(principal, operation)

    async def upload_grant(
        self,
        principal: InteractiveUserPrincipal,
        credentials: RequestCredentialContext,
        *,
        reservation_id: UUID,
        reservation_version: str,
        operation_id: UUID,
    ) -> SignedUploadProjection:
        reservation = await self._reservation(principal, reservation_id)
        self._validate_reservation_identity(reservation, operation_id)
        if str(reservation.reservation_version) != reservation_version:
            raise VersionedApiError(
                412, "UPLOAD_STATE_CONFLICT", "The upload reservation changed."
            )
        if reservation.state != "pending" or reservation.expires_at <= datetime.now(UTC):
            raise VersionedApiError(
                409,
                "UPLOAD_STATE_CONFLICT",
                "The upload reservation is no longer active.",
            )
        try:
            grant = await self._storage.create_signed_upload(
                credentials,
                bucket=reservation.committed_bucket,
                path=reservation.committed_path,
                expires_at=reservation.expires_at,
            )
        except FileUploadStorageError as error:
            raise _storage_error(error) from error
        return grant.model_copy(update={"reservation_id": reservation_id})

    async def finalize_upload(
        self,
        principal: InteractiveUserPrincipal,
        *,
        reservation_id: UUID,
        operation_id: UUID,
    ) -> UploadFinalizeProjection:
        started = perf_counter()
        reservation = await self._reservation(principal, reservation_id)
        self._validate_reservation_identity(reservation, operation_id)
        if reservation.state == "finalized":
            result = UploadFinalizeProjection.model_validate(reservation.result)
            logger.info(
                "Upload finalization replayed.",
                event="domain.upload_finalized",
                organization_id=str(principal.requested_org_id),
                reservation_id=str(reservation_id),
                operation_id=str(operation_id),
                outcome="replayed",
                duration_ms=_elapsed_ms(started),
            )
            return result

        if reservation.state == "cancelled" or reservation.expires_at <= datetime.now(UTC):
            raise VersionedApiError(
                409,
                "UPLOAD_STATE_CONFLICT",
                "The upload reservation is no longer active.",
            )
        if reservation.checksum_sha256 is None:
            raise VersionedApiError(
                409,
                "UPLOAD_STATE_CONFLICT",
                "The upload reservation has no content checksum.",
            )
        try:
            metadata = await self._storage.seal(
                bucket=reservation.committed_bucket,
                path=reservation.committed_path,
                expected_size=reservation.size_bytes,
                expected_content_type=reservation.content_type,
                expected_checksum_sha256=reservation.checksum_sha256,
            )
        except FileUploadStorageError as error:
            raise _storage_error(error) from error

        async def operation(session: AsyncSession) -> UploadFinalizeProjection:
            current = await self._repository.reservation(
                session, principal, reservation_id
            )
            if current is None:
                raise VersionedApiError(
                    404, "RESOURCE_NOT_FOUND", "The upload was not found."
                )
            self._validate_reservation_identity(current, operation_id)
            await self._authorize_reservation(session, principal, current)
            await activate_app_request_executor(session)
            if current.owner_kind == "uprev" and current.project_id is not None:
                # The project-policy advisory lock comes before Part, File, and
                # upload rows, the order the structure writers take, so a new
                # file version cannot deadlock with them.
                project_policy = (
                    await self._organization_projects.load_project_policy(
                        session,
                        principal,
                        current.project_id,
                        "files.write",
                        lock=True,
                    )
                )
                require_allowed(
                    await self._authorizer.evaluate_in_transaction(
                        session, project_policy.request
                    )
                )
            current = await self._repository.reservation(
                session, principal, reservation_id, lock=True
            )
            if current is None:
                raise VersionedApiError(
                    404, "RESOURCE_NOT_FOUND", "The upload was not found."
                )
            self._validate_reservation_identity(current, operation_id)
            await self._authorize_reservation(session, principal, current, lock=True)
            result = await self._repository.finalize_reservation(
                session,
                principal,
                current,
                reservation_version=reservation.reservation_version,
                object_metadata=dict(metadata),
                advance_current=True,
            )
            return UploadFinalizeProjection.model_validate(result)

        result = await self._run(principal, operation)
        # Timings go out only once the reservation's transaction has committed.
        hash_ms = getattr(metadata, "hash_ms", None)
        logger.info(
            "Upload finalization accepted.",
            event="domain.upload_finalized",
            organization_id=str(principal.requested_org_id),
            reservation_id=str(reservation_id),
            operation_id=str(operation_id),
            project_id=str(result.project_id) if result.project_id else None,
            file_version_id=str(result.file_version.id) if result.file_version else None,
            outcome="accepted",
            duration_ms=_elapsed_ms(started),
            hash_ms=hash_ms if isinstance(hash_ms, int) else None,
            size_bytes=reservation.size_bytes,
        )
        return result

    async def remove_draft_file(
        self,
        principal: InteractiveUserPrincipal,
        *,
        draft_id: UUID,
        draft_file_id: UUID,
    ) -> ProjectDraftProjection:
        async def operation(session: AsyncSession) -> ProjectDraftProjection:
            await self._require_project_create(session, principal, lock=True)
            await self._require_draft(session, principal, draft_id)
            await activate_app_request_executor(session)
            draft = await self._require_draft(session, principal, draft_id, lock=True)
            draft, files = await self._repository.remove_draft_file(
                session,
                principal,
                draft=draft,
                draft_file_id=draft_file_id,
            )
            return ProjectDraftProjection.model_validate(
                self._repository.draft_projection(draft, files)
            )

        return await self._run(principal, operation)

    async def delete_draft(self, principal: InteractiveUserPrincipal) -> None:
        async def operation(session: AsyncSession) -> None:
            await self._require_project_create(session, principal, lock=True)
            draft = await self._repository.current_draft(session, principal)
            if draft is None:
                return
            await activate_app_request_executor(session)
            draft = await self._repository.current_draft(session, principal, lock=True)
            if draft is None:
                return
            await self._repository.delete_draft(session, principal, draft)

        await self._run(principal, operation)

    async def draft_file_download(
        self,
        principal: InteractiveUserPrincipal,
        credentials: RequestCredentialContext,
        *,
        draft_id: UUID,
        draft_file_id: UUID,
    ) -> SignedDownloadProjection:
        async def operation(session: AsyncSession) -> tuple[str, str]:
            await self._require_project_create(session, principal)
            draft = await self._require_draft(session, principal, draft_id)
            files = await self._repository.draft_files(session, draft.id)
            draft_file = next(
                (item for item in files if item.id == draft_file_id), None
            )
            if draft_file is None:
                raise VersionedApiError(
                    404, "RESOURCE_NOT_FOUND", "The draft file was not found."
                )
            return draft_file.storage_path, draft_file.file_name

        storage_path, file_name = await self._run(principal, operation)
        try:
            return await self._storage.create_signed_download(
                credentials,
                bucket="project-drafts",
                path=storage_path,
                draft_file_id=draft_file_id,
                file_name=file_name,
            )
        except FileUploadStorageError as error:
            raise _storage_error(error) from error

    async def operation_status(
        self,
        principal: InteractiveUserPrincipal,
        *,
        operation_id: UUID,
    ) -> UploadOperationProjection:
        async def operation(session: AsyncSession) -> UploadOperationProjection:
            reservation = await self._repository.operation(
                session, principal, operation_id
            )
            if reservation is None:
                raise VersionedApiError(
                    404, "RESOURCE_NOT_FOUND", "The upload was not found."
                )
            await self._authorize_reservation(session, principal, reservation)
            return UploadOperationProjection.model_validate(
                self._repository.reservation_projection(reservation)
            )

        return await self._run(principal, operation)

    async def reconcile_cleanup(self, principal: InteractiveUserPrincipal) -> None:
        async def load(session: AsyncSession) -> list[Any]:
            return await self._repository.cleanup_work(session, principal)

        try:
            work = await self._run(principal, load)
        except VersionedApiError:
            return
        for item in work:
            try:
                await self._storage.remove(
                    bucket=item.bucket_id, path=item.storage_path
                )

                async def acknowledge(session: AsyncSession) -> None:
                    await activate_app_request_executor(session)
                    await self._repository.acknowledge_cleanup(
                        session, principal, item.id
                    )

                await self._run(principal, acknowledge)
            except (FileUploadStorageError, VersionedApiError):
                continue

    async def _reservation(
        self,
        principal: InteractiveUserPrincipal,
        reservation_id: UUID,
    ) -> FileUploadReservation:
        async def operation(session: AsyncSession) -> FileUploadReservation:
            reservation = await self._repository.reservation(
                session, principal, reservation_id
            )
            if reservation is None:
                raise VersionedApiError(
                    404, "RESOURCE_NOT_FOUND", "The upload was not found."
                )
            await self._authorize_reservation(session, principal, reservation)
            return reservation

        return await self._run(principal, operation)

    async def _authorize_reservation(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        reservation: FileUploadReservation,
        *,
        lock: bool = False,
    ) -> None:
        if reservation.owner_kind == "quick_review_file":
            from app.repositories.content_owner import load_content_owner

            owner = await load_content_owner(
                session, principal, project_id=None,
                quick_review_item_id=reservation.quick_review_item_id,
                action_key="files.write", lock=lock,
                organization_projects=self._organization_projects,
            )
            require_allowed(await self._authorizer.evaluate_in_transaction(session, owner.request))
            return
        if reservation.owner_kind == "project_draft_file":
            await self._require_project_create(session, principal, lock=lock)
            if reservation.draft_id is None:
                raise VersionedApiError(
                    404, "RESOURCE_NOT_FOUND", "The upload was not found."
                )
            await self._require_draft(
                session, principal, reservation.draft_id, lock=lock
            )
            return
        if reservation.owner_kind == "initial_project_file":
            if reservation.project_id is None:
                raise VersionedApiError(
                    404, "RESOURCE_NOT_FOUND", "The upload was not found."
                )
            policy = await self._organization_projects.load_project_policy(
                session,
                principal,
                reservation.project_id,
                "files.write",
                lock=lock,
            )
        elif reservation.owner_kind == "uprev" and reservation.file_id is not None:
            policy = await self._repository.load_file_policy(
                session,
                principal,
                reservation.file_id,
                "files.write",
                lock=lock,
            )
        else:
            raise VersionedApiError(
                404, "RESOURCE_NOT_FOUND", "The upload was not found."
            )
        require_allowed(
            await self._authorizer.evaluate_in_transaction(session, policy.request)
        )

    async def _require_project_create(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        *,
        lock: bool = False,
    ) -> None:
        organization_id = self._active_org(principal)
        policy = await self._organization_projects.load_organization_policy(
            session,
            principal,
            organization_id,
            "project.create",
            lock=lock,
        )
        require_allowed(
            await self._authorizer.evaluate_in_transaction(session, policy.request)
        )

    async def _require_draft(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        draft_id: UUID,
        *,
        lock: bool = False,
    ) -> ProjectDraft:
        draft = await self._repository.current_draft(session, principal, lock=lock)
        if draft is None or draft.id != draft_id:
            raise VersionedApiError(
                404, "RESOURCE_NOT_FOUND", "The project draft was not found."
            )
        return draft

    def _reservation_projection(
        self, reservation: FileUploadReservation
    ) -> UploadReservationProjection:
        return UploadReservationProjection.model_validate(
            self._repository.reservation_projection(reservation)
        )

    @staticmethod
    def _active_org(principal: InteractiveUserPrincipal) -> UUID:
        if principal.requested_org_id is None:
            raise VersionedApiError(
                403,
                "ORG_CONTEXT_NOT_AVAILABLE",
                "That organization is not available to this account.",
            )
        return principal.requested_org_id

    @staticmethod
    def _require_matching_identity(operation_id: UUID, idempotency_key: str) -> None:
        if idempotency_key != str(operation_id):
            raise VersionedApiError(
                400,
                "UPLOAD_IDENTITY_INVALID",
                "The upload command identity is invalid.",
            )

    @staticmethod
    def _validate_reservation_identity(
        reservation: FileUploadReservation, operation_id: UUID
    ) -> None:
        if reservation.operation_id != operation_id:
            raise VersionedApiError(
                409,
                "UPLOAD_STATE_CONFLICT",
                "The upload operation does not match the reservation.",
            )


def _elapsed_ms(started: float) -> int:
    return round((perf_counter() - started) * 1000)
