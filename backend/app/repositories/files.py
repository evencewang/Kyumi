from __future__ import annotations

import re
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Literal
from uuid import UUID, uuid4

from pydantic_core import to_jsonable_python
from sqlalchemy import delete, func, select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import InteractiveUserPrincipal
from app.core.product_analytics import (
    FileUploaded,
    defer_product_event,
    file_type_label,
    get_product_analytics,
    megabytes,
)
from app.authorization.engine import PolicyEvaluator, PolicyRequest, ResourceFacts, ResourceKind
from app.authorization.registry import DEFAULT_POLICY_REGISTRY, PolicyRegistry
from app.models.files import (
    FileUploadCleanupWork,
    FileUploadReservation,
    FileVersion,
    Part,
    ProjectDraft,
    ProjectDraftFile,
    ProjectFile,
)
from app.models.tenancy import Project
from app.repositories.organization_project import (
    LoadedProjectPolicy,
    OrganizationProjectRepository,
)
from app.models.quick_review import QuickReviewItem
from app.repositories.content_owner import load_content_owner


_CREATE_MILESTONES = text(
    """
    insert into public.milestones (org_id, project_id, code, label, status, sort_order)
    values
      (:org_id, :project_id, 'EVT', 'EVT', 'active', 1),
      (:org_id, :project_id, 'DVT', 'DVT', 'upcoming', 2),
      (:org_id, :project_id, 'PVT', 'PVT', 'upcoming', 3),
      (:org_id, :project_id, 'MP', 'MP', 'upcoming', 4),
      (:org_id, :project_id, 'FVT', 'FVT', 'upcoming', 5)
    on conflict (project_id, code) do nothing
    """
)


class FileRepositoryError(RuntimeError):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True, slots=True)
class LoadedFilePolicy:
    file: ProjectFile | None
    project_policy: LoadedProjectPolicy
    request: PolicyRequest
    quick_review_item: QuickReviewItem | None = None


@dataclass(frozen=True, slots=True)
class FileVersionTarget:
    file: ProjectFile
    version: FileVersion


def _without_retired_project_draft_part_number(
    values: dict[str, object],
) -> dict[str, object]:
    sanitized = {
        key: value
        for key, value in values.items()
        if key not in {"partNumber", "part_number"}
    }
    metadata = sanitized.get("metadataExtraction")
    if isinstance(metadata, dict):
        sanitized["metadataExtraction"] = {
            key: value
            for key, value in metadata.items()
            if key not in {"partNumberStatus", "partNumberReason"}
        }
    return sanitized


_FILE_TYPE_EXTENSIONS = {
    "pdf": frozenset({".pdf"}),
    "image": frozenset({".png", ".jpg", ".jpeg"}),
    "cad": frozenset({".step", ".stp", ".iges", ".igs", ".stl", ".glb"}),
}
_FILE_TYPE_DEFAULT_EXTENSION = {
    "pdf": ".pdf",
    "image": ".png",
    "cad": ".step",
}
# What `other` never takes (R336): anything that runs, and anything a browser
# would run from the storage origin. A file with no extension is refused with
# them, since nothing then says what it is. The model and drawing slots keep
# their own lists above; this is the gate on everything else.
#
# It is a claim about the name, never about the bytes: a file that is a valid
# PDF and a valid HTML document at once passes every list of this kind, which
# is why an `other` file is also handed over as an attachment and never
# rendered (the code review, finding 2.6).
BLOCKED_FILE_EXTENSIONS = frozenset({
    # Runs on Windows
    ".exe", ".msi", ".bat", ".cmd", ".com", ".scr", ".dll", ".hta", ".lnk",
    ".reg", ".vbs", ".vbe", ".jse", ".wsf", ".ps1",
    # Runs on a Mac or a Linux box, or installs something that does
    ".sh", ".command", ".app", ".dmg", ".pkg", ".deb", ".rpm", ".apk",
    # Runs in a browser from the storage origin
    ".js", ".mjs", ".jar", ".html", ".htm", ".xhtml", ".shtml", ".mhtml",
    ".svg", ".svgz",
})
# What `other` is served and stored as: never the browser's guess.
OTHER_FILE_CONTENT_TYPE = "application/octet-stream"


def blocked_file_extension(file_name: str) -> bool:
    """Whether a name may not be kept at all (R336): a file that runs, one a
    browser would run from the storage origin, or one with no extension to
    say what it is.

    The name is trimmed first and the suffix trimmed again: "payload.exe "
    ends up on disk as `payload.exe`, since Windows and macOS both drop the
    trailing space when the file is saved (the code review, finding 2.6).
    """

    suffix = Path(file_name.strip()).suffix.strip().lower()
    return not suffix or suffix in BLOCKED_FILE_EXTENSIONS


# What an `other` file's own extension may look like in a storage key.
# The suffix is lower-cased before it is matched, so the pattern is too.
_PLAIN_SUFFIX = re.compile(r"\.[a-z0-9]{1,16}")

_EXTENSION_FAMILY = {
    ".jpg": "jpeg",
    ".jpeg": "jpeg",
    ".step": "step",
    ".stp": "step",
    ".iges": "iges",
    ".igs": "iges",
}


