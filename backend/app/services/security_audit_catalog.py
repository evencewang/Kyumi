from __future__ import annotations

import base64
import binascii
import hashlib
import json
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import text

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.runtime_database import RuntimeDatabase
from app.core.unit_of_work import principal_transaction
from app.repositories.organization_project import OrganizationProjectRepository
from app.repositories.security_audit import SecurityAuditRepository
from app.schemas.security_audit import SecurityAuditItem, SecurityAuditPage
from app.services.security_audit import safe_audit_metadata, safe_audit_state


def audit_filter_key(organization_id: UUID, filters: dict) -> str:
    return hashlib.sha256(json.dumps({"org_id": str(organization_id), **filters}, sort_keys=True, default=str).encode()).hexdigest()


def encode_audit_cursor(key: str, watermark: datetime, position: tuple[datetime, UUID]) -> str:
    return base64.urlsafe_b64encode(json.dumps([1, key, watermark.isoformat(), position[0].isoformat(), str(position[1])]).encode()).decode().rstrip("=")


def decode_audit_cursor(token: str, key: str) -> tuple[datetime, tuple[datetime, UUID]]:
    try:
        value = json.loads(base64.b64decode(token + "=" * (-len(token) % 4), altchars=b"-_", validate=True))
        if not isinstance(value, list) or len(value) != 5 or value[:2] != [1, key]:
            raise ValueError()
        watermark, occurred_at = datetime.fromisoformat(value[2]), datetime.fromisoformat(value[3])
        if watermark.tzinfo is None or occurred_at.tzinfo is None:
            raise ValueError()
        return watermark, (occurred_at, UUID(value[4]))
    except (ValueError, TypeError, UnicodeDecodeError, binascii.Error):
        raise VersionedApiError(422, "AUDIT_CURSOR_INVALID", "The audit cursor does not match these filters.") from None


def _project_audit_item(row) -> SecurityAuditItem:
    metadata = safe_audit_metadata(row.metadata_json)
    actor_kind, resource_type, resource_id = row.actor_kind, row.resource_type, row.resource_id
    if metadata.get("historical") is True:
        # Legacy actor references were cleared on user deletion. Their absence
        # cannot establish that the action was performed by the system.
        if row.actor_user_id is None:
            actor_kind = "unknown"
        expected_resource_type = None
        if row.event_type.startswith("org_invite_"):
            expected_resource_type = "organization_invite"
        elif row.event_type in {"api_key_created", "api_key_revoked", "api_session_approved", "api_session_denied"}:
            expected_resource_type = "api_key"
        elif row.event_type == "project_member_access_set":
            resource_type, resource_id = "project_member", row.target_user_id
        if expected_resource_type is not None and resource_type != expected_resource_type:
            # The legacy import used a member's user ID when the real resource
            # ID was absent. Its action identifies the kind, never the lost ID.
            resource_type, resource_id = expected_resource_type, None
    return SecurityAuditItem(
        id=row.id, org_id=row.org_id, project_id=row.project_id, occurred_at=row.occurred_at,
        recorded_at=row.recorded_at, category=row.category, event_type=row.event_type,
        actor_kind=actor_kind, actor_user_id=row.actor_user_id, target_user_id=row.target_user_id,
        actor_display_name=row.actor_display_name, target_display_name=row.target_display_name,
        target_email=row.target_email, resource_type=resource_type, resource_id=resource_id,
        before_state=safe_audit_state(row.before_state), after_state=safe_audit_state(row.after_state),
        metadata=metadata,
    )


class SecurityAuditService:
    def __init__(self, database: RuntimeDatabase, *, repository=None, organization_repository=None, authorizer=None):
        self._database = database
        self._repository = repository or SecurityAuditRepository()
        self._organizations = organization_repository or OrganizationProjectRepository()
        self._authorizer = authorizer or TransactionPolicyAuthorizer()

    async def page(self, principal: InteractiveUserPrincipal, organization_id: UUID, *, category=None,
                   actor_user_id=None, target_user_id=None, project_id=None, start=None, end=None,
                   cursor=None, limit=50) -> SecurityAuditPage:
        if not 1 <= limit <= 100 or (start and start.tzinfo is None) or (end and end.tzinfo is None) or (start and end and start >= end):
            raise VersionedApiError(422, "AUDIT_FILTER_INVALID", "Choose a valid audit date range and page size.")
        filters = dict(category=category, actor_user_id=actor_user_id, target_user_id=target_user_id,
                       project_id=project_id, start=start, end=end)
        key = audit_filter_key(organization_id, filters)
        watermark, position = decode_audit_cursor(cursor, key) if cursor else (datetime.now(UTC), None)
        async with principal_transaction(self._database, principal) as session:
            policy = await self._organizations.load_organization_policy(session, principal, organization_id, "org.audit.read")
            require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
            rows = await self._repository.page(session, organization_id=organization_id, watermark=watermark,
                                               position=position, limit=limit, **filters)
            coverage_started_at = (await session.execute(text("select coverage_started_at from private.security_audit_config where singleton"))).scalar_one_or_none()
        items = [_project_audit_item(row) for row in rows[:limit]]
        next_cursor = encode_audit_cursor(key, watermark, (rows[limit - 1].occurred_at, rows[limit - 1].id)) if len(rows) > limit else None
        return SecurityAuditPage(items=items, next_cursor=next_cursor, coverage_started_at=coverage_started_at)
