"""Adopt prepared image links inside the caller's complete Issue transaction."""

from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import select

from app.api.contracts import VersionedApiError
from app.models.collaboration import ThreadAttachment
from app.models.issue_uploads import IssueUploadFile, IssueUploadStage


async def prepare_issue_upload_adoption(
    session,
    principal,
    *,
    repository,
    project_id,
    release_id,
    target,
    stage_id,
    file_ids,
):
    if stage_id is None:
        return None
    # Project policy/metadata, memberships and exact target are already locked.
    await repository.advisory_lock(session, f"thread-attachment-project:{project_id}")
    stage = (
        await session.execute(
            select(IssueUploadStage)
            .where(
                IssueUploadStage.id == stage_id,
                IssueUploadStage.org_id == principal.requested_org_id,
                IssueUploadStage.actor_id == principal.user_id,
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if stage is None:
        raise VersionedApiError(
            404, "resource_not_found", "Upload preparation not found."
        )
    if (
        stage.project_id != project_id
        or stage.release_node_id != release_id
        or stage.target != target
    ):
        raise VersionedApiError(
            422,
            "validation_error",
            "The upload preparation belongs to a different target.",
        )
    if stage.state != "open" or stage.expires_at <= datetime.now(UTC):
        raise VersionedApiError(
            409, "issue_upload_terminal", "This upload preparation is no longer open."
        )
    files = list(
        (
            await session.execute(
                select(IssueUploadFile)
                .where(
                    IssueUploadFile.org_id == stage.org_id,
                    IssueUploadFile.stage_id == stage.id,
                )
                .order_by(IssueUploadFile.id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).scalars()
    )
    selected = [f for f in files if f.id in file_ids]
    if len(selected) != len(file_ids) or any(
        f.state != "ready"
        or f.verified_key is None
        or f.ready_at is None
        or f.verified_sha256 != f.checksum_sha256
        for f in selected
    ):
        raise VersionedApiError(
            422,
            "validation_error",
            "Every selected image must be ready in this upload preparation.",
        )
    if len(selected) > 10 or sum(f.size_bytes for f in selected) > 250 * 1024**2:
        raise VersionedApiError(
            409, "attachment_quota_exceeded", "The attachment quota has been reached."
        )
    # Adoption replaces already-accounted physical liability; it allocates no bytes.
    return stage, files, frozenset(file_ids)


def adopt_issue_uploads(session, preparation, *, thread, operation_id):
    if preparation is None:
        return
    stage, files, selected = preparation
    for file in files:
        if file.id in selected:
            attachment_id = uuid4()
            session.add(
                ThreadAttachment(
                    id=attachment_id,
                    org_id=thread.org_id,
                    thread_id=thread.id,
                    message_id=None,
                    storage_path=file.verified_key,
                    file_name=file.file_name,
                    mime_type=file.content_type,
                    size_bytes=file.size_bytes,
                    uploaded_by=stage.actor_id,
                    status="ready",
                    ready_at=file.ready_at,
                    # Legacy reserve operation IDs are unique per uploader/file. The
                    # publication receipt + file adoption identity bind this whole set.
                    client_operation_id=None,
                )
            )
            file.state = "adopted"
            file.attachment_id = attachment_id
            file.adoption_operation_id = operation_id
        elif file.state in ("reserved", "ready"):
            file.state = "cancelled"
    stage.state = "adopted"
    stage.publish_operation_id = operation_id
    stage.thread_id = thread.id