def _canonical_extension(file_name: str, file_type: str) -> str:
    suffix = Path(file_name.strip()).suffix.strip().lower()
    if suffix in _FILE_TYPE_EXTENSIONS.get(file_type, frozenset()):
        return suffix
    default = _FILE_TYPE_DEFAULT_EXTENSION.get(file_type)
    if default is not None:
        return default
    # `other` keeps the file's own extension in storage: a .xlsx stays .xlsx,
    # never renamed to .pdf or .step (R336). Only letters and digits reach the
    # object key, so a name like `Report.xlsx?v=1` cannot put a `?` inside a
    # storage path and from there inside a signed URL (the code review,
    # finding 2.7); anything else takes `.bin`.
    return suffix if _PLAIN_SUFFIX.fullmatch(suffix) else ".bin"


def _require_compatible_upload_extension(
    *,
    uploaded_name: str,
    canonical_name: str,
    file_type: str,
) -> None:
    uploaded = Path(uploaded_name).suffix.lower()
    canonical = Path(canonical_name).suffix.lower()
    if file_type == "other":
        # `other` has no list of its own: the two names must still agree, and
        # neither may be blocked or bare (R336).
        if (
            uploaded != canonical
            or blocked_file_extension(uploaded_name)
            or blocked_file_extension(canonical_name)
        ):
            raise FileRepositoryError("file_extension_mismatch")
        return
    allowed = _FILE_TYPE_EXTENSIONS.get(file_type, frozenset())
    if (
        uploaded not in allowed
        or canonical not in allowed
        or _EXTENSION_FAMILY.get(uploaded, uploaded)
        != _EXTENSION_FAMILY.get(canonical, canonical)
    ):
        raise FileRepositoryError("file_extension_mismatch")


def _version_storage_path(
    *,
    org_id: UUID,
    project_id: UUID,
    file_id: UUID,
    version_number: int,
    object_id: UUID,
    canonical_name: str,
    file_type: str,
) -> str:
    extension = _canonical_extension(canonical_name, file_type)
    return (
        f"{org_id}/{project_id}/{file_id}/v{version_number}/"
        f"{object_id}{extension}"
    )


def version_storage_path(
    *,
    org_id: UUID,
    project_id: UUID,
    file_id: UUID,
    version_number: int,
    object_id: UUID,
    canonical_name: str,
    file_type: str,
) -> str:
    """Public canonical path boundary for operation-owned file lineages."""

    return _version_storage_path(
        org_id=org_id,
        project_id=project_id,
        file_id=file_id,
        version_number=version_number,
        object_id=object_id,
        canonical_name=canonical_name,
        file_type=file_type,
    )


def _draft_file_storage_path(
    *,
    org_id: UUID,
    user_id: UUID,
    draft_id: UUID,
    draft_file_id: UUID,
    reservation_id: UUID,
    canonical_name: str,
    file_type: str,
) -> str:
    extension = _canonical_extension(canonical_name, file_type)
    return (
        f"{org_id}/{user_id}/{draft_id}/files/{draft_file_id}/"
        f"{reservation_id}{extension}"
    )


def _file_payload(file: ProjectFile) -> dict[str, object]:
    return to_jsonable_python(
        {
            "id": file.id,
            "org_id": file.org_id,
            "project_id": file.project_id,
            "quick_review_item_id": file.quick_review_item_id,
            "name": file.name,
            "file_type": file.file_type,
            "current_version_id": file.current_version_id,
            "created_by": file.created_by,
            "created_at": file.created_at,
            "updated_at": file.updated_at,
            "deleted_at": file.deleted_at,
            "deleted_by": file.deleted_by,
        }
    )


def _version_payload(version: FileVersion) -> dict[str, object]:
    return to_jsonable_python(
        {
            "id": version.id,
            "org_id": version.org_id,
            "file_id": version.file_id,
            "version_number": version.version_number,
            "storage_path": version.storage_path,
            "file_size_bytes": version.file_size_bytes,
            "mime_type": version.mime_type,
            "content_hash": version.content_hash,
            "uploaded_by": version.uploaded_by,
            "change_summary": version.change_summary,
            "metadata": version.metadata_json,
            "cad_metadata_form": version.cad_metadata_form,
            "viewer_prefs": version.viewer_prefs,
            "created_at": version.created_at,
        }
    )


def _draft_file_payload(file: ProjectDraftFile) -> dict[str, object]:
    return to_jsonable_python(
        {
            "id": file.id,
            "org_id": file.org_id,
            "draft_id": file.draft_id,
            "user_id": file.user_id,
            "storage_path": file.storage_path,
            "file_name": file.file_name,
            "file_size_bytes": file.file_size_bytes,
            "mime_type": file.mime_type,
            "file_type": file.file_type,
            "upload_order": file.upload_order,
            "prepared_file_id": file.prepared_file_id,
            "prepared_file_version_id": file.prepared_file_version_id,
            "prepared_storage_path": file.prepared_storage_path,
            "created_at": file.created_at,
            "updated_at": file.updated_at,
        }
    )


