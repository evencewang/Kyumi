from __future__ import annotations

from typing import Literal
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.repositories.files import FileRepository
from app.services.guest_content_scope import require_guest_file_version, scope_file_version_policy
from app.repositories.versions import PartSnapshotFileTarget, VersionRepository


SnapshotAction = Literal[
    "snapshot.source",
    "files.read",
    "threads.read",
    "threads.write",
]


async def authorize_snapshot_file(
    session: AsyncSession,
    principal: InteractiveUserPrincipal,
    *,
    part_id: UUID,
    checkin_id: UUID,
    file_version_id: UUID,
    action: SnapshotAction,
    versions: VersionRepository,
    files: FileRepository,
    authorizer: TransactionPolicyAuthorizer,
    lock: bool = False,
) -> PartSnapshotFileTarget:
    organization_id = principal.requested_org_id
    if organization_id is None:
        raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "Resource not found.")
    require_guest_file_version(session, file_version_id, part_id=part_id)
    target = await versions.snapshot_file_target(
        session,
        organization_id,
        part_id=part_id,
        checkin_id=checkin_id,
        file_version_id=file_version_id,
    )
    if target is None:
        raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "Resource not found.")

    action_key = "files.read" if action == "snapshot.source" else action
    policy = await files.load_file_policy(
        session,
        principal,
        target.file.id,
        action_key,
        lock=lock,
        include_deleted=True,
    )
    policy = scope_file_version_policy(session, policy, file_version_id, part_id=part_id)
    require_allowed(
        await authorizer.evaluate_in_transaction(session, policy.request)
    )
    return target
