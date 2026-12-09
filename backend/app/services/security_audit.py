"""Typed, transactional security facts. Never accept a client event envelope."""
from __future__ import annotations

import json
import re
import unicodedata
from datetime import datetime
from typing import Any, Mapping
from uuid import UUID, uuid4

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


EVENT_CATEGORIES = {
    **dict.fromkeys(("org_session_access_started", "auth_logout_completed", "auth_session_revoked", "auth_logout_unknown"), "authentication"),
    **dict.fromkeys(("org_invite_created", "org_invite_resent", "org_invite_withdrawn", "org_invite_accepted",
                    "invite_email_requested", "invite_email_accepted", "invite_email_failed", "invite_email_unknown"), "invitation"),
    **dict.fromkeys(("external_invitation_created", "external_invitation_updated", "external_invitation_claimed", "external_invitation_revoked"), "invitation"),
    **dict.fromkeys(("org_member_added", "org_member_removed", "org_member_role_changed",
                    "org_ownership_transferred_from", "org_ownership_transferred_to",
                    "share_link_created", "share_link_permissions_changed", "share_link_revoked",
                    "share_link_expired", "project_guest_accepted", "project_guest_binding_changed",
                    "api_key_created", "api_key_revoked", "api_session_approved", "api_session_denied", "external_grant_revoked"), "permission"),
}
_STATE_KEYS = frozenset({"role_key", "role", "audience", "expires_at", "recipient_grants", "accepted_email", "revoked", "access_mode", "allow_download"})
_METADATA_KEYS = frozenset({"authentication_method", "authenticated_at", "logout_scope", "operation_id",
                            "attempt_id", "error_code", "legacy_source", "legacy_action", "legacy_event_type", "historical", "reason"})
_METHODS = {"password", "email_otp", "other", "unknown"}
_ROLE_KEY = re.compile(r"(?:(?:org|project)\.[a-z][a-z0-9_]{0,63}|view|comment|edit)\Z")


def audit_display_name(value: str | None) -> str | None:
    """Bound an optional historical label; user-entered names cannot break a command."""
    if not value:
        return None
    label = " ".join("".join(char for char in value if not unicodedata.category(char).startswith("C")).split())[:200]
    return label or None


def _timestamp(value: Any) -> str | None:
    if value is None:
        return None
    moment = value if isinstance(value, datetime) else datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    if moment.tzinfo is None:
        raise ValueError("Audit timestamps require a timezone")
    return moment.isoformat()


def safe_audit_state(value: Mapping[str, Any] | None) -> dict[str, Any]:
    """Reject unknown keys instead of accidentally recording new credential fields."""
    result = dict(value or {})
    if result.keys() - _STATE_KEYS:
        raise ValueError("Unknown security audit state field")
    for key, item in result.items():
        # Retired project role names remain historical facts, never live authority.
        if key in {"role", "role_key"} and item is not None and (not isinstance(item, str) or not _ROLE_KEY.fullmatch(item)):
            raise ValueError("Unknown audit role")
        if key == "audience" and (not isinstance(item, str) or item not in {"anyone", "restricted", "organization"}):
            raise ValueError("Unknown audit audience")
        if key == "access_mode" and (not isinstance(item, str) or item not in {"project_guest", "snapshot"}):
            raise ValueError("Unknown audit access mode")
        if key in {"revoked", "allow_download"} and not isinstance(item, bool):
            raise ValueError("Invalid audit permission flag")
        if key == "expires_at":
            result[key] = _timestamp(item)
        if key == "accepted_email":
            result[key] = safe_audit_email(item)
        if key == "recipient_grants":
            if not isinstance(item, list) or len(item) > 100:
                raise ValueError("Invalid audit recipients")
            result[key] = sorted((safe_audit_recipient(row) for row in item), key=lambda row: (row["email"], row["role"]))
    return result


def safe_audit_email(value: Any) -> str:
    if not isinstance(value, str) or len(value) > 320 or "@" not in value or any(ord(c) < 32 for c in value):
        raise ValueError("Invalid audit email")
    return value.strip().lower()


def safe_audit_recipient(value: Any) -> dict[str, str]:
    if not isinstance(value, dict) or value.keys() - {"email", "role"} or not isinstance(value.get("role", "view"), str) or value.get("role", "view") not in {"view", "comment", "edit"}:
        raise ValueError("Invalid audit recipient")
    return {"email": safe_audit_email(value.get("email")), "role": value.get("role", "view")}