async def defer_file_uploaded(
    session: AsyncSession,
    *,
    org_id: UUID,
    actor_user_id: UUID,
    project_id: UUID,
    file_name: str,
    version_number: int,
    size_bytes: int,
    source: Literal["new_project", "project"],
) -> None:
    """Queue `file_uploaded` for a version just inserted into a project (add-product-analytics
    D3). The project's size counts every stored version of each file not deleted, so it falls
    only when a file is deleted and the size alert crosses its threshold once. With analytics
    off it reads nothing. `source` is where it was uploaded from (refine-product-analytics D6)."""

    if not get_product_analytics().enabled:
        return
    file_count, project_bytes = (
        await session.execute(
            select(
                func.count(func.distinct(ProjectFile.id)),
                func.coalesce(func.sum(FileVersion.file_size_bytes), 0),
            )
            .select_from(ProjectFile)
            .join(
                FileVersion,
                (FileVersion.org_id == ProjectFile.org_id) & (FileVersion.file_id == ProjectFile.id),
            )
            .where(
                ProjectFile.org_id == org_id,
                ProjectFile.project_id == project_id,
                ProjectFile.deleted_at.is_(None),
            )
        )
    ).one()
    defer_product_event(
        session,
        FileUploaded(
            org_id=org_id,
            actor_user_id=actor_user_id,
            project_id=project_id,
            kind="initial" if version_number == 1 else "revision",
            source=source,
            file_type=file_type_label(file_name),
            file_mb=megabytes(size_bytes),
            project_file_count=int(file_count),
            project_mb=megabytes(int(project_bytes)),
            project_mb_before=megabytes(max(0, int(project_bytes) - size_bytes)),
        ),
    )


