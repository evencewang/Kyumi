from __future__ import annotations

from pathlib import PurePosixPath

import asyncio
import hashlib
import json
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, Mapping, Sequence
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.config import Settings
from app.core.constants import (
    ASSEMBLY_STEP_SUFFIXES,
    PROCESSING_ARTIFACTS_BUCKET,
    JobStatus,
)
from app.core.observability import OperationalLogger
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.repositories.organization_project import OrganizationProjectRepository
from app.repositories.files import FileRepository
from app.repositories.versions import VersionRepository
from app.schemas.api import ArtifactMetadata, JobStatusResponse
from app.schemas.drawing_thumbnail import (
    DrawingThumbnailLinkV1,
    DrawingThumbnailReadV1,
    DrawingThumbnailStatus,
)
from app.schemas.processing import (
    ProcessingAllProjectsSummaryV1,
    ProcessingArtifactAccessV1,
    ProcessingArtifactMetadataV1,
    ProcessingFileVersionStatusesV1,
    ProcessingFileVersionStatusV1,
    ProcessingJobAcceptedV1,
    ProcessingJobSummaryV1,
    ProcessingJobV1,
    ProcessingProjectSummaryV1,
)
from app.services.supabase_storage import SupabaseStorageService
from app.services.snapshot_access import authorize_snapshot_file
from app.repositories.guest_node_scope import guest_scope
from app.services.guest_content_scope import require_guest_file_version, scope_file_version_policy
from app.services.content_urls import content_url_ttl, verify_content_url_lifetime


if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from app.services.cad_bundle_runtime import CadBundleScheduler
    from app.services.model_structure_runtime import ModelStructureScheduler


logger = OperationalLogger(__name__)

_RESOLVE_SOURCE = text(
    """
    select version.id as file_version_id,
           version.org_id,
           version.file_id,
           file.project_id,
           file.quick_review_item_id,
           file.file_type,
           version.storage_path
    from public.file_versions as version
    join public.files as file
      on file.org_id = version.org_id and file.id = version.file_id
    where version.id = cast(:file_version_id as uuid)
    """
)
_RESOLVE_JOB_SCOPE = text(
    """
    select job.id as job_id,
           job.file_version_id,
           job.project_id,
           version.file_id
    from public.processing_jobs as job
    join public.file_versions as version
      on version.id = job.file_version_id
    where job.id = cast(:job_id as uuid)
    """
)
_RESOLVE_ARTIFACT_SCOPE = text(
    """
    select artifact.id as artifact_id,
           artifact.file_version_id,
           artifact.project_id,
           artifact.storage_path,
           version.file_id
    from public.processing_artifacts as artifact
    join public.file_versions as version
      on version.id = artifact.file_version_id
    where artifact.id = cast(:artifact_id as uuid)
    """
)
_LOCK_IDEMPOTENCY_KEY = text(
    "select pg_advisory_xact_lock(hashtextextended(:lock_key, 0))"
)
_READ_REQUEST_RECEIPT = text(
    """
    select request_fingerprint, operation_id, job_id
    from public.processing_job_requests
    where requested_by_user_id = cast(:user_id as uuid)
      and idempotency_key = :idempotency_key
    """
)
_READ_ACTIVE_JOB = text(
    """
    select *
    from public.processing_jobs
    where file_version_id = cast(:file_version_id as uuid)
      and status in ('queued', 'processing')
    order by created_at desc
    limit 1
    """
)
_INSERT_JOB = text(
    """
    insert into public.processing_jobs (
      org_id,
      project_id,
      quick_review_item_id,
      input_manifest,
      input_manifest_hash,
      file_version_id,
      status,
      operation_id,
      idempotency_key,
      request_fingerprint,
      requested_by_user_id
    ) values (
      cast(:org_id as uuid),
      cast(:project_id as uuid),
      cast(:quick_review_item_id as uuid),
      cast(:input_manifest as jsonb),
      :input_manifest_hash,
      cast(:file_version_id as uuid),
      'queued',
      cast(:operation_id as uuid),
      :idempotency_key,
      :request_fingerprint,
      cast(:user_id as uuid)
    )
    on conflict (file_version_id)
      where status in ('queued', 'processing')
    do nothing
    returning *
    """
)
_INSERT_REQUEST_RECEIPT = text(
    """
    insert into public.processing_job_requests (
      org_id,
      project_id,
      quick_review_item_id,
      requested_by_user_id,
      idempotency_key,
      request_fingerprint,
      operation_id,
      file_version_id,
      job_id
    ) values (
      cast(:org_id as uuid),
      cast(:project_id as uuid),
      cast(:quick_review_item_id as uuid),
      cast(:user_id as uuid),
      :idempotency_key,
      :request_fingerprint,
      cast(:operation_id as uuid),
      cast(:file_version_id as uuid),
      cast(:job_id as uuid)
    )
    """
)
_READ_JOB = text(
    "select * from public.processing_jobs where id = cast(:job_id as uuid)"
)
_READ_ARTIFACTS_FOR_JOB = text(
    """
    select *
    from public.processing_artifacts
    where file_version_id = cast(:file_version_id as uuid)
      and produced_by_job_id = cast(:job_id as uuid)
    order by kind, created_at
    """
)
_READ_ARTIFACTS_FOR_VERSION = text(
    """
    select *
    from public.processing_artifacts
    where file_version_id = cast(:file_version_id as uuid)
    order by kind, created_at
    """
)
# The drawing thumbnail read (cad-lab-port-v2 3.8d): the version's `thumbnail` artifact (one per
# version, `on conflict (file_version_id, kind)`) and the status of its latest processing job.
_READ_THUMBNAIL_ARTIFACT = text(
    """
    select storage_path, size_bytes
    from public.processing_artifacts
    where file_version_id = cast(:file_version_id as uuid)
      and kind = 'thumbnail'
    """
)
_READ_LATEST_JOB_STATUS = text(
    """
    select status
    from public.processing_jobs
    where file_version_id = cast(:file_version_id as uuid)
    order by created_at desc
    limit 1
    """
)
# What the drawing slot takes (`drafts.py` slot_mismatch: "a PDF or image"); the flat processing
# job renders both through the same document path.
DRAWING_FILE_TYPES = frozenset({"pdf", "image"})