def safe_audit_metadata(value: Mapping[str, Any] | None) -> dict[str, Any]:
    result = dict(value or {})
    if result.keys() - _METADATA_KEYS:
        raise ValueError("Unknown security audit metadata field")
    for key, item in result.items():
        if key == "authentication_method" and (not isinstance(item, str) or item not in _METHODS):
            raise ValueError("Unknown audit authentication method")
        if key == "authenticated_at":
            result[key] = _timestamp(item)
        if key == "logout_scope" and item != "global":
            raise ValueError("Unknown audit logout scope")
        if key in {"attempt_id", "operation_id"}:
            result[key] = str(UUID(str(item)))
        if key == "historical" and not isinstance(item, bool):
            raise ValueError("Invalid audit historical flag")
        if key in {"error_code", "legacy_source", "legacy_action", "legacy_event_type", "reason"} and (
            not isinstance(item, str) or not item or len(item) > 80 or not all(c.isascii() and (c.isalnum() or c in "_.:-") for c in item)
        ):
            raise ValueError("Invalid audit metadata code")
    return result


_INSERT = text("""
    insert into public.org_security_audit_events
      (id,org_id,project_id,event_type,category,actor_kind,actor_user_id,actor_display_name,target_user_id,target_display_name,target_email,
       resource_type,resource_id,operation_id,source_key,before_state,after_state,metadata,occurred_at)
    values (cast(:id as uuid),cast(:org_id as uuid),cast(:project_id as uuid),:event_type,:category,:actor_kind,
       cast(:actor_user_id as uuid),:actor_display_name,cast(:target_user_id as uuid),:target_display_name,:target_email,:resource_type,
       cast(:resource_id as uuid),cast(:operation_id as uuid),:source_key,cast(:before_state as jsonb),
       cast(:after_state as jsonb),cast(:metadata as jsonb),coalesce(cast(:occurred_at as timestamptz),clock_timestamp()))
    on conflict (org_id, source_key) do nothing returning id
""")


async def append_security_audit_event(
    session: AsyncSession, *, org_id: UUID, event_type: str, source_key: str,
    actor_user_id: UUID | None = None, actor_kind: str = "user", project_id: UUID | None = None,
    target_user_id: UUID | None = None, target_email: str | None = None,
    actor_display_name: str | None = None, target_display_name: str | None = None,
    resource_type: str = "organization", resource_id: UUID | None = None,
    before_state: Mapping[str, Any] | None = None, after_state: Mapping[str, Any] | None = None,
    metadata: Mapping[str, Any] | None = None, operation_id: UUID | None = None,
    occurred_at: datetime | None = None,
) -> UUID | None:
    """Append in the caller's transaction; None means this source was already recorded."""
    if event_type not in EVENT_CATEGORIES or actor_kind not in {"user", "system"}:
        raise ValueError("Unknown security audit event")
    if resource_type not in {"organization", "organization_invite", "member", "share_link", "project_guest", "session", "api_key"}:
        raise ValueError("Unknown security audit resource")
    if not source_key or len(source_key) > 240 or any(ord(c) < 32 for c in source_key):
        raise ValueError("Invalid security audit source")
    if actor_kind == "user" and actor_user_id is None:
        raise ValueError("A user audit event needs an actor")
    for name in (actor_display_name, target_display_name):
        if name is not None and (len(name) > 200 or any(ord(c) < 32 for c in name)):
            raise ValueError("Invalid audit display name")
    # JSON snapshots use ISO strings; asyncpg's timestamptz binding needs a datetime.
    if occurred_at is not None:
        _timestamp(occurred_at)
    parameters = {
        "id": str(uuid4()), "org_id": str(org_id), "project_id": str(project_id) if project_id else None,
        "event_type": event_type, "category": EVENT_CATEGORIES[event_type], "actor_kind": actor_kind,
        "actor_user_id": str(actor_user_id) if actor_user_id else None,
        "actor_display_name": actor_display_name, "target_display_name": target_display_name,
        "target_user_id": str(target_user_id) if target_user_id else None,
        "target_email": safe_audit_email(target_email) if target_email else None,
        "resource_type": resource_type, "resource_id": str(resource_id) if resource_id else None,
        "operation_id": str(operation_id) if operation_id else None, "source_key": source_key,
        "before_state": json.dumps(safe_audit_state(before_state)), "after_state": json.dumps(safe_audit_state(after_state)),
        "metadata": json.dumps(safe_audit_metadata(metadata)), "occurred_at": occurred_at,
    }
    return (await session.execute(_INSERT, parameters)).scalar_one_or_none()


def share_audit_state(row: Mapping[str, Any]) -> dict[str, Any]:
    return safe_audit_state({key: row[key] for key in
                            ("role", "audience", "expires_at", "recipient_grants", "access_mode", "allow_download")})
