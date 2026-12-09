"""Actor-bound unpublished preparation; every provider call is outside a SQL transaction."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.core.runtime_database import RuntimeDatabase
from app.core.unit_of_work import activate_app_request_executor
from app.models.issue_uploads import (
    IssueUploadFile,
    IssueUploadOperation,
    IssueUploadStage,
)
from app.schemas.issue_uploads import (
    CreateIssueUploadStage,
    IssueUploadFileProjection,
    IssueUploadGrant,
    IssueUploadStageProjection,
    IssueUploadTarget,
    ReserveIssueUploadFile,
)
from app.services.collaboration_catalog import (
    RepositoryCollaborationService,
    _hash_payload,
)
from app.services.issue_upload_storage import IssueUploadStorage
from app.services.thread_attachments import AttachmentStorageError, _map_storage_failure


class IssueUploadStageService:
    # Retained-history limits; one cancellation receipt per stage has reserved room.
    ACTOR_STAGE_LIMIT = 1_000
    PROJECT_STAGE_LIMIT = 10_000
    ACTOR_OPERATION_LIMIT = 10_000
    PROJECT_OPERATION_LIMIT = 100_000

    def __init__(
        self,
        database: RuntimeDatabase,
        storage: IssueUploadStorage,
        *,
        generation_id: UUID | None,
        gateway_origin: str,
    ):
        self._collab = RepositoryCollaborationService(database)
        self._storage = storage
        self._generation_id = generation_id
        self._origin = gateway_origin.rstrip("/")

    def _enabled(self) -> None:
        if self._generation_id is None:
            raise VersionedApiError(
                503, "issue_upload_unavailable", "Upload preparation is unavailable."
            )

    @staticmethod
    def _storage_error(error):
        if error.status_code == 422:
            return VersionedApiError(
                422,
                "issue_upload_verification_failed",
                "The uploaded image does not match its reservation.",
                details={"reason": error.code},
            )
        return _map_storage_failure(error)

    async def _run(self, principal, operation):
        async def guarded(session):
            try:
                return await operation(session)
            except DBAPIError as error:
                message = str(getattr(error, "orig", "")).lower()
                if "upload provider generation unavailable" in message:
                    raise VersionedApiError(
                        503,
                        "issue_upload_unavailable",
                        "Upload preparation is unavailable.",
                    ) from error
                if (
                    "upload stage is not open" in message
                    or "upload key is terminal" in message
                ):
                    raise VersionedApiError(
                        409,
                        "issue_upload_terminal",
                        "This upload preparation is no longer open.",
                    ) from error
                raise

        return await self._collab._run(principal, guarded)

    async def _project(self, session, principal, project_id):
        await self._collab._authorize_project(
            session, principal, project_id, "threads.write"
        )
        await activate_app_request_executor(session)
        # Match the existing project-deletion kernel before mutable child locks.
        await self._collab._repository.advisory_lock(
            session, f"project-delete:{project_id}"
        )
        await self._collab._authorize_project(
            session, principal, project_id, "threads.write", lock=True
        )
        # Lock before stage/file mutation, also across different actors in the project.
        await self._collab._repository.advisory_lock(
            session, f"issue-upload-metadata:{principal.requested_org_id}:{project_id}"
        )

    async def _target(
        self, session, principal, project_id, target, *, release_node_id=None
    ):
        release = await self._collab._release(
            session,
            principal.requested_org_id,
            project_id=project_id,
            part_id=target.part_id,
            revision_number=target.revision_number,
            release_node_id=release_node_id,
        )
        _, _, kind = await self._collab._pin_file(
            session,
            principal,
            part_id=target.part_id,
            release=release,
            file_version_id=target.file_version_id,
            draft_id=target.draft_id,
            lock=True,
        )
        if kind != {"2d": "drawing", "3d": "model"}[target.dimension]:
            raise VersionedApiError(
                422,
                "validation_error",
                "The upload target dimension does not match its file.",
            )
        return release.id

    async def _load(self, session, principal, stage_id, *, lock=False):
        statement = select(IssueUploadStage).where(
            IssueUploadStage.id == stage_id,
            IssueUploadStage.org_id == principal.requested_org_id,
            IssueUploadStage.actor_id == principal.user_id,
        )
        if lock:
            statement = statement.with_for_update().execution_options(
                populate_existing=True
            )
        row = (await session.execute(statement)).scalar_one_or_none()
        if row is None:
            raise VersionedApiError(
                404, "resource_not_found", "Upload preparation not found."
            )
        return row

    async def _file(self, session, stage, file_id, *, lock=False):
        statement = select(IssueUploadFile).where(
            IssueUploadFile.org_id == stage.org_id,
            IssueUploadFile.stage_id == stage.id,
            IssueUploadFile.id == file_id,
        )
        if lock:
            statement = statement.with_for_update().execution_options(
                populate_existing=True
            )
        row = (await session.execute(statement)).scalar_one_or_none()
        if row is None:
            raise VersionedApiError(404, "resource_not_found", "Upload file not found.")
        return row

    async def _receipt(self, session, principal, operation_id, kind, fingerprint):
        await self._collab._repository.advisory_lock(
            session,
            f"issue-upload-operation:{principal.requested_org_id}:{principal.user_id}:{operation_id}",
        )
        row = (
            await session.execute(
                select(IssueUploadOperation).where(
                    IssueUploadOperation.org_id == principal.requested_org_id,
                    IssueUploadOperation.actor_id == principal.user_id,
                    IssueUploadOperation.operation_id == operation_id,
                )
            )
        ).scalar_one_or_none()
        if row is not None and (
            row.command_kind != kind or row.request_hash != fingerprint
        ):
            raise VersionedApiError(
                409,
                "idempotency_conflict",
                "The operation ID was used for different upload data.",
            )
        return row

    async def _metadata_admission(self, session, org_id, project_id, *, stage=False):
        counts = (
            (
                await session.execute(
                    text(
                        "select * from private.issue_upload_metadata_counts(:org,:project)"
                    ),
                    {"org": org_id, "project": project_id},
                )
            )
            .mappings()
            .one()
        )
        if (
            stage
            and (
                counts["actor_stages"] >= self.ACTOR_STAGE_LIMIT
                or counts["project_stages"] >= self.PROJECT_STAGE_LIMIT
            )
        ) or (
            not stage
            and (
                counts["actor_operations"] >= self.ACTOR_OPERATION_LIMIT
                or counts["project_operations"] >= self.PROJECT_OPERATION_LIMIT
            )
        ):
            raise VersionedApiError(
                409,
                "attachment_quota_exceeded",
                "The upload preparation metadata quota has been reached.",
            )

    async def _record(
        self,
        session,
        stage,
        operation_id,
        kind,
        fingerprint,
        file_id=None,
        *,
        completed=True,
    ):
        if kind == "stage.cancel":
            # At most one reserved cancellation receipt per bounded stage. Matching
            # operation replay already returned before reaching this allocation.
            previous = (
                await session.execute(
                    select(IssueUploadOperation.id).where(
                        IssueUploadOperation.org_id == stage.org_id,
                        IssueUploadOperation.stage_id == stage.id,
                        IssueUploadOperation.command_kind == "stage.cancel",
                    )
                )
            ).first()
            if previous:
                raise VersionedApiError(
                    409,
                    "issue_upload_terminal",
                    "This upload preparation has already been cancelled.",
                )
        else:
            await self._metadata_admission(session, stage.org_id, stage.project_id)
        session.add(
            IssueUploadOperation(
                id=uuid4(),
                org_id=stage.org_id,
                actor_id=stage.actor_id,
                operation_id=operation_id,
                command_kind=kind,
                request_hash=fingerprint,
                stage_id=stage.id,
                file_id=file_id,
                completed=completed,
            )
        )

    @staticmethod
    def _live(stage):
        if stage.state != "open" or stage.expires_at <= datetime.now(UTC):
            raise VersionedApiError(
                409,
                "issue_upload_terminal",
                "This upload preparation is no longer open.",
            )

    @staticmethod
    def _file_projection(row):
        return IssueUploadFileProjection(
            file_id=row.id,
            stage_id=row.stage_id,
            state=row.state,
            file_name=row.file_name,
            content_type=row.content_type,
            size_bytes=row.size_bytes,
            checksum_sha256=row.checksum_sha256,
            verified_sha256=row.verified_sha256,
            created_at=row.created_at,
            ready_at=row.ready_at,
        )

    async def _projection(self, session, stage):
        rows = (
            await session.execute(
                select(IssueUploadFile)
                .where(
                    IssueUploadFile.org_id == stage.org_id,
                    IssueUploadFile.stage_id == stage.id,
                )
                .order_by(IssueUploadFile.created_at, IssueUploadFile.id)
            )
        ).scalars()
        # Expiry is effective immediately, even before the separately operated expiry pass.
        state = (
            "expired"
            if stage.state == "open" and stage.expires_at <= datetime.now(UTC)
            else stage.state
        )
        return IssueUploadStageProjection(
            stage_id=stage.id,
            composer_id=stage.composer_id,
            target=stage.target,
            state=state,
            created_at=stage.created_at,
            expires_at=stage.expires_at,
            files=[self._file_projection(row) for row in rows],
        )

    async def create(
        self,
        principal: InteractiveUserPrincipal,
        *,
        project_id: UUID,
        operation_id: UUID,
        command: CreateIssueUploadStage,
    ):
        self._enabled()
        kind = "stage.create"
        fingerprint = _hash_payload(
            kind, project_id=project_id, payload=command.model_dump(mode="json")
        )

        async def operation(session):
            await self._project(session, principal, project_id)
            receipt = await self._receipt(
                session, principal, operation_id, kind, fingerprint
            )
            if receipt:
                return await self._projection(
                    session, await self._load(session, principal, receipt.stage_id)
                )
            await self._collab._repository.advisory_lock(
                session,
                f"issue-upload-composer:{principal.requested_org_id}:{principal.user_id}:{command.composer_id}",
            )
            existing = (
                await session.execute(
                    select(IssueUploadStage).where(
                        IssueUploadStage.org_id == principal.requested_org_id,
                        IssueUploadStage.actor_id == principal.user_id,
                        IssueUploadStage.composer_id == command.composer_id,
                    )
                )
            ).scalar_one_or_none()
            if existing:
                if (
                    existing.project_id != project_id
                    or existing.target != command.target.model_dump(mode="json")
                ):
                    raise VersionedApiError(
                        409,
                        "idempotency_conflict",
                        "Use a new composer for a different target.",
                    )
                await self._record(session, existing, operation_id, kind, fingerprint)
                await session.flush()
                return await self._projection(session, existing)
            await self._metadata_admission(
                session, principal.requested_org_id, project_id, stage=True
            )
            release_id = await self._target(
                session, principal, project_id, command.target
            )
            now = datetime.now(UTC)
            stage = IssueUploadStage(
                id=uuid4(),
                org_id=principal.requested_org_id,
                actor_id=principal.user_id,
                project_id=project_id,
                composer_id=command.composer_id,
                release_node_id=release_id,
                target=command.target.model_dump(mode="json"),
                created_at=now,
                expires_at=now + timedelta(hours=24),
            )
            session.add(stage)
            await session.flush()
            await self._record(session, stage, operation_id, kind, fingerprint)
            await session.flush()
            return await self._projection(session, stage)

        return await self._run(principal, operation)

    async def get(self, principal, *, stage_id):
        async def operation(session):
            stage = await self._load(session, principal, stage_id)
            await self._project(session, principal, stage.project_id)
            return await self._projection(session, stage)

        return await self._run(principal, operation)

    async def _assert_generation(self, session, file_id=None):
        await session.execute(
            text(
                "select private.issue_upload_assert_generation(:generation,:origin,:file)"
            ),
            {
                "generation": self._generation_id,
                "origin": self._origin,
                "file": file_id,
            },
        )

    async def _quota(self, session, stage, size, *, reservation=False):
        row = (
            (
                await session.execute(
                    text("select * from private.issue_upload_quota(:org,:project)"),
                    {"org": stage.org_id, "project": stage.project_id},
                )
            )
            .mappings()
            .one()
        )
        if (
            row["project_bytes"] + size > 5 * 1024**3
            or row["actor_bytes"] + size > 1024**3
        ):
            raise VersionedApiError(
                409,
                "attachment_quota_exceeded",
                "The attachment quota has been reached.",
            )
        if reservation and row["reservations"] >= 100:
            raise VersionedApiError(
                429,
                "attachment_rate_limited",
                "Too many attachment reservations were created.",
            )

    async def reserve(
        self, principal, *, stage_id, operation_id, command: ReserveIssueUploadFile
    ):
        self._enabled()
        kind = "stage.reserve"
        fingerprint = _hash_payload(
            kind, stage_id=stage_id, payload=command.model_dump(mode="json")
        )

        async def operation(session):
            stage = await self._load(session, principal, stage_id)
            await self._project(session, principal, stage.project_id)
            receipt = await self._receipt(
                session, principal, operation_id, kind, fingerprint
            )
            if receipt:
                row = await self._file(session, stage, receipt.file_id)
                return self._file_projection(row), False
            await self._target(
                session,
                principal,
                stage.project_id,
                IssueUploadTarget.model_validate(stage.target),
                release_node_id=stage.release_node_id,
            )
            await self._collab._repository.advisory_lock(
                session, f"thread-attachment-project:{stage.project_id}"
            )
            stage = await self._load(session, principal, stage_id, lock=True)
            self._live(stage)
            files = list(
                (
                    await session.execute(
                        select(IssueUploadFile).where(
                            IssueUploadFile.org_id == stage.org_id,
                            IssueUploadFile.stage_id == stage.id,
                        )
                    )
                ).scalars()
            )
            if (
                len(files) >= 10
                or sum(row.size_bytes for row in files) + command.size_bytes
                > 250 * 1024**2
            ):
                raise VersionedApiError(
                    409,
                    "attachment_quota_exceeded",
                    "The composer attachment quota has been reached.",
                )
            await self._quota(session, stage, command.size_bytes, reservation=True)
            await self._assert_generation(session)
            file_id = uuid4()
            row = IssueUploadFile(
                id=file_id,
                org_id=stage.org_id,
                actor_id=stage.actor_id,
                project_id=stage.project_id,
                stage_id=stage.id,
                allocation_generation_id=self._generation_id,
                allocation_gateway_origin=self._origin,
                ingress_key=f"{stage.org_id}/{stage.project_id}/_unpublished/ingress/{stage.id}/{file_id}",
                **command.model_dump(),
            )
            session.add(row)
            await session.flush()
            await self._record(session, stage, operation_id, kind, fingerprint, row.id)
            await session.flush()
            return self._file_projection(row), True

        row, newly_reserved = await self._run(principal, operation)
        if newly_reserved and row.state == "reserved":
            # The initial grant is separately authorized after the reservation commits.
            # Receipt replay returns identity only; the explicit renewal route issues fresh authority.
            return await self._grant(principal, stage_id=stage_id, file_id=row.file_id)
        return row

    async def renew(self, principal, *, stage_id, file_id, operation_id):
        self._enabled()
        kind = "stage.renew"
        fingerprint = _hash_payload(kind, stage_id=stage_id, file_id=file_id)

        async def operation(session):
            stage = await self._load(session, principal, stage_id)
            await self._project(session, principal, stage.project_id)
            receipt = await self._receipt(
                session, principal, operation_id, kind, fingerprint
            )
            row = await self._file(session, stage, file_id)
            if receipt is None:
                await self._record(
                    session, stage, operation_id, kind, fingerprint, file_id
                )
                await session.flush()
            return self._file_projection(row)

        row = await self._run(principal, operation)
        if row.state != "reserved":
            return row
        return await self._grant(principal, stage_id=stage_id, file_id=file_id)

    async def _prepare_attempt(self, principal, stage_id, file_id, kind):
        async def operation(session):
            stage = await self._load(session, principal, stage_id)
            await self._project(session, principal, stage.project_id)
            await self._target(
                session,
                principal,
                stage.project_id,
                IssueUploadTarget.model_validate(stage.target),
                release_node_id=stage.release_node_id,
            )
            await self._collab._repository.advisory_lock(
                session, f"thread-attachment-project:{stage.project_id}"
            )
            stage = await self._load(session, principal, stage_id, lock=True)
            self._live(stage)
            row = await self._file(session, stage, file_id, lock=True)
            if row.state != "reserved":
                return self._file_projection(row), None
            if kind == "write":
                await self._quota(session, stage, row.size_bytes)
            attempt = (
                await session.execute(
                    text(
                        "select private.issue_upload_begin_attempt(:file,:attempt,:generation,:origin,:kind)"
                    ),
                    {
                        "file": file_id,
                        "attempt": uuid4(),
                        "generation": self._generation_id,
                        "origin": self._origin,
                        "kind": kind,
                    },
                )
            ).scalar_one()
            return self._file_projection(row), attempt

        return await self._run(principal, operation)

    async def _finish(
        self, principal, stage_id, file_id, attempt, *, expiry=None, verified=None
    ):
        async def operation(session):
            stage = await self._load(session, principal, stage_id)
            await self._project(session, principal, stage.project_id)
            # Outcome remains pending if authorization was lost. It is still a cleanup liability.
            await self._target(
                session,
                principal,
                stage.project_id,
                IssueUploadTarget.model_validate(stage.target),
                release_node_id=stage.release_node_id,
            )
            await self._assert_generation(session, file_id)
            stage = await self._load(session, principal, stage_id, lock=True)
            self._live(stage)
            row = await self._file(session, stage, file_id, lock=True)
            await session.execute(
                text(
                    "select private.issue_upload_finish_attempt(:attempt,:result,:expiry)"
                ),
                {
                    "attempt": UUID(attempt["attempt_id"]),
                    "result": "succeeded" if verified else "issued",
                    "expiry": expiry,
                },
            )
            if row.state == "reserved" and verified:
                row.verified_key = attempt["object_key"]
                row.verified_attempt_id = UUID(attempt["attempt_id"])
                row.verified_sha256 = verified.checksum_sha256
                row.ready_at = datetime.now(UTC)
                row.state = "ready"
                await session.flush()
            elif row.state == "ready" and verified:
                # Another finalizer won. Its trigger already terminalized every other allocated key.
                pass
            elif row.state != "reserved":
                raise VersionedApiError(
                    409,
                    "issue_upload_terminal",
                    "This upload file no longer accepts a grant.",
                )
            return self._file_projection(row)

        return await self._run(principal, operation)

    async def _grant(self, principal, *, stage_id, file_id):
        row, attempt = await self._prepare_attempt(principal, stage_id, file_id, "sign")
        if attempt is None:
            return row
        try:
            grant = await self._storage.sign(
                attempt["object_key"], attempt["max_grant_seconds"]
            )
        except AttachmentStorageError as error:
            raise self._storage_error(error) from error
        result = await self._finish(
            principal, stage_id, file_id, attempt, expiry=grant.expires_at
        )
        return result.model_copy(
            update={
                "upload_grant": IssueUploadGrant(
                    signed_upload_url=grant.url,
                    expires_at=grant.expires_at,
                    required_headers=dict(grant.required_headers),
                )
            }
        )

    async def finalize(self, principal, *, stage_id, file_id, operation_id):
        self._enabled()
        kind = "stage.finalize"
        fingerprint = _hash_payload(kind, stage_id=stage_id, file_id=file_id)

        async def snapshot(session):
            stage = await self._load(session, principal, stage_id)
            await self._project(session, principal, stage.project_id)
            receipt = await self._receipt(
                session, principal, operation_id, kind, fingerprint
            )
            row = await self._file(session, stage, file_id)
            if (receipt is not None and receipt.completed) or row.state in (
                "ready",
                "adopted",
            ):
                if receipt is None:
                    await self._record(
                        session, stage, operation_id, kind, fingerprint, file_id
                    )
                    await session.flush()
                if receipt is not None:
                    receipt.completed = True
                    await session.flush()
                return self._file_projection(row), None
            await self._target(
                session,
                principal,
                stage.project_id,
                IssueUploadTarget.model_validate(stage.target),
                release_node_id=stage.release_node_id,
            )
            self._live(stage)
            if row.state != "reserved":
                raise VersionedApiError(
                    409,
                    "issue_upload_terminal",
                    "This upload file cannot be finalized.",
                )
            if receipt is None:
                await self._record(
                    session,
                    stage,
                    operation_id,
                    kind,
                    fingerprint,
                    file_id,
                    completed=False,
                )
                await session.flush()
            await self._assert_generation(session, file_id)
            return self._file_projection(row), row.ingress_key

        row, key = await self._run(principal, snapshot)
        if key is None:
            return row
        try:
            verified = await self._storage.verify(
                key,
                size_bytes=row.size_bytes,
                content_type=row.content_type,
                checksum_sha256=row.checksum_sha256,
            )
            try:
                current, attempt = await self._prepare_attempt(
                    principal, stage_id, file_id, "write"
                )
                if attempt is None:
                    pass
                else:
                    await self._storage.write(
                        attempt["object_key"], verified, row.content_type
                    )
                    await self._finish(
                        principal, stage_id, file_id, attempt, verified=verified
                    )
            finally:
                verified.close()
        except AttachmentStorageError as error:
            raise self._storage_error(error) from error

        # Commit the operation identity with final state reconciliation. Ready replay does no provider IO.
        async def receipt(session):
            stage = await self._load(session, principal, stage_id)
            await self._project(session, principal, stage.project_id)
            prior = await self._receipt(
                session, principal, operation_id, kind, fingerprint
            )
            if prior is None:
                await self._record(
                    session, stage, operation_id, kind, fingerprint, file_id
                )
            else:
                prior.completed = True
            await session.flush()
            return self._file_projection(await self._file(session, stage, file_id))

        return await self._run(principal, receipt)

    async def cancel(self, principal, *, stage_id, operation_id):
        kind = "stage.cancel"
        fingerprint = _hash_payload(kind, stage_id=stage_id)

        async def operation(session):
            stage = await self._load(session, principal, stage_id)
            await self._project(session, principal, stage.project_id)
            receipt = await self._receipt(
                session, principal, operation_id, kind, fingerprint
            )
            if receipt:
                return await self._projection(session, stage)
            stage = await self._load(session, principal, stage_id, lock=True)
            if stage.state == "adopted":
                raise VersionedApiError(
                    409,
                    "issue_upload_adopted",
                    "These files have already been published.",
                )
            if stage.state == "open":
                stage.state = (
                    "expired" if stage.expires_at <= datetime.now(UTC) else "cancelled"
                )
            await self._record(session, stage, operation_id, kind, fingerprint)
            await session.flush()
            return await self._projection(session, stage)

        return await self._run(principal, operation)