def decide_drawing_thumbnail(
    artifact: Mapping[str, Any] | None, job_status: str | None, *, supported: bool
) -> DrawingThumbnailStatus:
    """The drawing thumbnail read's status (3.8d), the bundle read's rules applied to a drawing.
    A thumbnail artifact is served whatever the latest job is doing (a reprocess keeps the
    previous picture up, R2-12A, CC88). Without one: a finished job reads `ready` with no picture,
    as a ready bundle without a thumbnail does (the render was skipped: an encrypted PDF, a page
    the renderer cannot draw, an image too large, or a file processed before 3.8d); the latest job's
    failure reads `failed`; queued, running or never started reads `preparing`. The read never
    queues processing: the app's upload kickoff and its Retry do (R166)."""
    if not supported:
        return "unsupported"
    if artifact is not None:
        return "ready"
    if job_status == JobStatus.READY:
        return "ready"
    if job_status == JobStatus.FAILED:
        return "failed"
    return "preparing"


_READ_FILE_VERSION_STATUSES = text(
    """
    with requested(file_version_id) as (
      select unnest(cast(:file_version_ids as uuid[]))
    )
    select
      requested.file_version_id,
      latest.id as job_id,
      case
        when latest.status in ('queued', 'processing') then latest.status
        when exists (
          select 1
          from public.processing_artifacts artifact
          where artifact.file_version_id = requested.file_version_id
        ) then 'ready'::public.processing_job_status
        else latest.status
      end as status,
      latest.updated_at
    from requested
    join public.file_versions version
      on version.id = requested.file_version_id
    join public.files file
      on file.org_id = version.org_id and file.id = version.file_id
    left join lateral (
      select job.id, job.status, job.updated_at
      from public.processing_jobs job
      where job.file_version_id = requested.file_version_id
      order by job.created_at desc
      limit 1
    ) latest on true
    where file.project_id = cast(:project_id as uuid)
    order by requested.file_version_id
    """
)
async def file_version_statuses(
    session: AsyncSession,
    *,
    project_id: UUID,
    file_version_ids: Sequence[UUID],
) -> list[Mapping[str, object]]:
    """Session-level loader sharing the read endpoint's exact readiness
    semantics for the given project-scoped file versions. Authorization
    stays with call sites; this only reads the same facts the
    file-version-statuses endpoint serves.
    """
    if not file_version_ids:
        return []
    scope = guest_scope(session)
    if scope is not None:
        project_scope = scope.for_project(project_id)
        for version_id in file_version_ids:
            require_guest_file_version(session, version_id)
            if project_scope.expiry(file_version_id=version_id) is None:
                raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.")
            session.info.setdefault("kyumi.guest_node_checks", []).append(
                (project_id, {"file_version_id": version_id}, "files.read")
            )
    return list(
        (
            (
                await session.execute(
                    _READ_FILE_VERSION_STATUSES,
                    {
                        "project_id": str(project_id),
                        "file_version_ids": [
                            str(value) for value in file_version_ids
                        ],
                    },
                )
            )
        ).mappings().all()
    )


_PROJECT_COUNTS = text(
    """
    select
      count(*) filter (where status in ('queued', 'processing')) as in_flight_count,
      count(*) filter (
        where status = 'failed'
          and updated_at >= clock_timestamp() - interval '30 minutes'
      ) as recent_failed_count
    from public.processing_jobs as job
    where job.project_id = cast(:project_id as uuid)
      and (
        job.status in ('queued', 'processing')
        or (
          job.status = 'failed'
          and job.updated_at >= clock_timestamp() - interval '30 minutes'
        )
      )
    """
)
_PROJECT_RECENT_JOBS = text(
    """
    select id, file_version_id, status, updated_at
    from public.processing_jobs as job
    where job.project_id = cast(:project_id as uuid)
      and (
        job.status in ('queued', 'processing')
        or (
          job.status = 'failed'
          and job.updated_at >= clock_timestamp() - interval '30 minutes'
        )
      )
    order by job.updated_at desc, job.id
    limit 50
    """
)
_ALL_PROJECT_COUNTS = text(
    """
    select
      job.project_id,
      count(*) filter (where status in ('queued', 'processing')) as in_flight_count,
      count(*) filter (
        where status = 'failed'
          and updated_at >= clock_timestamp() - interval '30 minutes'
      ) as recent_failed_count
    from public.processing_jobs as job
    where job.project_id = any(cast(:project_ids as uuid[]))
      and (
        job.status in ('queued', 'processing')
        or (
          job.status = 'failed'
          and job.updated_at >= clock_timestamp() - interval '30 minutes'
        )
      )
    group by job.project_id
    order by job.project_id
    limit 100
    """
)