class FileRepository:
    """Persistence and exact resource scope for files, uploads, and drafts."""

    def __init__(
        self,
        organization_projects: OrganizationProjectRepository | None = None,
        registry: PolicyRegistry = DEFAULT_POLICY_REGISTRY,
    ) -> None:
        self._organization_projects = (
            organization_projects or OrganizationProjectRepository(registry)
        )
        self._registry = registry

    @staticmethod
    async def advisory_lock(session: AsyncSession, key: str) -> None:
        await session.execute(
            text("select pg_advisory_xact_lock(hashtextextended(:key, 0))"),
            {"key": key},
        )

    @staticmethod
    async def active_file(
        session: AsyncSession,
        organization_id: UUID,
        file_id: UUID,
    ) -> ProjectFile | None:
        return (
            await session.execute(
                select(ProjectFile).where(
                    ProjectFile.org_id == organization_id,
                    ProjectFile.id == file_id,
                    ProjectFile.deleted_at.is_(None),
                )
            )
        ).scalar_one_or_none()

    async def load_file_policy(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        file_id: UUID,
        action_key: str,
        *,
        lock: bool = False,
        include_deleted: bool = False,
    ) -> LoadedFilePolicy:
        organization_id = principal.requested_org_id
        if organization_id is None:
            raise ValueError("An active organization is required for file policy.")

        statement = select(ProjectFile).where(
            ProjectFile.org_id == organization_id,
            ProjectFile.id == file_id,
        )
        if not include_deleted:
            statement = statement.where(ProjectFile.deleted_at.is_(None))
        if lock:
            statement = statement.with_for_update()
        file = (await session.execute(statement)).scalar_one_or_none()

        project_id = file.project_id if file is not None else UUID(int=0)
        owner = await load_content_owner(
            session,
            principal,
            project_id=project_id,
            quick_review_item_id=getattr(file, "quick_review_item_id", None),
            action_key=action_key,
            lock=lock,
            organization_projects=self._organization_projects,
            guest_scope={"file_id": file_id},
        )
        project_policy = owner.project_policy
        request = replace(
            project_policy.request,
            resource=ResourceFacts(
                organization_id=organization_id,
                kind=ResourceKind.FILE,
                project_id=project_id,
                resource_id=file_id,
                visible=file is not None and owner.request.resource.visible,
            ),
        )

        return LoadedFilePolicy(file, project_policy, request, owner.quick_review_item)

    async def list_visible_files(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        project_policy: LoadedProjectPolicy,
        *,
        include_deleted: bool = False,
    ) -> list[ProjectFile]:
        """Files in the project this principal may read.

        `include_deleted` answers a different question: not "what can I list?"
        but "which files is this principal entitled to?". The Part visibility
        tests need the second, because they ask whether a Part holds a file the
        caller may not read — and a soft-deleted member must not flip that
        answer in either direction. Left out, deleting one member erased the
        whole Part for everyone including the org owner; deleted-members-
        excluded on the other side would instead reveal a Part that member was
        hiding.
        """
        project = project_policy.project
        if project is None:
            return []
        statement = select(ProjectFile).where(
            ProjectFile.org_id == project.org_id,
            ProjectFile.project_id == project.id,
        )
        if not include_deleted:
            statement = statement.where(ProjectFile.deleted_at.is_(None))
        if not PolicyEvaluator(self._registry).evaluate(replace(project_policy.request, action_key="files.read")).allowed:
            return []
        return list(
            (
                await session.execute(
                    statement.order_by(ProjectFile.created_at.desc(), ProjectFile.id.desc())
                )
            ).scalars()
        )

    async def visible_file_ids_for_action(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        project_policy: LoadedProjectPolicy,
        *,
        candidate_file_ids: tuple[UUID, ...],
        action_key: str,
        include_deleted: bool = False,
    ) -> set[UUID]:
        """Return the candidate files visible for one backend-owned action."""

        project = project_policy.project
        candidates = tuple(sorted(set(candidate_file_ids), key=str))
        if project is None or not candidates:
            return set()

        statement = select(ProjectFile.id).where(
            ProjectFile.org_id == project.org_id,
            ProjectFile.project_id == project.id,
            ProjectFile.id.in_(candidates),
        )
        if not include_deleted:
            statement = statement.where(ProjectFile.deleted_at.is_(None))
        if not PolicyEvaluator(self._registry).evaluate(replace(project_policy.request, action_key=action_key)).allowed:
            return set()
        return set((await session.execute(statement)).scalars())

    @staticmethod
    async def versions_for_files(
        session: AsyncSession,
        organization_id: UUID,
        file_ids: list[UUID],
    ) -> dict[UUID, list[FileVersion]]:
        grouped = {file_id: [] for file_id in file_ids}
        if not file_ids:
            return grouped
        versions = (
            await session.execute(
                select(FileVersion)
                .where(
                    FileVersion.org_id == organization_id,
                    FileVersion.file_id.in_(file_ids),
                )
                .order_by(
                    FileVersion.file_id,
                    FileVersion.version_number.desc(),
                    FileVersion.id.desc(),
                )
            )
        ).scalars()
        for version in versions:
            grouped[version.file_id].append(version)
        return grouped

    @staticmethod
    async def file_version_target(
        session: AsyncSession,
        organization_id: UUID,
        file_version_id: UUID,
    ) -> FileVersionTarget | None:
        row = (
            await session.execute(
                select(ProjectFile, FileVersion)
                .join(FileVersion, FileVersion.file_id == ProjectFile.id)
                .where(
                    ProjectFile.org_id == organization_id,
                    ProjectFile.deleted_at.is_(None),
                    FileVersion.org_id == organization_id,
                    FileVersion.id == file_version_id,
                )
            )
        ).one_or_none()
        return None if row is None else FileVersionTarget(row[0], row[1])

    @staticmethod
    async def current_draft(
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        *,
        lock: bool = False,
    ) -> ProjectDraft | None:
        organization_id = principal.requested_org_id
        if organization_id is None:
            return None
        statement = select(ProjectDraft).where(
            ProjectDraft.org_id == organization_id,
            ProjectDraft.user_id == principal.user_id,
        )
        if lock:
            statement = statement.with_for_update()
        return (await session.execute(statement)).scalar_one_or_none()

    @staticmethod
    async def draft_files(
        session: AsyncSession,
        draft_id: UUID,
        *,
        lock: bool = False,
    ) -> list[ProjectDraftFile]:
        statement = (
            select(ProjectDraftFile)
            .where(ProjectDraftFile.draft_id == draft_id)
            .order_by(
                ProjectDraftFile.upload_order,
                ProjectDraftFile.created_at,
                ProjectDraftFile.id,
            )
        )
        if lock:
            statement = statement.with_for_update()
        return list((await session.execute(statement)).scalars())

    async def patch_draft(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        *,
        organization_id: UUID,
        template_id_present: bool,
        template_id: str | None,
        extracted: dict[str, object] | None,
        form_fields: dict[str, object] | None,
        expected_representative_file_id: UUID | None,
    ) -> tuple[ProjectDraft, list[ProjectDraftFile]]:
        draft = await self.current_draft(session, principal, lock=True)
        if draft is None:
            draft = ProjectDraft(
                id=uuid4(),
                org_id=organization_id,
                user_id=principal.user_id,
                extracted={},
                form_fields={},
            )
            session.add(draft)
            await session.flush()
        elif draft.org_id != organization_id:
            raise FileRepositoryError("draft_org_conflict")

        files = await self.draft_files(session, draft.id)
        if expected_representative_file_id is not None:
            representative = min(
                files,
                key=lambda item: (
                    {"pdf": 0, "image": 1}.get(item.file_type, 2),
                    item.upload_order,
                    item.created_at,
                    item.id,
                ),
                default=None,
            )
            if (
                representative is None
                or representative.id != expected_representative_file_id
            ):
                return draft, files

        if template_id_present:
            draft.template_id = (template_id.strip() or None) if template_id else None
        draft.extracted = _without_retired_project_draft_part_number(
            {**draft.extracted, **(extracted or {})}
        )
        draft.form_fields = _without_retired_project_draft_part_number(
            {**draft.form_fields, **(form_fields or {})}
        )
        draft.updated_at = datetime.now(UTC)
        await session.flush()
        return draft, files

    async def reserve_draft_file(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        *,
        draft: ProjectDraft,
        operation_id: UUID,
        request_hash: str,
        file_name: str,
        file_type: str,
        content_type: str,
        size_bytes: int,
        checksum_sha256: str | None,
        replace_draft_file_id: UUID | None,
    ) -> FileUploadReservation:
        await self.advisory_lock(session, f"draft-upload:{principal.user_id}")
        replay = await self._reservation_by_operation(
            session, principal.user_id, operation_id
        )
        if replay is not None:
            if replay.request_hash != request_hash:
                raise FileRepositoryError("idempotency_conflict")
            return replay

        _require_compatible_upload_extension(
            uploaded_name=file_name,
            canonical_name=file_name,
            file_type=file_type,
        )
        files = await self.draft_files(session, draft.id, lock=True)
        replaced = next(
            (item for item in files if item.id == replace_draft_file_id), None
        )
        if replace_draft_file_id is not None and replaced is None:
            raise FileRepositoryError("draft_file_not_found")

        # File names may repeat (R184); the ids in the storage path keep two
        # files of one name apart.
        reservation_id = uuid4()
        draft_file_id = uuid4()
        committed_path = _draft_file_storage_path(
            org_id=draft.org_id,
            user_id=principal.user_id,
            draft_id=draft.id,
            draft_file_id=draft_file_id,
            reservation_id=reservation_id,
            canonical_name=file_name,
            file_type=file_type,
        )
        reservation = FileUploadReservation(
            id=reservation_id,
            org_id=draft.org_id,
            actor_user_id=principal.user_id,
            operation_id=operation_id,
            request_hash=request_hash,
            owner_kind="project_draft_file",
            draft_id=draft.id,
            draft_file_id=draft_file_id,
            replace_draft_file_id=replace_draft_file_id,
            file_name=file_name,
            file_type=file_type,
            content_type=content_type,
            size_bytes=size_bytes,
            checksum_sha256=checksum_sha256,
            staging_bucket="project-drafts",
            staging_path=committed_path,
            committed_bucket="project-drafts",
            committed_path=committed_path,
            expires_at=datetime.now(UTC) + timedelta(hours=2),
            cad_metadata_form={},
            object_metadata={},
        )
        session.add(reservation)
        await session.flush()
        return reservation

    async def reserve_initial_file(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        *,
        project: Project,
        operation_id: UUID,
        request_hash: str,
        file_name: str,
        file_type: str,
        content_type: str,
        size_bytes: int,
        checksum_sha256: str | None,
    ) -> FileUploadReservation:
        await self.advisory_lock(session, f"project-upload:{project.id}")
        replay = await self._reservation_by_operation(
            session, principal.user_id, operation_id
        )
        if replay is not None:
            if replay.request_hash != request_hash:
                raise FileRepositoryError("idempotency_conflict")
            return replay

        _require_compatible_upload_extension(
            uploaded_name=file_name,
            canonical_name=file_name,
            file_type=file_type,
        )
        # File names may repeat within a project (R184).
        reservation_id = uuid4()
        file_id = uuid4()
        file_version_id = uuid4()
        committed_path = _version_storage_path(
            org_id=project.org_id,
            project_id=project.id,
            file_id=file_id,
            version_number=1,
            object_id=reservation_id,
            canonical_name=file_name,
            file_type=file_type,
        )
        expires_at = datetime.now(UTC) + timedelta(hours=2)
        reservation = FileUploadReservation(
            id=reservation_id,
            org_id=project.org_id,
            actor_user_id=principal.user_id,
            operation_id=operation_id,
            request_hash=request_hash,
            owner_kind="initial_project_file",
            project_id=project.id,
            file_id=file_id,
            file_version_id=file_version_id,
            version_number=1,
            file_name=file_name,
            file_type=file_type,
            content_type=content_type,
            size_bytes=size_bytes,
            checksum_sha256=checksum_sha256,
            staging_bucket="drawings",
            staging_path=committed_path,
            committed_bucket="drawings",
            committed_path=committed_path,
            expires_at=expires_at,
            cad_metadata_form={},
            object_metadata={},
        )
        session.add(reservation)
        await session.flush()
        return reservation

    async def reserve_uprev(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        *,
        file: ProjectFile,
        operation_id: UUID,
        request_hash: str,
        file_name: str,
        content_type: str,
        size_bytes: int,
        checksum_sha256: str | None,
        change_summary: str | None,
        cad_metadata_form: dict[str, object],
    ) -> FileUploadReservation:
        await self.advisory_lock(session, f"file-uprev:{file.id}")
        replay = await self._reservation_by_operation(
            session, principal.user_id, operation_id
        )
        if replay is not None:
            if replay.request_hash != request_hash:
                raise FileRepositoryError("idempotency_conflict")
            return replay

        _require_compatible_upload_extension(
            uploaded_name=file_name,
            canonical_name=file.name,
            file_type=file.file_type,
        )
        committed_max = (
            await session.execute(
                select(func.max(FileVersion.version_number)).where(
                    FileVersion.org_id == file.org_id,
                    FileVersion.file_id == file.id,
                )
            )
        ).scalar_one_or_none()
        reserved_max = (
            await session.execute(
                select(func.max(FileUploadReservation.version_number)).where(
                    FileUploadReservation.org_id == file.org_id,
                    FileUploadReservation.file_id == file.id,
                    FileUploadReservation.owner_kind == "uprev",
                    FileUploadReservation.state.in_(("pending", "sealed", "finalized")),
                )
            )
        ).scalar_one_or_none()
        version_number = max(committed_max or 0, reserved_max or 0) + 1
        reservation_id = uuid4()
        file_version_id = uuid4()
        committed_path = _version_storage_path(
            org_id=file.org_id,
            project_id=file.project_id,
            file_id=file.id,
            version_number=version_number,
            object_id=reservation_id,
            canonical_name=file.name,
            file_type=file.file_type,
        )
        reservation = FileUploadReservation(
            id=reservation_id,
            org_id=file.org_id,
            actor_user_id=principal.user_id,
            operation_id=operation_id,
            request_hash=request_hash,
            owner_kind="uprev",
            project_id=file.project_id,
            file_id=file.id,
            file_version_id=file_version_id,
            version_number=version_number,
            file_name=file_name,
            file_type=file.file_type,
            content_type=content_type,
            size_bytes=size_bytes,
            checksum_sha256=checksum_sha256,
            staging_bucket="drawings",
            staging_path=committed_path,
            committed_bucket="drawings",
            committed_path=committed_path,
            expires_at=datetime.now(UTC) + timedelta(hours=2),
            change_summary=(change_summary.strip() or None) if change_summary else None,
            cad_metadata_form=cad_metadata_form,
            object_metadata={},
        )
        session.add(reservation)
        await session.flush()
        return reservation

    @staticmethod
    async def reservation(
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        reservation_id: UUID,
        *,
        lock: bool = False,
    ) -> FileUploadReservation | None:
        statement = select(FileUploadReservation).where(
            FileUploadReservation.org_id == principal.requested_org_id,
            FileUploadReservation.id == reservation_id,
            FileUploadReservation.actor_user_id == principal.user_id,
        )
        if lock:
            statement = statement.with_for_update().execution_options(
                populate_existing=True
            )
        return (await session.execute(statement)).scalar_one_or_none()

    @staticmethod
    async def operation(
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        operation_id: UUID,
    ) -> FileUploadReservation | None:
        return (
            await session.execute(
                select(FileUploadReservation).where(
                    FileUploadReservation.org_id == principal.requested_org_id,
                    FileUploadReservation.actor_user_id == principal.user_id,
                    FileUploadReservation.operation_id == operation_id,
                )
            )
        ).scalar_one_or_none()

    async def finalize_reservation(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        reservation: FileUploadReservation,
        *,
        reservation_version: int,
        object_metadata: dict[str, object],
        advance_current: bool = True,
    ) -> dict[str, object]:
        if reservation.reservation_version != reservation_version:
            raise FileRepositoryError("reservation_changed")
        if reservation.state == "finalized":
            if reservation.result is None:
                raise FileRepositoryError("projection_invalid")
            return reservation.result
        if reservation.state == "cancelled" or reservation.expires_at <= datetime.now(UTC):
            raise FileRepositoryError("reservation_inactive")

        reservation.state = "sealed"
        reservation.object_metadata = object_metadata
        reservation.updated_at = datetime.now(UTC)

        if reservation.owner_kind == "project_draft_file":
            result = await self._finalize_draft_file(session, principal, reservation)
        elif reservation.owner_kind in {
            "initial_project_file",
            "uprev",
            "quick_review_file",
        }:
            result = await self._finalize_project_file(
                session,
                principal,
                reservation,
                advance_current=advance_current,
            )
        else:
            raise FileRepositoryError("reservation_kind_invalid")

        if (
            reservation.staging_bucket != reservation.committed_bucket
            or reservation.staging_path != reservation.committed_path
        ):
            await self.queue_cleanup(
                session,
                org_id=reservation.org_id,
                actor_user_id=principal.user_id,
                reservation_id=reservation.id,
                bucket_id=reservation.staging_bucket,
                storage_path=reservation.staging_path,
            )
        reservation.state = "finalized"
        reservation.result = result
        reservation.finalized_at = datetime.now(UTC)
        reservation.updated_at = reservation.finalized_at
        await session.flush()
        return result

    async def remove_draft_file(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        *,
        draft: ProjectDraft,
        draft_file_id: UUID,
    ) -> tuple[ProjectDraft, list[ProjectDraftFile]]:
        files = await self.draft_files(session, draft.id, lock=True)
        file = next((item for item in files if item.id == draft_file_id), None)
        if file is None:
            return draft, files
        await self.queue_cleanup(
            session,
            org_id=draft.org_id,
            actor_user_id=principal.user_id,
            reservation_id=None,
            bucket_id="project-drafts",
            storage_path=file.storage_path,
        )
        await session.delete(file)
        files = [item for item in files if item.id != file.id]
        if not files:
            draft.extracted = {}
            draft.updated_at = datetime.now(UTC)
        await session.flush()
        return draft, files

    async def delete_draft(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        draft: ProjectDraft,
    ) -> None:
        files = await self.draft_files(session, draft.id, lock=True)
        for file in files:
            await self.queue_cleanup(
                session,
                org_id=draft.org_id,
                actor_user_id=principal.user_id,
                reservation_id=None,
                bucket_id="project-drafts",
                storage_path=file.storage_path,
            )
        await session.execute(
            delete(ProjectDraftFile).where(ProjectDraftFile.draft_id == draft.id)
        )
        await session.delete(draft)
        await session.flush()

    @staticmethod
    async def queue_cleanup(
        session: AsyncSession,
        *,
        org_id: UUID,
        actor_user_id: UUID,
        reservation_id: UUID | None,
        bucket_id: str,
        storage_path: str,
    ) -> None:
        statement = pg_insert(FileUploadCleanupWork).values(
            id=uuid4(),
            org_id=org_id,
            actor_user_id=actor_user_id,
            reservation_id=reservation_id,
            bucket_id=bucket_id,
            storage_path=storage_path,
        )
        await session.execute(
            statement.on_conflict_do_update(
                index_elements=(
                    FileUploadCleanupWork.bucket_id,
                    FileUploadCleanupWork.storage_path,
                ),
                set_={
                    "org_id": org_id,
                    "actor_user_id": actor_user_id,
                    "reservation_id": reservation_id,
                    "completed_at": None,
                },
            )
        )

    @staticmethod
    async def cleanup_work(
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        limit: int = 100,
    ) -> list[FileUploadCleanupWork]:
        return list(
            (
                await session.execute(
                    select(FileUploadCleanupWork)
                    .where(
                        FileUploadCleanupWork.org_id == principal.requested_org_id,
                        FileUploadCleanupWork.actor_user_id == principal.user_id,
                        FileUploadCleanupWork.completed_at.is_(None),
                    )
                    .order_by(
                        FileUploadCleanupWork.created_at,
                        FileUploadCleanupWork.id,
                    )
                    .limit(max(1, min(limit, 500)))
                )
            ).scalars()
        )

    @staticmethod
    async def acknowledge_cleanup(
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        cleanup_id: UUID,
    ) -> None:
        work = (
            await session.execute(
                select(FileUploadCleanupWork)
                .where(
                    FileUploadCleanupWork.org_id == principal.requested_org_id,
                    FileUploadCleanupWork.actor_user_id == principal.user_id,
                    FileUploadCleanupWork.id == cleanup_id,
                )
                .with_for_update()
            )
        ).scalar_one_or_none()
        if work is not None:
            work.completed_at = datetime.now(UTC)

    @staticmethod
    def reservation_projection(reservation: FileUploadReservation) -> dict[str, object]:
        return to_jsonable_python(
            {
                "reservation_id": reservation.id,
                "operation_id": reservation.operation_id,
                "owner_kind": reservation.owner_kind,
                "reservation_version": str(reservation.reservation_version),
                "state": reservation.state,
                "expires_at": reservation.expires_at,
                "draft_id": reservation.draft_id,
                "project_id": reservation.project_id,
                "quick_review_item_id": reservation.quick_review_item_id,
                "file_id": reservation.file_id,
                "file_version_id": reservation.file_version_id,
            }
        )

    @staticmethod
    def draft_projection(
        draft: ProjectDraft, files: list[ProjectDraftFile]
    ) -> dict[str, object]:
        return to_jsonable_python(
            {
                "id": draft.id,
                "org_id": draft.org_id,
                "user_id": draft.user_id,
                "template_id": draft.template_id,
                "extracted": _without_retired_project_draft_part_number(
                    draft.extracted
                ),
                "form_fields": _without_retired_project_draft_part_number(
                    draft.form_fields
                ),
                "created_at": draft.created_at,
                "updated_at": draft.updated_at,
                "files": [_draft_file_payload(item) for item in files],
            }
        )

    @staticmethod
    def file_payload(file: ProjectFile) -> dict[str, object]:
        return _file_payload(file)

    @staticmethod
    def version_payload(version: FileVersion) -> dict[str, object]:
        return _version_payload(version)

    @staticmethod
    async def _reservation_by_operation(
        session: AsyncSession, actor_user_id: UUID, operation_id: UUID
    ) -> FileUploadReservation | None:
        return (
            await session.execute(
                select(FileUploadReservation).where(
                    FileUploadReservation.actor_user_id == actor_user_id,
                    FileUploadReservation.operation_id == operation_id,
                )
            )
        ).scalar_one_or_none()

    async def _finalize_draft_file(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        reservation: FileUploadReservation,
    ) -> dict[str, object]:
        draft = (
            await session.execute(
                select(ProjectDraft)
                .where(
                    ProjectDraft.org_id == reservation.org_id,
                    ProjectDraft.id == reservation.draft_id,
                    ProjectDraft.user_id == principal.user_id,
                )
                .with_for_update()
            )
        ).scalar_one_or_none()
        if draft is None or reservation.draft_file_id is None:
            raise FileRepositoryError("draft_not_found")
        files = await self.draft_files(session, draft.id, lock=True)
        replaced = next(
            (item for item in files if item.id == reservation.replace_draft_file_id),
            None,
        )
        if reservation.replace_draft_file_id is not None and replaced is None:
            raise FileRepositoryError("draft_file_not_found")
        upload_order = (
            replaced.upload_order
            if replaced is not None
            else max((item.upload_order for item in files), default=0) + 1
        )
        draft_file = ProjectDraftFile(
            id=reservation.draft_file_id,
            org_id=reservation.org_id,
            draft_id=draft.id,
            user_id=principal.user_id,
            storage_path=reservation.committed_path,
            file_name=reservation.file_name,
            file_size_bytes=reservation.size_bytes,
            mime_type=reservation.content_type,
            file_type=reservation.file_type,
            upload_order=upload_order,
        )
        session.add(draft_file)
        await session.flush()
        if replaced is not None:
            await self.queue_cleanup(
                session,
                org_id=reservation.org_id,
                actor_user_id=principal.user_id,
                reservation_id=reservation.id,
                bucket_id="project-drafts",
                storage_path=replaced.storage_path,
            )
            await session.delete(replaced)
        current_files = [
            item for item in files if item.id != reservation.replace_draft_file_id
        ] + [draft_file]
        await session.flush()
        return to_jsonable_python(
            {
                "owner_kind": "project_draft_file",
                "draft_id": draft.id,
                "project_id": None,
                "draft_file": _draft_file_payload(draft_file),
                "draft": self.draft_projection(draft, current_files),
                "file": None,
                "file_version": None,
            }
        )

    async def _finalize_project_file(
        self,
        session: AsyncSession,
        principal: InteractiveUserPrincipal,
        reservation: FileUploadReservation,
        *,
        advance_current: bool,
    ) -> dict[str, object]:
        if (
            (reservation.project_id is None and reservation.quick_review_item_id is None)
            or reservation.file_id is None
            or reservation.file_version_id is None
            or reservation.version_number is None
        ):
            raise FileRepositoryError("reservation_kind_invalid")
        if reservation.checksum_sha256 is None:
            raise FileRepositoryError("checksum_required")

        if reservation.owner_kind in {"initial_project_file", "quick_review_file"}:
            file = ProjectFile(
                id=reservation.file_id,
                org_id=reservation.org_id,
                project_id=reservation.project_id,
                quick_review_item_id=reservation.quick_review_item_id,
                name=reservation.file_name,
                file_type=reservation.file_type,
                created_by=principal.user_id,
            )
            session.add(file)
            change_summary = (
                "Initial upload"
                if reservation.owner_kind in {"initial_project_file", "quick_review_file"}
                else reservation.change_summary or "Proposed Part member"
            )
            cad_metadata_form: dict[str, object] = {}
        else:
            file = (
                await session.execute(
                    select(ProjectFile)
                    .where(
                        ProjectFile.org_id == reservation.org_id,
                        ProjectFile.id == reservation.file_id,
                        ProjectFile.project_id == reservation.project_id,
                        ProjectFile.deleted_at.is_(None),
                    )
                    .with_for_update()
                )
            ).scalar_one_or_none()
            if file is None:
                raise FileRepositoryError("file_not_found")
            change_summary = reservation.change_summary or (
                f"Revision {reservation.version_number}"
            )
            cad_metadata_form = reservation.cad_metadata_form

        duplicate = (
            await session.execute(
                select(FileVersion.id).where(
                    FileVersion.org_id == reservation.org_id,
                    FileVersion.file_id == reservation.file_id,
                    FileVersion.version_number == reservation.version_number,
                )
            )
        ).scalar_one_or_none()
        if duplicate is not None:
            raise FileRepositoryError("version_conflict")
        await session.flush()
        version = FileVersion(
            id=reservation.file_version_id,
            org_id=reservation.org_id,
            file_id=reservation.file_id,
            version_number=reservation.version_number,
            storage_path=reservation.committed_path,
            file_size_bytes=reservation.size_bytes,
            mime_type=reservation.content_type,
            content_hash=reservation.checksum_sha256,
            uploaded_by=principal.user_id,
            change_summary=change_summary,
            metadata_json={},
            cad_metadata_form=cad_metadata_form,
        )
        session.add(version)
        await session.flush()
        if advance_current:
            file.current_version_id = version.id
        await session.flush()
        if file.project_id is not None:
            await defer_file_uploaded(
                session,
                org_id=reservation.org_id,
                actor_user_id=principal.user_id,
                project_id=file.project_id,
                file_name=reservation.file_name,
                version_number=reservation.version_number,
                size_bytes=reservation.size_bytes,
                # Every owner kind here, an up-rev's new version too (refine-product-analytics D6).
                source="project",
            )
        return to_jsonable_python(
            {
                "owner_kind": reservation.owner_kind,
                "draft_id": None,
                "project_id": file.project_id,
                "quick_review_item_id": file.quick_review_item_id,
                "draft_file": None,
                "draft": None,
                "file": _file_payload(file),
                "file_version": _version_payload(version),
            }
        )
