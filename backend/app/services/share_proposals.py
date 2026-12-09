"""Registered external editors propose isolated changes; members explicitly apply them.

Authorization is re-evaluated on every capability command. Only acceptance writes
project files or a complete internal draft, inside one tenant transaction.
"""
from __future__ import annotations

from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Any, TYPE_CHECKING
from uuid import UUID, uuid5

from sqlalchemy import select, text

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal, RequestCredentialContext
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.models.drafts import DraftFile
from app.models.files import FileVersion, ProjectFile
from app.models.share_proposals import ShareProposal, ShareProposalUpload
from app.operations.part_fileset import part_file_role_or_none
from app.repositories.drafts import load_part, start_draft, DraftRepositoryError
from app.repositories.files import _canonical_extension, _require_compatible_upload_extension, FileRepositoryError, version_storage_path
from app.repositories.organization_project import OrganizationProjectRepository
from app.repositories.product_structure_lock import lock_project_uploads_and_structure
from app.repositories.share_proposals import ShareProposalRepository
from app.schemas.share_proposals import (
    CreateShareProposalCommand, ProposalUploadCommand, ProposalUploadProjection,
    ProposalReviewCommand, ShareProposalsProjection, ProposalDownloadProjection,
)
from app.services.draft_events import append_draft_changed
from app.services.product_structure_events import emit_product_structure_changed
from app.services.drafts import draft_refusal
from app.services.file_uploads import FileUploadStorageError
from app.services.file_lifecycle import _require_keepable, _require_step_for_model

if TYPE_CHECKING:
    from app.services.share_links import ShareLinkService
    from app.services.share_access import ShareIdentity


def refuse(code: str, message: str, status: int = 409) -> None:
    raise VersionedApiError(status, code, message)


def require_author(proposal: ShareProposal, user_id: UUID | None) -> None:
    if not user_id or proposal.author_user_id != user_id:
        refuse("RESOURCE_NOT_FOUND", "Proposal not found.", 404)


def require_draft(proposal: ShareProposal) -> None:
    if proposal.state != "draft":
        refuse("PROPOSAL_CLOSED", "Only an unsubmitted proposal can be changed.")


def selected_baseline(link: Any) -> dict:
    snapshot = link.get("snapshot_payload") or {}
    occurrences = snapshot.get("occurrences") or []
    target = snapshot.get("target_occurrence_id") or link.get("target_occurrence_id")
    entry = next((row for row in occurrences if str(row.get("id")) == str(target)), None)
    entry = entry or (occurrences[0] if occurrences and target is None else None)
    if not entry or not entry.get("release_node_id") or "files" not in entry:
        refuse("PROPOSAL_BASELINE_UNAVAILABLE", "Create a new share link before proposing changes.")
    return dict(entry)


def validate_upload(command: ProposalUploadCommand, baseline: dict) -> None:
    _require_keepable(command.file_name)
    _require_step_for_model(command.file_name, command.file_type)
    try:
        _require_compatible_upload_extension(uploaded_name=command.file_name, canonical_name=command.file_name, file_type=command.file_type)
    except FileRepositoryError as error:
        raise VersionedApiError(422, "FILE_EXTENSION_MISMATCH", "Choose a supported file format.") from error
    if command.slot != "related" and part_file_role_or_none(command.file_type) != command.slot:
        refuse("VALIDATION_ERROR", "This file format does not belong in that slot.", 422)
    if command.file_type == "other" and command.content_type != "application/octet-stream":
        refuse("VALIDATION_ERROR", "Related files use application/octet-stream.", 422)
    if command.replace_file_version_id is not None:
        old = next((row for row in baseline["files"] if str(row["file_version_id"]) == str(command.replace_file_version_id)), None)
        if old is None or old["slot"] != command.slot:
            refuse("VALIDATION_ERROR", "The replaced file must belong to the shared node and slot.", 422)


def complete_fileset(baseline: dict, uploads: list[ShareProposalUpload]) -> list[dict]:
    """Explicitly retain every untouched baseline file: ordinary drafts start empty."""
    files = [dict(row) for row in baseline["files"]]
    for upload in uploads:
        if upload.state != "finalized":
            refuse("PROPOSAL_UPLOAD_PENDING", "Finish every upload before submitting or accepting.")
        files = [row for row in files if not (
            (upload.slot != "related" and row["slot"] == upload.slot)
            or (upload.replace_file_version_id and str(row["file_version_id"]) == str(upload.replace_file_version_id))
        )]
        files.append({"file_version_id": str(uuid5(upload.id, "file-version")), "slot": upload.slot,
                      "classification": "others" if upload.slot == "related" else None})
    return files