@dataclass(frozen=True)
class ProcessingSource:
    file_version_id: UUID
    org_id: UUID
    file_id: UUID
    project_id: UUID | None
    storage_path: str
    quick_review_item_id: UUID | None = None


class DurableProcessingService:
    def __init__(
        self,
        database: RuntimeDatabase,
        settings: Settings,
        storage_service: SupabaseStorageService,
        assembly_service: ModelStructureScheduler | None = None,
        *,
        organization_projects: OrganizationProjectRepository | None = None,
        files: FileRepository | None = None,
        versions: VersionRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
        cad_bundle_scheduler: CadBundleScheduler | None = None,
        notify_worker: Callable[[], None] | None = None,
    ) -> None:
        self._database = database
        self._settings = settings
        self._storage_service = storage_service
        self._model_structure_service = assembly_service
        self._cad_bundle_scheduler = cad_bundle_scheduler
        # Wakes this process's processing worker (DurableProcessingWorker.notify).
        self._notify_worker = notify_worker
        self._organization_projects = (
            organization_projects or OrganizationProjectRepository()
        )
        self._files = files or FileRepository(self._organization_projects)
        self._versions = versions or VersionRepository()
        self._authorizer = authorizer or TransactionPolicyAuthorizer()

    async def enqueue(
        self,
        principal: InteractiveUserPrincipal,
        *,
        file_version_id: UUID,
        idempotency_key: str,
        operation_id: UUID,
    ) -> ProcessingJobAcceptedV1:
        if not idempotency_key or len(idempotency_key) > 128:
            raise VersionedApiError(
                400,
                "invalid_idempotency_key",
                "Idempotency-Key must contain between 1 and 128 characters.",
            )

        try:
            async with principal_transaction(self._database, principal) as session:
                source = await self._resolve_source(session, file_version_id)
                await self._authorize_file(
                    session,
                    principal,
                    file_id=source.file_id,
                    permission="files.write",
                )
                await activate_app_request_executor(session)
                result, replayed = await self._enqueue_source(
                    session,
                    principal,
                    source=source,
                    idempotency_key=idempotency_key,
                    operation_id=operation_id,
                )
        except VersionedApiError:
            raise
        except RuntimeDatabaseError as error:
            raise _processing_unavailable() from error
        except DBAPIError as error:
            raise VersionedApiError(
                500,
                "internal_error",
                "The processing job could not be created.",
            ) from error

        # After the commit, so the worker sees the row; a replay wakes it too (harmless).
        self.wake_worker()
        logger.info(
            "Processing request accepted.",
            event="domain.processing_accepted",
            organization_id=str(source.org_id),
            project_id=str(source.project_id),
            file_version_id=str(file_version_id),
            job_id=str(result.job_id),
            operation_id=str(result.operation_id),
            outcome="replayed" if replayed else "accepted",
        )
        return result

    def wake_worker(self) -> None:
        """Wake the processing worker in this process, so it claims a job that just committed
        without waiting for its poll (the poll stays the fallback). Call only after commit."""
        if self._notify_worker is not None:
            self._notify_worker()

    async def enqueue_in_session(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        *,
        file_version_id: UUID,
        idempotency_key: str,
        operation_id: UUID,
    ) -> ProcessingJobAcceptedV1:
        """Queue a file version inside the caller's transaction.

        The caller has authorized its own command and activated the request
        executor; the job then commits with whatever created the version, so a
        project born importing always has its processing queued.
        """
        source = await self._resolve_source(session, file_version_id)
        result, _replayed = await self._enqueue_source(
            session,
            principal,
            source=source,
            idempotency_key=idempotency_key,
            operation_id=operation_id,
        )
        return result

    async def _enqueue_source(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        *,
        source: ProcessingSource,
        idempotency_key: str,
        operation_id: UUID,
    ) -> tuple[ProcessingJobAcceptedV1, bool]:
        request_fingerprint = _request_fingerprint(source.file_version_id)
        await session.execute(
            _LOCK_IDEMPOTENCY_KEY,
            {"lock_key": f"{principal.user_id}:{idempotency_key}"},
        )
        if is_bundle_source(source):
            # cad-lab-port-v2 card 3.5 (28.1A, R3-1A): a project STEP file version is converted by the
            # CAD bundle worker alone; no flat job (display and proxy GLBs) is created for it. The
            # model-structure compatibility intent stays as it was. The bundle row is the accepted job.
            await self._schedule_model_structure_compatibility(
                principal, source, operation_id=operation_id, session=session,
            )
            return await self._accept_bundle(principal, source, operation_id=operation_id, session=session)
        params = {
            "org_id": str(source.org_id),
            "project_id": str(source.project_id) if source.project_id else None,
            "quick_review_item_id": str(source.quick_review_item_id) if source.quick_review_item_id else None,
            **source_manifest(source, "processing.input.v1"),
            "user_id": str(principal.user_id),
            "idempotency_key": idempotency_key,
            "request_fingerprint": request_fingerprint,
            "operation_id": str(operation_id),
            "file_version_id": str(source.file_version_id),
        }
        receipt = (
            (await session.execute(_READ_REQUEST_RECEIPT, params))
            .mappings()
            .one_or_none()
        )
        if receipt is not None:
            if receipt["request_fingerprint"] != request_fingerprint:
                raise VersionedApiError(
                    409,
                    "idempotency_conflict",
                    "This Idempotency-Key was already used for another request.",
                )
            job = (
                (
                    await session.execute(
                        _READ_JOB,
                        {"job_id": str(receipt["job_id"])},
                    )
                )
                .mappings()
                .one()
            )
            receipt_operation_id = UUID(str(receipt["operation_id"]))
            await self._schedule_model_structure_compatibility(
                principal,
                source,
                operation_id=receipt_operation_id,
                session=session,
            )
            return _accepted_job(job, operation_id=receipt_operation_id), True

        job = (
            (await session.execute(_READ_ACTIVE_JOB, params))
            .mappings()
            .one_or_none()
        )
        if job is None:
            job = (
                (await session.execute(_INSERT_JOB, params))
                .mappings()
                .one_or_none()
            )
        if job is None:
            job = (
                (await session.execute(_READ_ACTIVE_JOB, params))
                .mappings()
                .one()
            )

        await session.execute(
            _INSERT_REQUEST_RECEIPT,
            {**params, "job_id": str(job["id"])},
        )
        await self._schedule_model_structure_compatibility(
            principal,
            source,
            operation_id=operation_id,
            session=session,
        )
        return _accepted_job(job, operation_id=operation_id), False

    async def get_job(
        self,
        principal: InteractiveUserPrincipal,
        *,
        job_id: UUID,
    ) -> ProcessingJobV1:
        job, artifacts = await self._read_job_rows(principal, job_id=job_id)
        return _job_detail(job, artifacts)

    async def get_job_compatibility(
        self,
        principal: InteractiveUserPrincipal,
        *,
        job_id: UUID,
    ) -> JobStatusResponse:
        job, artifacts = await self._read_job_rows(principal, job_id=job_id)
        mapped_artifacts: list[ArtifactMetadata] = []
        for artifact in artifacts:
            storage_path = str(artifact["storage_path"])
            access = await self.access_artifact(principal, artifact_id=UUID(str(artifact["id"])))
            signed_url = access.signed_url
            mapped_artifacts.append(
                ArtifactMetadata(
                    artifact_id=str(artifact["id"]),
                    file_version_id=str(artifact["file_version_id"]),
                    kind=artifact["kind"],
                    format=artifact["format"],
                    storage_path=storage_path,
                    artifact_url=signed_url,
                    size_bytes=int(artifact["size_bytes"]),
                    created_at=artifact["created_at"],
                    produced_by_job_id=(
                        str(artifact["produced_by_job_id"])
                        if artifact["produced_by_job_id"] is not None
                        else None
                    ),
                )
            )
        return JobStatusResponse(
            job_id=str(job["id"]),
            file_version_id=str(job["file_version_id"]),
            status=job["status"],
            created_at=job["created_at"],
            updated_at=job["updated_at"],
            started_at=job["started_at"],
            completed_at=job["completed_at"],
            artifacts=mapped_artifacts,
            error_code=job["error_code"],
            error_message=job["error_message"],
        )

    async def file_version_statuses(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        file_version_ids: list[UUID],
    ) -> ProcessingFileVersionStatusesV1:
        if not file_version_ids or len(file_version_ids) > 100:
            raise VersionedApiError(
                400,
                "invalid_request",
                "Request between 1 and 100 file-version statuses.",
            )
        async with principal_transaction(self._database, principal) as session:
            if guest_scope(session) is not None:
                for version_id in file_version_ids:
                    policy = await self._organization_projects.load_project_policy(
                        session, principal, project_id, "files.read",
                        guest_scope={"file_version_id": version_id},
                    )
                    require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
            else:
                await self._authorize(
                    session,
                    principal,
                    project_id=project_id,
                    permissions=("files.read",),
                )
            rows = await file_version_statuses(
                session, project_id=project_id, file_version_ids=file_version_ids
            )
        return ProcessingFileVersionStatusesV1(
            project_id=project_id,
            statuses=[
                ProcessingFileVersionStatusV1(
                    file_version_id=row["file_version_id"],
                    job_id=row["job_id"],
                    status=row["status"],
                    updated_at=row["updated_at"],
                )
                for row in rows
            ],
        )

    async def project_summary(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
    ) -> ProcessingProjectSummaryV1:
        async with principal_transaction(self._database, principal) as session:
            await self._authorize(
                session,
                principal,
                project_id=project_id,
                permissions=("files.read",),
            )
            counts = (
                (
                    await session.execute(
                        _PROJECT_COUNTS, {"project_id": str(project_id)}
                    )
                )
                .mappings()
                .one()
            )
            rows = (
                (
                    await session.execute(
                        _PROJECT_RECENT_JOBS,
                        {"project_id": str(project_id)},
                    )
                )
                .mappings()
                .all()
            )
        return _project_summary(project_id, counts, rows)

    async def all_project_summaries(
        self,
        principal: InteractiveUserPrincipal,
    ) -> ProcessingAllProjectsSummaryV1:
        async with principal_transaction(self._database, principal) as session:
            if session.info.get("kyumi.project_guest"):
                return ProcessingAllProjectsSummaryV1(projects=[])
            projects = (
                await session.execute(
                    self._organization_projects.visible_projects_statement(principal)
                )
            ).scalars().all()
            project_ids = [str(project.id) for project in projects]
            rows = (
                (
                    await session.execute(
                        _ALL_PROJECT_COUNTS,
                        {"project_ids": project_ids},
                    )
                )
                .mappings()
                .all()
                if project_ids
                else []
            )
        return ProcessingAllProjectsSummaryV1(
            projects=[
                _project_summary(UUID(str(row["project_id"])), row, [])
                for row in rows
                if row["project_id"] is not None
            ]
        )

    async def list_artifacts(
        self,
        principal: InteractiveUserPrincipal,
        *,
        file_version_id: UUID,
    ) -> list[ProcessingArtifactMetadataV1]:
        try:
            async with principal_transaction(self._database, principal) as session:
                source = await self._resolve_source(session, file_version_id)
                await self._authorize_file(session, principal, file_id=source.file_id,
                    file_version_id=file_version_id, permission="files.read")
                rows = (
                    (
                        await session.execute(
                            _READ_ARTIFACTS_FOR_VERSION,
                            {"file_version_id": str(file_version_id)},
                        )
                    )
                    .mappings()
                    .all()
                )
        except RuntimeDatabaseError as error:
            raise _processing_unavailable() from error
        return [_artifact_metadata(row) for row in rows]

    async def access_artifact(
        self,
        principal: InteractiveUserPrincipal,
        *,
        artifact_id: UUID,
    ) -> ProcessingArtifactAccessV1:
        async with principal_transaction(self._database, principal) as session:
            scope = (
                (
                    await session.execute(
                        _RESOLVE_ARTIFACT_SCOPE,
                        {"artifact_id": str(artifact_id)},
                    )
                )
                .mappings()
                .one_or_none()
            )
            if scope is None:
                raise VersionedApiError(
                    404,
                    "RESOURCE_NOT_FOUND",
                    "The requested resource was not found.",
                )
            policy = await self._authorize_file(
                session,
                principal,
                file_id=UUID(str(scope["file_id"])),
                file_version_id=UUID(str(scope["file_version_id"])),
                permission="files.read",
            )
            storage_path = str(scope["storage_path"])

        expires_in = content_url_ttl(policy, self._settings.processing_artifact_url_seconds)
        expires_at = datetime.now(UTC) + timedelta(seconds=expires_in)
        try:
            signed_url = self._storage_service.create_signed_url(
                PROCESSING_ARTIFACTS_BUCKET,
                storage_path,
                expires_in=expires_in,
            )
        except Exception as error:
            raise _processing_unavailable() from error
        verify_content_url_lifetime(policy, expires_in)
        return ProcessingArtifactAccessV1(
            artifact_id=artifact_id,
            signed_url=signed_url,
            expires_at=expires_at,
        )

    async def read_drawing_thumbnail(
        self,
        principal: InteractiveUserPrincipal,
        *,
        file_version_id: UUID,
    ) -> DrawingThumbnailReadV1:
        """GET /v1/files/{fv}/drawing-thumbnail (cad-lab-port-v2 3.8d, 58.15 A): a drawing file
        version's thumbnail as the bundle read serves a model's, one signed link per read, under
        the same per-file `files.read` check as the artifact list (a file-scoped collaborator sees
        only the files the download route allows). A file that is not a PDF or an image answers
        `unsupported` (a STEP's picture is the bundle read's; `other` is never processed, R336)."""
        try:
            async with principal_transaction(self._database, principal) as session:
                require_guest_file_version(session, file_version_id)
                row = (
                    (
                        await session.execute(
                            _RESOLVE_SOURCE,
                            {"file_version_id": str(file_version_id)},
                        )
                    )
                    .mappings()
                    .one_or_none()
                )
                if row is None:
                    raise VersionedApiError(
                        404,
                        "RESOURCE_NOT_FOUND",
                        "The requested resource was not found.",
                    )
                policy = await self._authorize_file(
                    session,
                    principal,
                    file_id=UUID(str(row["file_id"])),
                    file_version_id=file_version_id,
                    permission="files.read",
                )
                supported = str(row.get("file_type")) in DRAWING_FILE_TYPES
                artifact: Mapping[str, Any] | None = None
                job_status: str | None = None
                if supported:
                    params = {"file_version_id": str(file_version_id)}
                    artifact = (
                        (await session.execute(_READ_THUMBNAIL_ARTIFACT, params))
                        .mappings()
                        .one_or_none()
                    )
                    latest = (
                        (await session.execute(_READ_LATEST_JOB_STATUS, params))
                        .mappings()
                        .one_or_none()
                    )
                    job_status = str(latest["status"]) if latest is not None else None
        except VersionedApiError:
            raise
        except RuntimeDatabaseError as error:
            raise _processing_unavailable() from error

        status = decide_drawing_thumbnail(artifact, job_status, supported=supported)
        thumbnail: DrawingThumbnailLinkV1 | None = None
        if status == "ready" and artifact is not None:
            expires_in = content_url_ttl(policy, self._settings.processing_artifact_url_seconds)
            try:
                url = await asyncio.to_thread(
                    self._storage_service.create_signed_url,
                    PROCESSING_ARTIFACTS_BUCKET,
                    str(artifact["storage_path"]),
                    expires_in=expires_in,
                )
            except Exception as error:
                raise _processing_unavailable() from error
            verify_content_url_lifetime(policy, expires_in)
            thumbnail = DrawingThumbnailLinkV1(url=url, byteLength=int(artifact.get("size_bytes") or 0))
        return DrawingThumbnailReadV1(fileVersionId=file_version_id, status=status, thumbnail=thumbnail)

    async def list_snapshot_artifacts(
        self,
        principal: InteractiveUserPrincipal,
        *,
        part_id: UUID,
        checkin_id: UUID,
        file_version_id: UUID,
    ) -> list[ProcessingArtifactMetadataV1]:
        async with principal_transaction(self._database, principal) as session:
            await authorize_snapshot_file(
                session,
                principal,
                part_id=part_id,
                checkin_id=checkin_id,
                file_version_id=file_version_id,
                action="files.read",
                versions=self._versions,
                files=self._files,
                authorizer=self._authorizer,
            )
            rows = (
                (
                    await session.execute(
                        _READ_ARTIFACTS_FOR_VERSION,
                        {"file_version_id": str(file_version_id)},
                    )
                )
                .mappings()
                .all()
            )
        return [_artifact_metadata(row) for row in rows]

    async def access_snapshot_artifact(
        self,
        principal: InteractiveUserPrincipal,
        *,
        part_id: UUID,
        checkin_id: UUID,
        artifact_id: UUID,
    ) -> ProcessingArtifactAccessV1:
        async with principal_transaction(self._database, principal) as session:
            scope = (
                (
                    await session.execute(
                        _RESOLVE_ARTIFACT_SCOPE,
                        {"artifact_id": str(artifact_id)},
                    )
                )
                .mappings()
                .one_or_none()
            )
            if scope is None:
                raise VersionedApiError(
                    404,
                    "processing_artifact_not_found",
                    "Processing artifact not found.",
                )
            target = await authorize_snapshot_file(
                session,
                principal,
                part_id=part_id,
                checkin_id=checkin_id,
                file_version_id=UUID(str(scope["file_version_id"])),
                action="files.read",
                versions=self._versions,
                files=self._files,
                authorizer=self._authorizer,
            )
            policy = await self._files.load_file_policy(session, principal, target.file.id,
                "files.read", include_deleted=True)
            policy = scope_file_version_policy(session, policy, UUID(str(scope["file_version_id"])), part_id=part_id)
            require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
            storage_path = str(scope["storage_path"])

        expires_in = content_url_ttl(policy, self._settings.processing_artifact_url_seconds)
        try:
            signed_url = self._storage_service.create_signed_url(
                PROCESSING_ARTIFACTS_BUCKET,
                storage_path,
                expires_in=expires_in,
            )
        except Exception as error:
            raise _processing_unavailable() from error
        verify_content_url_lifetime(policy, expires_in)
        return ProcessingArtifactAccessV1(
            artifact_id=artifact_id,
            signed_url=signed_url,
            expires_at=datetime.now(UTC) + timedelta(seconds=expires_in),
        )

    async def _authorized_source(
        self,
        principal: InteractiveUserPrincipal,
        *,
        file_version_id: UUID,
        permission: str,
    ) -> ProcessingSource:
        try:
            async with principal_transaction(self._database, principal) as session:
                source = await self._resolve_source(session, file_version_id)
                await self._authorize_file(
                    session,
                    principal,
                    file_id=source.file_id,
                    file_version_id=file_version_id,
                    permission=permission,
                )
                return source
        except RuntimeDatabaseError as error:
            raise _processing_unavailable() from error

    async def _read_job_rows(
        self,
        principal: InteractiveUserPrincipal,
        *,
        job_id: UUID,
    ) -> tuple[Mapping[str, Any], list[Mapping[str, Any]]]:
        try:
            async with principal_transaction(self._database, principal) as session:
                scope = (
                    (
                        await session.execute(
                            _RESOLVE_JOB_SCOPE,
                            {"job_id": str(job_id)},
                        )
                    )
                    .mappings()
                    .one_or_none()
                )
                if scope is None:
                    raise _job_not_found()
                # A job report names its file version and its artifacts, so
                # it is a file-scoped read even though the job row carries a
                # project id.
                await self._authorize_file(
                    session,
                    principal,
                    file_id=UUID(str(scope["file_id"])),
                    file_version_id=UUID(str(scope["file_version_id"])),
                    permission="files.read",
                )
                job = (
                    (await session.execute(_READ_JOB, {"job_id": str(job_id)}))
                    .mappings()
                    .one_or_none()
                )
                if job is None:
                    raise _job_not_found()
                artifacts: list[Mapping[str, Any]] = []
                if job["status"] == JobStatus.READY:
                    artifacts = list(
                        (
                            await session.execute(
                                _READ_ARTIFACTS_FOR_JOB,
                                {
                                    "file_version_id": str(job["file_version_id"]),
                                    "job_id": str(job_id),
                                },
                            )
                        )
                        .mappings()
                        .all()
                    )
                return job, artifacts
        except VersionedApiError:
            raise
        except RuntimeDatabaseError as error:
            raise _processing_unavailable() from error

    async def _resolve_source(
        self, session: Any, file_version_id: UUID
    ) -> ProcessingSource:
        require_guest_file_version(session, file_version_id)
        row = (
            (
                await session.execute(
                    _RESOLVE_SOURCE,
                    {"file_version_id": str(file_version_id)},
                )
            )
            .mappings()
            .one_or_none()
        )
        if row is None:
            raise VersionedApiError(
                404,
                "RESOURCE_NOT_FOUND",
                "The requested resource was not found.",
            )
        storage_path = row["storage_path"]
        if not isinstance(storage_path, str) or not storage_path.strip():
            raise VersionedApiError(
                409,
                "processing_source_unavailable",
                "The file version does not have a processable source.",
            )
        if str(row["file_type"]) == "other":
            # A file of type `other` is kept and handed back as it came
            # (R336): nothing here can read it, so no job is ever queued for
            # it rather than one queued to fail.
            raise VersionedApiError(
                409,
                "processing_source_unavailable",
                "This file type is not processed.",
            )
        return ProcessingSource(
            file_version_id=UUID(str(row["file_version_id"])),
            org_id=UUID(str(row["org_id"])),
            file_id=UUID(str(row["file_id"])),
            project_id=UUID(str(row["project_id"])) if row["project_id"] else None,
            storage_path=storage_path,
            quick_review_item_id=(UUID(str(row["quick_review_item_id"]))
                                  if row.get("quick_review_item_id") else None),
        )

    async def _authorize_file(
        self,
        session: Any,
        principal: InteractiveUserPrincipal,
        *,
        file_id: UUID,
        permission: str,
        file_version_id: UUID | None = None,
    ) -> Any:
        """Authorize the file, not the project it happens to live in.

        An external collaborator can be scoped to individual files, and the
        policy engine applies `grant.resource_ids` only to a FILE-kind
        request. A project-kind check therefore ignores file scope entirely
        — which turned this subsystem into a way around the download route:
        enumerate a version id, list its artifacts, sign one, receive bytes
        the caller was explicitly refused.
        """
        policy = await self._files.load_file_policy(
            session,
            principal,
            file_id,
            permission,
        )
        if file_version_id is not None:
            policy = scope_file_version_policy(session, policy, file_version_id)
        require_allowed(
            await self._authorizer.evaluate_in_transaction(
                session, policy.request
            )
        )
        return policy

    async def _authorize(
        self,
        session: Any,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        permissions: tuple[str, ...],
        any_of: bool = False,
    ) -> None:
        decisions = []
        for permission in permissions:
            policy = await self._organization_projects.load_project_policy(
                session,
                principal,
                project_id,
                permission,
            )
            decision = await self._authorizer.evaluate_in_transaction(
                session,
                policy.request,
            )
            decisions.append(decision)
            if any_of and decision.allowed:
                return
            if not any_of and not decision.allowed:
                break
        if not any_of and all(
            decision.allowed for decision in decisions
        ):
            return
        raise VersionedApiError(
            403,
            "processing_forbidden",
            "You do not have permission for this processing operation.",
        )

    async def _schedule_model_structure_compatibility(
        self,
        principal: InteractiveUserPrincipal,
        source: ProcessingSource,
        *,
        operation_id: UUID,
        session: AsyncSession,
    ) -> None:
        if self._model_structure_service is None or not self._settings.assembly_view_enabled:
            return
        await self._model_structure_service.enqueue(
            principal,
            file_version_id=source.file_version_id,
            storage_path=source.storage_path,
            operation_id=operation_id,
            session=session,
        )

    async def _accept_bundle(
        self,
        principal: InteractiveUserPrincipal,
        source: ProcessingSource,
        *,
        operation_id: UUID,
        session: AsyncSession,
    ) -> tuple[ProcessingJobAcceptedV1, bool]:
        """The CAD bundle job of a project STEP source, queued when missing, stale or failed, as the
        accepted processing job (its row id, its status as a job status). Without the bundle
        worker there is nothing that processes a STEP file: 409 processing_source_unavailable."""
        scheduler = self._cad_bundle_scheduler
        if scheduler is None or not scheduler.enabled:
            raise VersionedApiError(
                409,
                "processing_source_unavailable",
                "STEP files convert as CAD bundles, and the CAD bundle worker is not enabled.",
            )
        queued = await scheduler.enqueue_for_processing(session, source, requested_by=principal.user_id,
                                                        principal=principal)
        row = await scheduler.current_row(session, source.file_version_id)
        if row is None:
            raise VersionedApiError(
                409, "processing_source_unavailable", "The CAD bundle job could not be queued.",
            )
        if queued:
            scheduler.notify()
        return ProcessingJobAcceptedV1(
            job_id=row["id"],
            file_version_id=source.file_version_id,
            status=_BUNDLE_JOB_STATUS.get(str(row["status"]), "queued"),
            created_at=row.get("created_at") or datetime.now(UTC),
            operation_id=operation_id,
        ), not queued


