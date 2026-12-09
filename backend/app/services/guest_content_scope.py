"""Exact-version guards for content services that use raw SQL.

A shared file's identity does not grant its other revisions. Keep both the
transaction recheck and a signed URL's deadline tied to the selected version.
"""
from dataclasses import replace
from uuid import UUID

from app.api.contracts import VersionedApiError
from app.repositories.guest_node_scope import guest_scope


def require_guest_file_version(session, file_version_id: UUID, **target):
    scope = guest_scope(session)
    if scope is None:
        if (getattr(session, "info", None) or {}).get("kyumi.project_guest"):
            raise _not_found()
        return
    if scope.expiry(file_version_id=file_version_id, **target) is None:
        raise _not_found()


def scope_file_version_policy(session, policy, file_version_id: UUID, **target):
    scope = guest_scope(session)
    if scope is None:
        require_guest_file_version(session, file_version_id, **target)
        return policy
    project_id = policy.request.resource.project_id
    target = {"file_version_id": file_version_id, **target}
    expiry = scope.for_project(project_id).expiry(**target)
    if expiry is None:
        raise _not_found()
    current_expiry = policy.request.principal.guest_access_expires_at
    if current_expiry is not None:
        expiry = min(expiry, current_expiry)
    session.info.setdefault("kyumi.guest_node_checks", []).append(
        (project_id, target, policy.request.action_key)
    )
    request = replace(policy.request, principal=replace(
        policy.request.principal, guest_access_expires_at=expiry
    ))
    return replace(policy, request=request)


def _not_found():
    return VersionedApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.")