def ensure_baseline_matches(baseline: dict, *, current_release_id: UUID | None, identity_row_version: int, current_files: list[dict], draft_updated_at: Any = None) -> None:
    expected = sorted((row["slot"], str(row["file_version_id"]), row.get("classification")) for row in baseline["files"])
    actual = sorted((row["slot"], str(row["file_version_id"]), row.get("classification")) for row in current_files)
    stale = str(current_release_id) != str(baseline["release_node_id"]) or str(identity_row_version) != str(baseline.get("identity_row_version")) or expected != actual
    if baseline.get("draft_id"):
        stale = stale or str(draft_updated_at.isoformat() if draft_updated_at else None) != str(baseline.get("draft_updated_at"))
    if stale:
        refuse("PROPOSAL_BASELINE_STALE", "The node changed since it was shared. Reconcile it and create a new proposal.")


class ShareProposalService:
    def __init__(self, database, shares: ShareLinkService, storage, *, processing=None, repository=None, organization_projects=None, authorizer=None):
        self.database, self.shares, self.storage = database, shares, storage
        self.processing = processing
        self.repo = repository or ShareProposalRepository()
        self.projects = organization_projects or OrganizationProjectRepository()
        self.authorizer = authorizer or TransactionPolicyAuthorizer()

    @asynccontextmanager
    async def _share(self, capability: str, identity: ShareIdentity, *, write=False):
        if not identity.user_id or identity.principal is None:
            refuse("SHARE_SIGN_IN_REQUIRED", "Sign in to propose changes.", 401)
        async with self.shares.share_transaction(capability, identity=identity, required_role="edit", write=write) as values:
            yield values

    async def list_shared(self, capability, identity):
        async with self._share(capability, identity) as (session, link, access):
            rows = await self.repo.list(session, UUID(str(link["org_id"])), share_link_id=UUID(str(link["id"])), author_user_id=None if access.is_member else identity.user_id)
            return ShareProposalsProjection(proposals=[await self.repo.projection(session, row) for row in rows])

    async def create(self, command: CreateShareProposalCommand, identity):
        async with self._share(command.capability, identity, write=True) as (session, link, _access):
            org_id = UUID(str(link["org_id"]))
            changes = command.model_dump(exclude_unset=True, exclude={"capability", "client_id"})
            # Null name is no-op; null description deliberately clears it.
            if changes.get("name", "") is None:
                changes.pop("name")
            row = await self.repo.get(session, org_id, command.client_id, lock=True)
            if row:
                require_author(row, identity.user_id)
                if str(row.share_link_id) != str(link["id"]) or row.changes != changes:
                    refuse("IDEMPOTENCY_CONFLICT", "That proposal identifier was used for another request.")
                return await self.repo.projection(session, row)
            baseline = selected_baseline(link)
            now = datetime.now(UTC)
            row = ShareProposal(id=command.client_id, org_id=org_id, project_id=UUID(str(link["project_id"])),
                share_link_id=UUID(str(link["id"])), part_id=UUID(str(baseline["part_id"])), author_user_id=identity.user_id,
                baseline_release_node_id=UUID(str(baseline["release_node_id"])),
                baseline_draft_id=UUID(str(baseline["draft_id"])) if baseline.get("draft_id") else None,
                baseline=baseline, changes=changes, state="draft", created_at=now, updated_at=now)
            session.add(row)
            await session.flush()
            return await self.repo.projection(session, row)

    async def _owned(self, session, link, identity, proposal_id):
        row = await self.repo.get(session, UUID(str(link["org_id"])), proposal_id, lock=True)
        if row is None or str(row.share_link_id) != str(link["id"]):
            refuse("RESOURCE_NOT_FOUND", "Proposal not found.", 404)
        require_author(row, identity.user_id)
        return row

    async def reserve(self, proposal_id, command: ProposalUploadCommand, identity, credentials: RequestCredentialContext):
        # Authorize and persist an exact reservation before exposing the provider capability.
        async with self._share(command.capability, identity, write=True) as (session, link, _access):
            proposal = await self._owned(session, link, identity, proposal_id)
            require_draft(proposal)
            validate_upload(command, proposal.baseline)
            uploads = await self.repo.uploads(session, proposal)
            row = next((row for row in uploads if row.id == command.client_id), None)
            requested = command.model_dump(mode="json", exclude={"capability", "client_id"})
            if row:
                stored = {key: str(getattr(row, key)) if isinstance(getattr(row, key), UUID) else getattr(row, key) for key in requested}
                if stored != requested:
                    refuse("IDEMPOTENCY_CONFLICT", "That upload identifier was used for another file.")
            else:
                if len(uploads) >= 200:
                    refuse("PROPOSAL_UPLOAD_LIMIT", "A proposal can contain at most 200 files.", 422)
                if any((command.slot != "related" and other.slot == command.slot) or (command.replace_file_version_id and other.replace_file_version_id == command.replace_file_version_id) for other in uploads):
                    refuse("PROPOSAL_SLOT_TAKEN", "This proposal already changes that file or slot.")
                now = datetime.now(UTC)
                extension = _canonical_extension(command.file_name, command.file_type)
                row = ShareProposalUpload(id=command.client_id, org_id=proposal.org_id, proposal_id=proposal.id,
                    **command.model_dump(exclude={"capability", "client_id"}),
                    storage_path=f"{proposal.org_id}/share-proposals/{proposal.id}/{command.client_id}{extension}",
                    state="pending", expires_at=now + timedelta(hours=2), created_at=now)
                session.add(row)
                proposal.updated_at = now
                await session.flush()
            if row.state != "pending" or row.expires_at <= datetime.now(UTC):
                refuse("PROPOSAL_UPLOAD_CLOSED", "This upload is already complete or expired.")
            upload_id, path, expires_at = row.id, row.storage_path, row.expires_at
            # Keep the share row locked until signing; revoke serializes against this grant.
            try:
                grant = await self.storage.create_signed_upload(credentials, bucket="project-drafts", path=path, expires_at=expires_at)
            except FileUploadStorageError as error:
                raise VersionedApiError(error.status_code, "PROPOSAL_UPLOAD_UNAVAILABLE", "Unable to authorize the upload.") from error
            return ProposalUploadProjection(upload_id=upload_id, signed_upload_url=grant.signed_upload_url, required_headers=grant.required_headers, expires_at=expires_at)

    async def finalize(self, proposal_id, upload_id, capability, identity):
        async with self._share(capability, identity, write=True) as (session, link, _access):
            proposal = await self._owned(session, link, identity, proposal_id)
            row = await self.repo.upload(session, proposal, upload_id)
            if row is None:
                refuse("RESOURCE_NOT_FOUND", "Upload not found.", 404)
            if row.state == "finalized":
                return await self.repo.projection(session, proposal)
            require_draft(proposal)
            if row.expires_at <= datetime.now(UTC):
                refuse("PROPOSAL_UPLOAD_EXPIRED", "This upload expired.")
            try:
                await self.storage.seal(bucket="project-drafts", path=row.storage_path,
                    expected_size=row.size_bytes, expected_content_type=row.content_type, expected_checksum_sha256=row.checksum_sha256)
            except FileUploadStorageError as error:
                raise VersionedApiError(error.status_code, "PROPOSAL_UPLOAD_INVALID", "The uploaded file could not be verified.") from error
            row.state = "finalized"
            proposal.updated_at = datetime.now(UTC)
            await session.flush()
            return await self.repo.projection(session, proposal)

    async def submit(self, proposal_id, capability, identity):
        async with self._share(capability, identity, write=True) as (session, link, _access):
            proposal = await self._owned(session, link, identity, proposal_id)
            if proposal.state == "submitted":
                return await self.repo.projection(session, proposal)
            require_draft(proposal)
            uploads = await self.repo.uploads(session, proposal)
            if not proposal.changes and not uploads:
                refuse("PROPOSAL_EMPTY", "Add a metadata change or file before submitting.", 422)
            complete_fileset(proposal.baseline, uploads)
            proposal.state, proposal.updated_at = "submitted", datetime.now(UTC)
            await session.flush()
            return await self.repo.projection(session, proposal)

    async def _authorize_member(self, session, principal, project_id, *, write=False, action=None):
        policy = await self.projects.load_project_policy(session, principal, project_id, action or ("part.edit_members" if write else "project.read"))
        if policy.membership is None:
            refuse("RESOURCE_NOT_FOUND", "Proposal not found.", 404)
        require_allowed(await self.authorizer.evaluate_in_transaction(session, policy.request))
        if write:
            await activate_app_request_executor(session)

    async def list_member(self, principal, part_id):
        async with principal_transaction(self.database, principal) as session:
            part = await load_part(session, organization_id=principal.requested_org_id, part_id=part_id)
            if part is None:
                refuse("RESOURCE_NOT_FOUND", "Node not found.", 404)
            await self._authorize_member(session, principal, part.project_id)
            rows = await self.repo.list(session, part.org_id, part_id=part.id)
            return ShareProposalsProjection(proposals=[await self.repo.projection(session, row) for row in rows])

    async def download_member(self, principal, credentials, proposal_id, upload_id):
        async with principal_transaction(self.database, principal) as session:
            proposal = await self.repo.get(session, principal.requested_org_id, proposal_id)
            if proposal is None:
                refuse("RESOURCE_NOT_FOUND", "Proposal not found.", 404)
            await self._authorize_member(session, principal, proposal.project_id, action="files.read")
            # Read without FOR UPDATE; the runtime role intentionally cannot mutate.
            upload = next((row for row in await self.repo.uploads(session, proposal) if row.id == upload_id), None)
            if upload is None or upload.state != "finalized":
                refuse("RESOURCE_NOT_FOUND", "Proposed file not found.", 404)
            try:
                grant = await self.storage.create_signed_download(credentials, bucket="project-drafts", path=upload.storage_path,
                    draft_file_id=upload.id, file_name=upload.file_name)
            except FileUploadStorageError as error:
                raise VersionedApiError(error.status_code, "PROPOSAL_FILE_UNAVAILABLE", "The proposed file is unavailable.") from error
            return ProposalDownloadProjection(upload_id=upload.id, file_name=upload.file_name,
                url=grant.signed_download_url, expires_at=grant.expires_at)

    async def review(self, principal: InteractiveUserPrincipal, proposal_id: UUID, command: ProposalReviewCommand):
        try:
            async with principal_transaction(self.database, principal) as session:
                proposal = await self.repo.get(session, principal.requested_org_id, proposal_id)
                if proposal is None:
                    refuse("RESOURCE_NOT_FOUND", "Proposal not found.", 404)
                await self._authorize_member(session, principal, proposal.project_id, write=True)
                # Existing writers hold the project lock before the node; match that order.
                await lock_project_uploads_and_structure(session, proposal.project_id)
                part = await load_part(session, organization_id=proposal.org_id, part_id=proposal.part_id, lock=True)
                proposal = await self.repo.get(session, proposal.org_id, proposal.id, lock=True)
                target_state = "accepted" if command.decision == "accept" else "rejected"
                if proposal.state == target_state:
                    return await self.repo.projection(session, proposal)
                if proposal.state != "submitted":
                    refuse("PROPOSAL_NOT_SUBMITTED", "Only a submitted proposal can be reviewed.")
                if command.decision == "accept":
                    if part is None or part.archived_at is not None:
                        refuse("PROPOSAL_BASELINE_STALE", "The shared node is no longer editable.")
                    if proposal.changes and not command.approve_metadata:
                        refuse("PROPOSAL_METADATA_APPROVAL_REQUIRED", "Explicitly approve the requested name and description changes.", 422)
                    await self._accept(session, principal, proposal, part)
                proposal.state, proposal.reviewed_by = target_state, principal.user_id
                proposal.reviewed_at = proposal.updated_at = datetime.now(UTC)
                await session.flush()
                return await self.repo.projection(session, proposal)
        except DraftRepositoryError as error:
            raise draft_refusal(error) from error

    async def _accept(self, session, principal, proposal, part):
        params = {"org_id": str(proposal.org_id), "release_id": str(proposal.baseline_release_node_id), "draft_id": str(proposal.baseline_draft_id) if proposal.baseline_draft_id else None}
        draft_updated_at = None
        if proposal.baseline_draft_id:
            draft_updated_at = (await session.execute(text("select updated_at from public.drafts where org_id=cast(:org_id as uuid) and id=cast(:draft_id as uuid) and deleted_at is null and state='open' for update"), params)).scalar_one_or_none()
            rows = (await session.execute(text("select slot,file_version_id,classification from public.draft_files where org_id=cast(:org_id as uuid) and draft_id=cast(:draft_id as uuid)"), params)).mappings().all()
        else:
            rows = (await session.execute(text("""
                select cf.role as slot,cf.file_version_id,null::text as classification from public.checkin_files cf
                join public.nodes n on n.org_id=cf.org_id and n.promoted_checkin_id=cf.checkin_id
                where n.org_id=cast(:org_id as uuid) and n.id=cast(:release_id as uuid)
                union all
                select 'related' as slot,r.file_version_id,r.classification from public.related_file_associations r
                join public.nodes n on n.org_id=r.org_id and n.promoted_checkin_id=r.checkin_id
                where n.org_id=cast(:org_id as uuid) and n.id=cast(:release_id as uuid) and r.removed_at is null
            """), params)).mappings().all()
        ensure_baseline_matches(proposal.baseline, current_release_id=part.current_release_id,
            identity_row_version=part.identity_row_version, current_files=list(rows), draft_updated_at=draft_updated_at)
        # Description is deliberately compared too because older identity triggers only know name/number.
        if part.name != proposal.baseline.get("name") or part.description != proposal.baseline.get("description"):
            refuse("PROPOSAL_BASELINE_STALE", "The node metadata changed since it was shared.")
        uploads = await self.repo.uploads(session, proposal)
        files = complete_fileset(proposal.baseline, uploads)
        now = datetime.now(UTC)
        if uploads:
            file_policy = await self.projects.load_project_policy(session, principal, proposal.project_id, "files.write")
            require_allowed(await self.authorizer.evaluate_in_transaction(session, file_policy.request))
            draft = await start_draft(session, organization_id=proposal.org_id, part=part,
                actor_user_id=principal.user_id, now=now, from_release_node_id=proposal.baseline_release_node_id,
                name="Accepted external proposal")
            for upload in uploads:
                await self._materialize_file(session, proposal, upload)
                if upload.file_type != "other":
                    if self.processing is None:
                        refuse("PROPOSAL_PROCESSING_UNAVAILABLE", "File processing is unavailable. Retry the review later.", 503)
                    await self.processing.enqueue_in_session(session, principal,
                        file_version_id=uuid5(upload.id, "file-version"),
                        idempotency_key=f"share-proposal:{upload.id}", operation_id=proposal.id)
            for row in files:
                session.add(DraftFile(org_id=proposal.org_id, draft_id=draft.id, slot=row["slot"],
                    file_version_id=UUID(str(row["file_version_id"])), added_by=principal.user_id,
                    added_at=now, classification=row.get("classification") if row["slot"] == "related" else None))
            proposal.applied_draft_id = draft.id
            await append_draft_changed(session, org_id=proposal.org_id, project_id=proposal.project_id,
                part_id=proposal.part_id, draft_id=draft.id, kind="started", actor_user_id=principal.user_id, operation_id=proposal.id)
        if "name" in proposal.changes:
            part.name = proposal.changes["name"]
        if "description" in proposal.changes:
            part.description = proposal.changes["description"]
        if proposal.changes:
            part.updated_at = now
            await session.flush()
            await emit_product_structure_changed(session, org_id=proposal.org_id,
                project_id=proposal.project_id, actor_user_id=principal.user_id,
                operation_id=proposal.id, receipt_identity=f"share-proposal:{proposal.id}", kind="edited")
        await session.flush()

    def wake_processing(self):
        # The route calls this after review's transaction committed.
        if self.processing is not None:
            self.processing.wake_worker()

    async def _materialize_file(self, session, proposal, upload):
        file_id, version_id = uuid5(upload.id, "file"), uuid5(upload.id, "file-version")
        destination = version_storage_path(org_id=proposal.org_id, project_id=proposal.project_id,
            file_id=file_id, version_number=1, object_id=version_id, canonical_name=upload.file_name, file_type=upload.file_type)
        try:
            await self.storage.copy_verified(source_bucket="project-drafts", source_path=upload.storage_path,
                destination_bucket="drawings", destination_path=destination,
                expected_size=upload.size_bytes, expected_content_type=upload.content_type,
                expected_checksum_sha256=upload.checksum_sha256)
        except FileUploadStorageError as error:
            raise VersionedApiError(error.status_code, "PROPOSAL_FILE_UNAVAILABLE", "A proposed file could not be copied. Retry the review.") from error
        file = ProjectFile(id=file_id, org_id=proposal.org_id, project_id=proposal.project_id,
            name=upload.file_name, file_type=upload.file_type, created_by=proposal.author_user_id)
        session.add(file)
        await session.flush()
        session.add(FileVersion(id=version_id, org_id=proposal.org_id, file_id=file_id, version_number=1,
            storage_path=destination, file_size_bytes=upload.size_bytes, mime_type=upload.content_type,
            content_hash=upload.checksum_sha256, uploaded_by=proposal.author_user_id,
            change_summary="Accepted external proposal", metadata_json={}, cad_metadata_form={}))
        await session.flush()
        file.current_version_id = version_id
        await session.flush()
