"""Project creation, the wizard's two doors (12-structure B1).

"Add later" creates the project with its master empty at Revision 1 (R66,
R137). "Upload the assembly" creates it at once as `creating`, which every list
shows as "Importing" (R286, R292): the STEP the caller uploaded through their
project draft is copied into the project, lands on the master's Revision 1 with
no child made (R33, R67), and its processing is queued in the same
transaction. The processing worker finishes the import
(`private.finish_project_import`) or deletes it once nothing has moved for
thirty minutes (`private.sweep_stale_project_imports`), so an import nobody
finishes leaves nothing (R245). A failed import stays `creating` until the
wizard replaces the file or chooses Add later (`import_initial_file`), or
cancels it through the project deletion route. Both commands replay from
`version_command_receipts` on a repeated Idempotency-Key.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Awaitable, Callable
from contextlib import suppress
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import PurePosixPath
from time import perf_counter
from typing import Any, TypeVar
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from sqlalchemy import Row, func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.constants import CAD_BUNDLE_STORAGE_SEGMENT, DRAWINGS_BUCKET, PROCESSING_ARTIFACTS_BUCKET
from app.core.observability import OperationalLogger
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.models.files import (
    FileUploadReservation,
    FileVersion,
    Part,
    PartMember,
    ProjectDraftFile,
    ProjectFile,
    ProjectProductRoot,
)
from app.models.tenancy import Project
from app.repositories.command_receipts import (
    IdempotencyConflict,
    command_replay,
    store_receipt,
)
from app.repositories.files import FileRepository, defer_file_uploaded, version_storage_path
from app.repositories.organization_project import OrganizationProjectRepository
from app.repositories.part_membership import (
    NewRelatedFile,
    PartMembershipRepositoryError,
    RevisionOneFile,
    associate_related_files,
    revision_one_files,
    set_revision_one_files,
)
from app.repositories.project_names import require_available_project_name
from app.schemas.project_access import (
    CreateProjectCommand,
    create_command_payload,
    InitialProjectFile,
    ProjectImportCommand,
    ProjectProjection,
)
from app.services.file_lifecycle import RepositoryFileUploadService, _storage_error
from app.services.file_uploads import FileUploadStorageError, SupabaseFileUploadStorage
from app.services.cad_bundle.execution import (
    DEFINITIONS_OBJECT, DEVIATION_OBJECT, DISPLAY_OBJECT, VIEW_OBJECT, generation_of, view_object_path,
)
from app.services.cad_bundle.live import is_bundle_id, live_view
from app.services.processing_runtime import DurableProcessingService
from app.services.project_access import ProjectAccessService, _map_failure


logger = OperationalLogger(__name__)
_T = TypeVar("_T")
# The wizard takes STEP only (R139); the server is the judge (principle 13).
_STEP_SUFFIXES = frozenset({".step", ".stp"})
_INTENT_KEY = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")
_CREATE_COMMAND = "project.create"
# The drawing slot takes a PDF or an image (R165), as every first revision.
_DRAWING_TYPES = frozenset({"pdf", "image"})
_RELATED_FILES_REMAIN = "Related files need a model or drawing beside them."
_IMPORT_COMMAND = "project.import"
# Add later drops an import: a job no worker has finished is cancelled.
_CANCEL_IMPORT_JOBS = text(
    """
    delete from public.processing_jobs
    where org_id = cast(:org_id as uuid)
      and file_version_id = any(cast(:version_ids as uuid[]))
      and status in ('queued', 'processing')
    """
)
# Delete every bundle state, including a ready bundle with a thumbnail lease.
# DELETE waits for a completing worker's row lock and returns its final paths;
# a still-building worker subsequently finds no lease and discards its output.
_CANCEL_IMPORT_BUNDLES = text(
    """
    delete from public.cad_bundles
    where org_id = cast(:org_id as uuid)
      and file_version_id = any(cast(:version_ids as uuid[]))
    returning file_version_id, status, generation, display_path, retained_path,
              thumbnail_path, terminal_receipt -> 'live' as live
    """
)
_IMPORT_ARTIFACT_PATHS = text(
    """
    select storage_path
    from public.processing_artifacts
    where org_id = cast(:org_id as uuid)
      and file_version_id = any(cast(:version_ids as uuid[]))
    """
)
_APPEND_PROJECT_STATUS_EVENT = text(
    """
    select public.append_domain_event(
      p_dedupe_key => :dedupe_key,
      p_event_type => 'project.updated.v1',
      p_scope_kind => 'project',
      p_project_id => cast(:project_id as uuid),
      p_organization_id => null,
      p_tenant_org_id => cast(:org_id as uuid),
      p_subject_user_id => null,
      p_aggregate_type => 'project',
      p_aggregate_id => cast(:project_id as uuid),
      p_actor_user_id => cast(:actor_user_id as uuid),
      p_operation_id => cast(:operation_id as uuid),
      p_occurred_at => clock_timestamp(),
      p_payload => jsonb_build_object(
        'project_id', cast(:project_id as uuid),
        'changed_fields', jsonb_build_array('status')
      )
    )
    """
)


def _baseline_error(error: PartMembershipRepositoryError) -> VersionedApiError:
    code = error.args[0] if error.args else "command_invalid"
    if code == "file_not_found":
        return VersionedApiError(404, "RESOURCE_NOT_FOUND", "File not found.")
    if code == "file_grouped":
        return VersionedApiError(
            409,
            "FILE_GROUPED",
            "A selected file already belongs to another Part.",
        )
    if code == "fileset_incomplete":
        return VersionedApiError(
            409,
            "FILESET_INCOMPLETE",
            "A selected file's current version is not finalized content.",
        )
    if code == "revision_read_only":
        return VersionedApiError(
            409,
            "revision_read_only",
            "Only the node's open first revision takes file changes.",
        )
    if code == "related_files_remain":
        return VersionedApiError(422, "related_files_remain", _RELATED_FILES_REMAIN)
    if code == "related_file_repeated":
        return VersionedApiError(422, "VALIDATION_ERROR", "Each related file is added once.")
    if code == "related_file_blocked":
        # The Related route's line (R336), whichever door the file came through.
        return VersionedApiError(422, "VALIDATION_ERROR", "That file type can't be added.")
    return VersionedApiError(422, "VALIDATION_ERROR", "The request is invalid.")


def _require_importing(project: Project) -> None:
    if project.status != "creating":
        raise VersionedApiError(409, "PROJECT_NOT_IMPORTING", "The project is not importing.")


def _create_payload(command: CreateProjectCommand) -> dict[str, object]:
    return create_command_payload(command)


def _validate_intent(idempotency_key: str) -> str:
    if not _INTENT_KEY.fullmatch(idempotency_key):
        raise VersionedApiError(
            400, "INVALID_IDEMPOTENCY_KEY", "The Idempotency-Key header is invalid."
        )
    return idempotency_key


def _fingerprint(kind: str, resource: dict[str, str], payload: dict[str, object]) -> str:
    encoded = json.dumps(
        {"command": kind, "resource": resource, "payload": payload},
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    )
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


@dataclass(frozen=True, slots=True)
class _StagedFile:
    """A draft file checked and given its place in the project, before the
    copy: the STEP model, the drawing or a related file (batch 03, 03h)."""

    draft_id: UUID
    draft_file_id: UUID
    source_path: str
    file_name: str
    size_bytes: int
    mime_type: str
    content_hash: str
    file_id: UUID
    file_version_id: UUID
    version_number: int
    storage_path: str
    role: str = "model"
    file_type: str = "cad"
    classification: str | None = None


class ProjectCreationService:
    def __init__(
        self,
        database: RuntimeDatabase,
        storage: SupabaseFileUploadStorage,
        processing: DurableProcessingService,
        *,
        projects: ProjectAccessService | None = None,
        organization_projects: OrganizationProjectRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
    ) -> None:
        self._database = database
        self._storage = storage
        self._processing = processing
        self._organization_projects = (
            organization_projects or OrganizationProjectRepository()
        )
        self._authorizer = authorizer or TransactionPolicyAuthorizer()
        self._projects = projects or ProjectAccessService(
            database,
            repository=self._organization_projects,
            authorizer=self._authorizer,
        )
        self._files = FileRepository(self._organization_projects)
        self._uploads = RepositoryFileUploadService(
            database,
            storage,
            repository=self._files,
            organization_projects=self._organization_projects,
            authorizer=self._authorizer,
        )

    async def create_project(
        self,
        principal: InteractiveUserPrincipal,
        organization_id: UUID,
        command: CreateProjectCommand,
        *,
        operation_id: UUID,
        idempotency_key: str,
    ) -> ProjectProjection:
        """A repeated Idempotency-Key replays the first answer, so a retried
        Create never meets its own name (contract preamble).

        The master is born at the command's starting revision. With a STEP
        model it answers `creating` and imports; the drawing and related
        files land on the same first-revision check-in at once. With a
        drawing and no model the project is `active` at once (batch 03, 03h).
        Related files need a model or a drawing beside them.
        """

        key = _validate_intent(idempotency_key)
        request_hash = _fingerprint(
            _CREATE_COMMAND,
            {"organization_id": str(organization_id)},
            _create_payload(command),
        )
        if (
            command.related_files
            and command.initial_file is None
            and command.drawing_file is None
        ):
            raise VersionedApiError(422, "related_files_remain", _RELATED_FILES_REMAIN)
        outcome = "accepted"
        if command.initial_file is None and command.drawing_file is None:

            async def create_empty(session: AsyncSession) -> ProjectProjection:
                nonlocal outcome
                await self._require_project_create(session, principal, organization_id)
                await activate_app_request_executor(session)
                replayed = await self._replay(
                    session, principal, _CREATE_COMMAND, key, request_hash
                )
                if replayed is not None:
                    outcome = "replayed"
                    return replayed
                project = await self._projects.create_project_in_session(
                    session, principal, organization_id, command
                )
                await self._append_status_event(
                    session, principal, project, dedupe=f"project:create:{project.id}"
                )
                return await self._answer(
                    session, principal, project, _CREATE_COMMAND, key, request_hash, operation_id
                )

            projection = await self._run(principal, create_empty)
            return self._created(organization_id, projection, outcome)

        project_id = uuid4()
        # Each draft file once, in one order: model, drawing, related.
        wanted: list[tuple[InitialProjectFile, str, str | None]] = []
        if command.initial_file is not None:
            wanted.append((command.initial_file, "model", None))
        if command.drawing_file is not None:
            wanted.append((command.drawing_file, "drawing", None))
        wanted.extend(
            (
                InitialProjectFile(draft_id=item.draft_id, draft_file_id=item.draft_file_id),
                "related",
                item.classification,
            )
            for item in command.related_files
        )
        importing = command.initial_file is not None

        async def stage(session: AsyncSession) -> list[_StagedFile] | ProjectProjection:
            await self._require_project_create(session, principal, organization_id)
            await activate_app_request_executor(session)
            # A repeat replays before its consumed draft is looked for.
            replayed = await self._replay(session, principal, _CREATE_COMMAND, key, request_hash)
            if replayed is not None:
                return replayed
            # Refused before any copy is made; checked again when written.
            await require_available_project_name(session, organization_id, command.name)
            return [
                await self._stage(
                    session,
                    principal,
                    organization_id,
                    initial,
                    project_id=project_id,
                    file_id=uuid4(),
                    version_number=1,
                    role=role,
                    classification=classification,
                )
                for initial, role, classification in wanted
            ]

        staged_or_replayed = await self._run(principal, stage)
        if isinstance(staged_or_replayed, ProjectProjection):
            return self._created(organization_id, staged_or_replayed, "replayed")
        staged = staged_or_replayed
        copy_ms = 0
        copied: list[_StagedFile] = []
        try:
            for item in staged:
                copy_ms += await self._copy(item)
                copied.append(item)
        except BaseException:
            for item in copied:
                await self._remove_copy(item)
            raise
        created = False

        async def create(session: AsyncSession) -> ProjectProjection:
            nonlocal created
            await self._require_project_create(session, principal, organization_id)
            await activate_app_request_executor(session)
            # A concurrent repeat may have committed since this one staged.
            replayed = await self._replay(session, principal, _CREATE_COMMAND, key, request_hash)
            if replayed is not None:
                return replayed
            project = await self._projects.create_project_in_session(
                session,
                principal,
                organization_id,
                command,
                status="creating" if importing else "active",
                project_id=project_id,
            )
            await self._land_created_files(
                session,
                principal,
                project,
                staged,
                root=await self._root(session, project),
                operation_id=operation_id,
            )
            await self._append_status_event(
                session, principal, project, dedupe=f"project:create:{project.id}"
            )
            created = True
            return await self._answer(
                session, principal, project, _CREATE_COMMAND, key, request_hash, operation_id
            )

        projection = await self._write_all(principal, staged, create)
        if not created:
            # The repeat answered from the receipt; its own copies are unused.
            for item in staged:
                await self._remove_copy(item)
        else:
            # The processing jobs committed with the project: claim them now.
            self._processing.wake_worker()
        return self._created(
            organization_id,
            projection,
            "accepted" if created else "replayed",
            copy_ms=copy_ms,
            size_bytes=sum(item.size_bytes for item in staged),
        )

    async def _land_created_files(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        project: Project,
        staged: list[_StagedFile],
        *,
        root: Part,
        operation_id: UUID,
    ) -> None:
        """The copied draft files become the master's first revision: each a
        project file and its first version, the model and the drawing in one
        check-in, the related rows on it with their kinds (as New part's
        create does), the model's import and the drawing's processing queued
        with the project, and the draft consumed (batch 03, 03h)."""

        landed: list[tuple[_StagedFile, FileVersion]] = []
        for item in staged:
            file = ProjectFile(
                id=item.file_id,
                org_id=project.org_id,
                project_id=project.id,
                name=item.file_name,
                file_type=item.file_type,
                created_by=principal.user_id,
            )
            session.add(file)
            await session.flush()
            landed.append((item, await self._new_version(session, principal, project, file, item)))
        slots = [
            RevisionOneFile(file_id=item.file_id, file_version_id=version.id, role=item.role)
            for item, version in landed
            if item.role in ("model", "drawing")
        ]
        checkin = await set_revision_one_files(
            session,
            organization_id=project.org_id,
            project_id=project.id,
            part=root,
            files=slots,
            actor_user_id=principal.user_id,
        )
        related = [
            NewRelatedFile(file_version_id=version.id, classification=item.classification or "others")
            for item, version in landed
            if item.role == "related"
        ]
        if related:
            if checkin is None:
                raise PartMembershipRepositoryError("related_files_remain")
            await associate_related_files(
                session,
                organization_id=project.org_id,
                project_id=project.id,
                part=root,
                checkin_id=checkin.id,
                related=related,
                actor_user_id=principal.user_id,
                operation_id=operation_id,
                now=datetime.now(UTC),
            )
        for item, version in landed:
            if item.role == "model":
                await self._queue_import(session, principal, version)
            elif item.role == "drawing":
                # A drawing on a first revision is processed as the upload
                # route's kickoff does (`POST /processing/jobs`), here in the
                # create's own transaction.
                identity = uuid5(NAMESPACE_URL, f"kyumi:project-drawing:{version.id}")
                await self._processing.enqueue_in_session(
                    session,
                    principal,
                    file_version_id=version.id,
                    idempotency_key=str(identity),
                    operation_id=identity,
                )
        await self._consume_draft(session, principal, staged[0].draft_id)

    async def import_initial_file(
        self,
        principal: InteractiveUserPrincipal,
        project_id: UUID,
        command: ProjectImportCommand,
        *,
        operation_id: UUID,
        idempotency_key: str,
    ) -> ProjectProjection:
        """Replace file or Add later on a project still importing (R139, R140, R210).

        A repeated Idempotency-Key replays the first answer, even once the
        project no longer imports (contract preamble).
        """

        key = _validate_intent(idempotency_key)
        request_hash = _fingerprint(
            _IMPORT_COMMAND, {"project_id": str(project_id)}, command.model_dump(mode="json")
        )
        initial_file = command.initial_file
        outcome = "accepted"
        if initial_file is None:

            async def add_later(session: AsyncSession) -> ProjectProjection:
                nonlocal outcome
                project = await self._import_target(session, principal, project_id)
                await activate_app_request_executor(session)
                replayed = await self._replay(
                    session, principal, _IMPORT_COMMAND, key, request_hash
                )
                if replayed is not None:
                    outcome = "replayed"
                    return replayed
                _require_importing(project)
                root = await self._root(session, project)
                model = await self._model_file(session, root, lock=True)
                # The import's job goes before any write that reaches the
                # project row: a worker finishing it holds the job, then takes
                # the project, so both take the two in one order.
                versions, bundle_paths = (
                    await self._cancel_import_jobs(session, model) if model is not None else ([], [])
                )
                # Only the model goes; a drawing the project was created with
                # stays (batch 03, 03h), and so do its related files, even
                # with no drawing beside them (03g review: Add later never
                # leaves a failed import stuck).
                await set_revision_one_files(
                    session,
                    organization_id=project.org_id,
                    project_id=project.id,
                    part=root,
                    files=await self._kept_drawings(session, project, root),
                    actor_user_id=principal.user_id,
                    keep_related=True,
                )
                if model is not None:
                    await self._discard_import_file(session, principal, model, versions, bundle_paths)
                project.status = "active"
                await session.flush()
                await session.refresh(project)
                await self._append_status_event(
                    session, principal, project, dedupe=f"project:add-later:{project.id}"
                )
                return await self._answer(
                    session, principal, project, _IMPORT_COMMAND, key, request_hash, operation_id
                )

            return self._import_finished(
                await self._run(principal, add_later), operation_id, "add_later", outcome
            )

        async def stage(session: AsyncSession) -> _StagedFile | ProjectProjection:
            project = await self._import_target(session, principal, project_id)
            await activate_app_request_executor(session)
            replayed = await self._replay(session, principal, _IMPORT_COMMAND, key, request_hash)
            if replayed is not None:
                return replayed
            _require_importing(project)
            root = await self._root(session, project, lock=False)
            model = await self._model_file(session, root)
            if model is None:
                file_id, version_number = uuid4(), 1
            else:
                file_id = model.id
                version_number = await self._next_version_number(session, model)
            return await self._stage(
                session,
                principal,
                project.org_id,
                initial_file,
                project_id=project.id,
                file_id=file_id,
                version_number=version_number,
            )

        staged = await self._run(principal, stage)
        if isinstance(staged, ProjectProjection):
            return self._import_finished(staged, operation_id, "replace_file", "replayed")
        copy_ms = await self._copy(staged)
        imported = False

        async def replace_file(session: AsyncSession) -> ProjectProjection:
            nonlocal imported
            project = await self._import_target(session, principal, project_id)
            await activate_app_request_executor(session)
            # A concurrent repeat may have committed since this one staged.
            replayed = await self._replay(session, principal, _IMPORT_COMMAND, key, request_hash)
            if replayed is not None:
                return replayed
            _require_importing(project)
            root = await self._root(session, project)
            model = await self._model_file(session, root, lock=True)
            if model is None:
                model = ProjectFile(
                    id=staged.file_id,
                    org_id=project.org_id,
                    project_id=project.id,
                    name=staged.file_name,
                    file_type="cad",
                    created_by=principal.user_id,
                )
                session.add(model)
                await session.flush()
            elif (
                model.id != staged.file_id
                or await self._next_version_number(session, model) != staged.version_number
            ):
                raise VersionedApiError(
                    409,
                    "UPLOAD_STATE_CONFLICT",
                    "The upload is no longer in the expected state.",
                )
            await self._import_version(session, principal, project, model, staged, root=root)
            # A new file is progress: the sweep counts from the project's update.
            project.updated_at = datetime.now(UTC)
            await session.flush()
            await session.refresh(project)
            await self._append_status_event(
                session,
                principal,
                project,
                dedupe=f"project:import:{project.id}:{staged.file_version_id}",
            )
            imported = True
            return await self._answer(
                session, principal, project, _IMPORT_COMMAND, key, request_hash, operation_id
            )

        projection = await self._write(principal, staged, replace_file)
        if not imported:
            # The repeat answered from the receipt; its own copy is unused.
            await self._remove_copy(staged)
        else:
            # The replacement's processing job committed with it: claim it now.
            self._processing.wake_worker()
        return self._import_finished(
            projection,
            operation_id,
            "replace_file",
            "accepted" if imported else "replayed",
            copy_ms=copy_ms,
            size_bytes=staged.size_bytes,
        )

    @staticmethod
    def _created(
        organization_id: UUID,
        project: ProjectProjection,
        outcome: str,
        *,
        copy_ms: int | None = None,
        size_bytes: int | None = None,
    ) -> ProjectProjection:
        # copy_ms and size_bytes only when this command copied a draft file (Decision 5).
        logger.info(
            "Project creation replayed." if outcome == "replayed" else "Project creation accepted.",
            event="domain.project_created",
            organization_id=str(organization_id),
            project_id=str(project.id),
            status=project.status,
            outcome=outcome,
            copy_ms=copy_ms,
            size_bytes=size_bytes if copy_ms is not None else None,
        )
        return project

    @staticmethod
    def _import_finished(
        project: ProjectProjection,
        operation_id: UUID,
        door: str,
        outcome: str,
        *,
        copy_ms: int | None = None,
        size_bytes: int | None = None,
    ) -> ProjectProjection:
        logger.info(
            "Project import command replayed."
            if outcome == "replayed"
            else "Project import command accepted.",
            event="domain.project_import_finished",
            organization_id=str(project.org_id),
            project_id=str(project.id),
            operation_id=str(operation_id),
            door=door,
            status=project.status,
            outcome=outcome,
            copy_ms=copy_ms,
            size_bytes=size_bytes if copy_ms is not None else None,
        )
        return project

    async def reconcile_cleanup(self, principal: InteractiveUserPrincipal) -> None:
        """Remove the consumed draft objects, as every draft upload does."""

        await self._uploads.reconcile_cleanup(principal)

    async def _run(
        self,
        principal: InteractiveUserPrincipal,
        operation: Callable[[AsyncSession], Awaitable[_T]],
    ) -> _T:
        try:
            async with principal_transaction(self._database, principal) as session:
                return await operation(session)
        except VersionedApiError:
            raise
        except PartMembershipRepositoryError as error:
            raise _baseline_error(error) from error
        except IdempotencyConflict as error:
            raise VersionedApiError(
                409,
                "IDEMPOTENCY_CONFLICT",
                "That command key was already used for a different request.",
            ) from error
        except RuntimeDatabaseError as error:
            raise VersionedApiError(
                503,
                "PROJECT_ACCESS_UNAVAILABLE",
                "Project services are temporarily unavailable.",
            ) from error
        except DBAPIError as error:
            raise _map_failure(error) from error

    async def _write(
        self,
        principal: InteractiveUserPrincipal,
        staged: _StagedFile,
        operation: Callable[[AsyncSession], Awaitable[_T]],
    ) -> _T:
        try:
            return await self._run(principal, operation)
        except BaseException:
            # Nothing references the copy once the write is refused.
            await self._remove_copy(staged)
            raise

    async def _write_all(
        self,
        principal: InteractiveUserPrincipal,
        staged: list[_StagedFile],
        operation: Callable[[AsyncSession], Awaitable[_T]],
    ) -> _T:
        try:
            return await self._run(principal, operation)
        except BaseException:
            # Nothing references the copies once the write is refused.
            for item in staged:
                await self._remove_copy(item)
            raise

    async def _remove_copy(self, staged: _StagedFile) -> None:
        with suppress(FileUploadStorageError):
            await self._storage.remove(bucket=DRAWINGS_BUCKET, path=staged.storage_path)

    async def _copy(self, staged: _StagedFile) -> int:
        """Copy the sealed draft into the project; returns how long it took, in whole ms."""
        started = perf_counter()
        try:
            await self._storage.copy_verified(
                source_bucket="project-drafts",
                source_path=staged.source_path,
                destination_bucket=DRAWINGS_BUCKET,
                destination_path=staged.storage_path,
                expected_size=staged.size_bytes,
                expected_content_type=staged.mime_type,
                expected_checksum_sha256=staged.content_hash,
            )
        except FileUploadStorageError as error:
            raise _storage_error(error) from error
        return round((perf_counter() - started) * 1000)

    async def _require_project_create(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        organization_id: UUID,
        *,
        lock: bool = False,
    ) -> None:
        policy = await self._organization_projects.load_organization_policy(
            session, principal, organization_id, "project.create", lock=lock
        )
        require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))

    async def _import_target(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        project_id: UUID,
    ) -> Project:
        """The project an import command names, for anyone who may create one.

        An import belongs to the wizard that started it, so its commands take
        the create action, as Cancel does (orchestrator ruling, 12-structure G1).
        """
        policy = await self._organization_projects.load_project_policy(
            session, principal, project_id, "project.read", lock=True
        )
        require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
        project = policy.project
        if project is None:
            raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "Project not found.")
        await self._require_project_create(session, principal, project.org_id, lock=True)
        return project

    @staticmethod
    async def _replay(
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        kind: str,
        key: str,
        request_hash: str,
    ) -> ProjectProjection | None:
        stored = await command_replay(
            session,
            actor_user_id=principal.user_id,
            command_kind=kind,
            idempotency_key=key,
            request_hash=request_hash,
        )
        return None if stored is None else ProjectProjection.model_validate(stored)

    async def _answer(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        project: Project,
        kind: str,
        key: str,
        request_hash: str,
        operation_id: UUID,
    ) -> ProjectProjection:
        """The command's answer, stored as its receipt; the answer is read back
        from what was stored, so a replay is identical to it."""
        result = (
            await self._projects.project_projection(session, principal, project)
        ).model_dump(mode="json")
        await store_receipt(
            session,
            actor_user_id=principal.user_id,
            command_kind=kind,
            idempotency_key=key,
            organization_id=project.org_id,
            operation_id=operation_id,
            request_hash=request_hash,
            project_id=project.id,
            result=result,
        )
        return ProjectProjection.model_validate(result)

    @staticmethod
    async def _cancel_import_jobs(
        session: AsyncSession, file: ProjectFile,
    ) -> tuple[list[Row[Any]], list[str]]:
        """Cancel the import file's unfinished jobs, and name its versions.

        Both flat processing and CAD workers lose unfinished leases. A CAD
        worker completing now holds its row, so deleting it waits and returns
        the paths it committed. Completed flat artifacts remain readable for
        cleanup; deleted CAD rows return their paths in the same transaction."""

        versions = list(
            (
                await session.execute(
                    select(FileVersion.id, FileVersion.storage_path).where(
                        FileVersion.org_id == file.org_id, FileVersion.file_id == file.id
                    )
                )
            ).all()
        )
        await session.execute(
            _CANCEL_IMPORT_JOBS,
            {"org_id": str(file.org_id), "version_ids": [str(version.id) for version in versions]},
        )
        bundles = (
            await session.execute(
                _CANCEL_IMPORT_BUNDLES,
                {"org_id": str(file.org_id), "version_ids": [str(version.id) for version in versions]},
            )
        ).mappings().all()
        paths: set[str] = set()
        for bundle in bundles:
            paths.update(
                path for field in ("display_path", "retained_path", "thumbnail_path")
                if (path := bundle[field])
            )
            # Sidecars and the early view have no path columns. A rebuild can
            # have a new row generation while its display still serves the
            # previous one, so use the verified stored display's own prefix.
            display = bundle["display_path"]
            if display:
                parts = display.split("/")
                own_root = [str(file.org_id), str(bundle["file_version_id"]), CAD_BUNDLE_STORAGE_SEGMENT]
                if (len(parts) == 6 and parts[:3] == own_root and is_bundle_id(parts[3])
                        and generation_of(display) is not None and parts[-1] == DISPLAY_OBJECT):
                    prefix = display.rsplit("/", 1)[0]
                    paths.update(f"{prefix}/{name}" for name in (DEFINITIONS_OBJECT, DEVIATION_OBJECT, VIEW_OBJECT))
            view = live_view(
                status=bundle["status"], serves=False, answer="preparing",
                live=bundle["live"], generation=bundle["generation"],
            )
            if view is not None:
                paths.add(view_object_path(
                    file.org_id, bundle["file_version_id"], view["bundleId"], bundle["generation"],
                ))
        return versions, sorted(paths)

    async def _discard_import_file(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        file: ProjectFile,
        versions: list[Row[Any]],
        bundle_paths: list[str],
    ) -> None:
        """Add later drops the import's STEP (R245): the file is deleted as every
        file is and its stored objects, processing output included, are queued
        for cleanup, once its jobs are cancelled. Its versions stay with
        Revision 1's earlier check-ins, which keep their history."""

        file.deleted_at = datetime.now(UTC)
        file.deleted_by = principal.user_id
        await session.flush()
        artifact_paths = (
            await session.execute(
                _IMPORT_ARTIFACT_PATHS,
                {
                    "org_id": str(file.org_id),
                    "version_ids": [str(version.id) for version in versions],
                },
            )
        ).scalars()
        objects = [(DRAWINGS_BUCKET, version.storage_path) for version in versions] + [
            (PROCESSING_ARTIFACTS_BUCKET, path) for path in sorted(set(artifact_paths) | set(bundle_paths))
        ]
        for bucket, path in objects:
            await self._files.queue_cleanup(
                session,
                org_id=file.org_id,
                actor_user_id=principal.user_id,
                reservation_id=None,
                bucket_id=bucket,
                storage_path=path,
            )

    async def _stage(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        organization_id: UUID,
        initial_file: InitialProjectFile,
        *,
        project_id: UUID,
        file_id: UUID,
        version_number: int,
        role: str = "model",
        classification: str | None = None,
    ) -> _StagedFile:
        draft_file = await self._draft_file(session, principal, initial_file, role=role)
        content_hash = (
            await session.execute(
                select(FileUploadReservation.checksum_sha256)
                .where(
                    FileUploadReservation.org_id == organization_id,
                    FileUploadReservation.draft_file_id == draft_file.id,
                    FileUploadReservation.state == "finalized",
                    FileUploadReservation.checksum_sha256.is_not(None),
                )
                .order_by(
                    FileUploadReservation.finalized_at.desc(),
                    FileUploadReservation.id.desc(),
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        if content_hash is None:
            raise VersionedApiError(
                409,
                "UPLOAD_STATE_CONFLICT",
                "The upload is no longer in the expected state.",
            )
        file_version_id = uuid4()
        return _StagedFile(
            draft_id=initial_file.draft_id,
            draft_file_id=draft_file.id,
            source_path=draft_file.storage_path,
            file_name=draft_file.file_name,
            size_bytes=draft_file.file_size_bytes,
            mime_type=draft_file.mime_type,
            content_hash=content_hash,
            file_id=file_id,
            file_version_id=file_version_id,
            version_number=version_number,
            storage_path=version_storage_path(
                org_id=organization_id,
                project_id=project_id,
                file_id=file_id,
                version_number=version_number,
                object_id=file_version_id,
                canonical_name=draft_file.file_name,
                file_type=draft_file.file_type,
            ),
            role=role,
            file_type=draft_file.file_type,
            classification=classification,
        )

    async def _draft_file(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        initial_file: InitialProjectFile,
        *,
        lock: bool = False,
        role: str = "model",
    ) -> ProjectDraftFile:
        """One file of the caller's current project draft, of the type its
        role takes: the model a STEP (R139), the drawing a PDF or an image,
        a related file any type."""
        draft = await self._files.current_draft(session, principal, lock=lock)
        if draft is None or draft.id != initial_file.draft_id:
            raise VersionedApiError(
                404, "RESOURCE_NOT_FOUND", "The project draft was not found."
            )
        statement = select(ProjectDraftFile).where(
            ProjectDraftFile.org_id == draft.org_id,
            ProjectDraftFile.draft_id == draft.id,
            ProjectDraftFile.id == initial_file.draft_file_id,
        )
        if lock:
            statement = statement.with_for_update()
        draft_file = (await session.execute(statement)).scalar_one_or_none()
        if draft_file is None:
            raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "The draft file was not found.")
        if role == "model" and (
            draft_file.file_type != "cad"
            or PurePosixPath(draft_file.file_name).suffix.lower() not in _STEP_SUFFIXES
        ):
            raise VersionedApiError(
                422, "VALIDATION_ERROR", "The assembly must be a STEP file."
            )
        if role == "drawing" and draft_file.file_type not in _DRAWING_TYPES:
            raise VersionedApiError(
                422, "VALIDATION_ERROR", "The drawing must be a PDF, PNG or JPG."
            )
        return draft_file

    async def _new_version(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        project: Project,
        file: ProjectFile,
        staged: _StagedFile,
    ) -> FileVersion:
        """The copied draft file's version on its project file, the draft file
        checked again under its lock."""

        await self._draft_file(
            session,
            principal,
            InitialProjectFile(draft_id=staged.draft_id, draft_file_id=staged.draft_file_id),
            lock=True,
            role=staged.role,
        )
        version = FileVersion(
            id=staged.file_version_id,
            org_id=project.org_id,
            file_id=file.id,
            version_number=staged.version_number,
            storage_path=staged.storage_path,
            file_size_bytes=staged.size_bytes,
            mime_type=staged.mime_type,
            content_hash=staged.content_hash,
            uploaded_by=principal.user_id,
            change_summary="Initial upload",
            metadata_json={},
            cad_metadata_form={},
        )
        session.add(version)
        await session.flush()
        file.current_version_id = version.id
        await session.flush()
        await defer_file_uploaded(
            session,
            org_id=project.org_id,
            actor_user_id=principal.user_id,
            project_id=project.id,
            file_name=staged.file_name,
            version_number=staged.version_number,
            size_bytes=staged.size_bytes,
            source="new_project",  # the wizard and an import (refine-product-analytics D6)
        )
        return version

    async def _queue_import(
        self, session: AsyncSession, principal: InteractiveUserPrincipal, version: FileVersion
    ) -> None:
        identity = uuid5(NAMESPACE_URL, f"kyumi:project-import:{version.id}")
        await self._processing.enqueue_in_session(
            session,
            principal,
            file_version_id=version.id,
            idempotency_key=str(identity),
            operation_id=identity,
        )

    async def _consume_draft(
        self, session: AsyncSession, principal: InteractiveUserPrincipal, draft_id: UUID
    ) -> None:
        """The draft is consumed: its rows go and its objects are queued for
        cleanup, as every draft deletion does."""

        draft = await self._files.current_draft(session, principal, lock=True)
        if draft is not None and draft.id == draft_id:
            await self._files.delete_draft(session, principal, draft)

    async def _import_version(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        project: Project,
        file: ProjectFile,
        staged: _StagedFile,
        *,
        root: Part,
    ) -> None:
        """Replace file: the copied STEP becomes the master's first-revision
        model and is queued. Only the model changes; a drawing the project was
        created with stays beside it (batch 03, 03h), and its related rows
        move to the new check-in with it."""

        version = await self._new_version(session, principal, project, file, staged)
        await set_revision_one_files(
            session,
            organization_id=project.org_id,
            project_id=project.id,
            part=root,
            files=(
                RevisionOneFile(file_id=file.id, file_version_id=version.id, role="model"),
                *await self._kept_drawings(session, project, root),
            ),
            actor_user_id=principal.user_id,
        )
        await self._queue_import(session, principal, version)
        await self._consume_draft(session, principal, staged.draft_id)

    @staticmethod
    async def _kept_drawings(
        session: AsyncSession, project: Project, root: Part
    ) -> tuple[RevisionOneFile, ...]:
        """The master's first-revision drawing, which Replace file and Add
        later keep: they touch only the model (batch 03, 03h)."""

        held = await revision_one_files(session, organization_id=project.org_id, part=root)
        return tuple(
            RevisionOneFile(
                file_id=item["file_id"],
                file_version_id=item["file_version_id"],
                role="drawing",
            )
            for item in held["files"]
            if item["slot"] == "drawing"
        )

    async def _root(self, session: AsyncSession, project: Project, *, lock: bool = True) -> Part:
        statement = (
            select(Part)
            .join(
                ProjectProductRoot,
                (ProjectProductRoot.org_id == Part.org_id)
                & (ProjectProductRoot.root_part_id == Part.id),
            )
            .where(
                ProjectProductRoot.org_id == project.org_id,
                ProjectProductRoot.project_id == project.id,
            )
        )
        if lock:
            statement = statement.with_for_update(of=Part)
        root = (await session.execute(statement)).scalar_one_or_none()
        if root is None:
            raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "Project not found.")
        return root

    @staticmethod
    async def _model_file(
        session: AsyncSession, root: Part, *, lock: bool = False
    ) -> ProjectFile | None:
        statement = (
            select(ProjectFile)
            .join(
                PartMember,
                (PartMember.org_id == ProjectFile.org_id) & (PartMember.file_id == ProjectFile.id),
            )
            .where(
                PartMember.org_id == root.org_id,
                PartMember.part_id == root.id,
                PartMember.role == "model",
            )
            .order_by(ProjectFile.id)
            .limit(1)
        )
        if lock:
            statement = statement.with_for_update(of=ProjectFile)
        return (await session.execute(statement)).scalar_one_or_none()

    @staticmethod
    async def _next_version_number(session: AsyncSession, file: ProjectFile) -> int:
        highest = (
            await session.execute(
                select(func.max(FileVersion.version_number)).where(
                    FileVersion.org_id == file.org_id, FileVersion.file_id == file.id
                )
            )
        ).scalar_one_or_none()
        return (highest or 0) + 1

    @staticmethod
    async def _append_status_event(
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        project: Project,
        *,
        dedupe: str,
    ) -> None:
        # Every list shows the project, so every list refetches (principle 15).
        await session.execute(
            _APPEND_PROJECT_STATUS_EVENT,
            {
                "dedupe_key": dedupe,
                "project_id": project.id,
                "org_id": project.org_id,
                "actor_user_id": principal.user_id,
                "operation_id": uuid4(),
            },
        )