# A bundle row's status as the processing job status the accepted answer carries
# (JobStatus values only: the accepted answer is validated against the enum).
_BUNDLE_JOB_STATUS = {
    "pending": JobStatus.QUEUED.value,
    "running": JobStatus.PROCESSING.value,
    "ready": JobStatus.READY.value,
    "failed": JobStatus.FAILED.value,
    "skipped_unsupported": JobStatus.FAILED.value,
}


def is_bundle_source(source: ProcessingSource) -> bool:
    """A project STEP file version (not a quick review's): converted as a CAD bundle, never as a
    flat GLB job (cad-lab-port-v2 D5, 3.5)."""
    return (source.project_id is not None and source.quick_review_item_id is None
            and PurePosixPath(source.storage_path).suffix.lower() in ASSEMBLY_STEP_SUFFIXES)


def source_manifest(source: ProcessingSource, manifest_version: str) -> dict[str, str]:
    """Freeze enqueue provenance; readers still authorize the current file owner."""
    manifest = json.dumps({
        "manifest_version": manifest_version,
        "organization_id": str(source.org_id),
        "project_id": str(source.project_id) if source.project_id else None,
        "quick_review_item_id": str(source.quick_review_item_id) if source.quick_review_item_id else None,
        "file_id": str(source.file_id),
        "file_version_id": str(source.file_version_id),
        "source_object": {"bucket": "drawings", "path": source.storage_path},
    }, sort_keys=True, separators=(",", ":"))
    return {"input_manifest": manifest, "input_manifest_hash": hashlib.sha256(manifest.encode()).hexdigest()}


def _request_fingerprint(file_version_id: UUID) -> str:
    body = json.dumps(
        {"file_version_id": str(file_version_id)},
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(body.encode("utf-8")).hexdigest()


def _accepted_job(
    row: Mapping[str, Any],
    *,
    operation_id: UUID,
) -> ProcessingJobAcceptedV1:
    return ProcessingJobAcceptedV1(
        job_id=row["id"],
        file_version_id=row["file_version_id"],
        status=row["status"],
        created_at=row["created_at"],
        operation_id=operation_id,
    )


def _job_detail(
    row: Mapping[str, Any],
    artifacts: list[Mapping[str, Any]],
) -> ProcessingJobV1:
    return ProcessingJobV1(
        job_id=row["id"],
        file_version_id=row["file_version_id"],
        status=row["status"],
        attempt_count=int(row["attempt_count"]),
        created_at=row["created_at"],
        updated_at=row["updated_at"],
        started_at=row["started_at"],
        completed_at=row["completed_at"],
        error_code=row["error_code"],
        error_message=row["error_message"],
        artifacts=[_artifact_metadata(artifact) for artifact in artifacts],
    )


def _artifact_metadata(row: Mapping[str, Any]) -> ProcessingArtifactMetadataV1:
    return ProcessingArtifactMetadataV1(
        artifact_id=row["id"],
        file_version_id=row["file_version_id"],
        kind=row["kind"],
        format=row["format"],
        size_bytes=int(row["size_bytes"]),
        created_at=row["created_at"],
        produced_by_job_id=row["produced_by_job_id"],
    )


def _project_summary(
    project_id: UUID,
    counts: Mapping[str, Any],
    rows: list[Mapping[str, Any]],
) -> ProcessingProjectSummaryV1:
    return ProcessingProjectSummaryV1(
        project_id=project_id,
        in_flight_count=int(counts["in_flight_count"] or 0),
        recent_failed_count=int(counts["recent_failed_count"] or 0),
        jobs=[
            ProcessingJobSummaryV1(
                job_id=row["id"],
                file_version_id=row["file_version_id"],
                status=row["status"],
                updated_at=row["updated_at"],
            )
            for row in rows
        ],
    )


def _job_not_found() -> VersionedApiError:
    return VersionedApiError(
        404,
        "RESOURCE_NOT_FOUND",
        "The requested resource was not found.",
    )


def _processing_unavailable() -> VersionedApiError:
    return VersionedApiError(
        503,
        "processing_unavailable",
        "Durable processing is temporarily unavailable.",
    )
