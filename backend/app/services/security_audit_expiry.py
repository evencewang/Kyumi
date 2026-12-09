"""A link deadline is a recorded source fact, not a change to access enforcement."""
from datetime import UTC, datetime
from typing import Any, Mapping

from sqlalchemy import text

from app.services.security_audit import append_security_audit_event, share_audit_state


async def append_due_share_expiry(session, link: Mapping[str, Any], *, now: datetime | None = None):
    """Call with the link locked. A late extension/revocation cannot erase its expiry."""
    now = now or datetime.now(UTC)
    expires_at = link["expires_at"]
    if expires_at > now or link["revoked_at"] is not None:
        return None
    coverage_started_at = (await session.execute(text(
        "select coverage_started_at from private.security_audit_config where singleton"
    ))).scalar_one_or_none()
    if coverage_started_at is None or expires_at < coverage_started_at:
        return None
    return await append_security_audit_event(
        session, org_id=link["org_id"], project_id=link["project_id"], actor_kind="system",
        event_type="share_link_expired", source_key=f"share:{link['id']}:expired:{expires_at.astimezone(UTC).isoformat()}",
        resource_type="share_link", resource_id=link["id"], occurred_at=expires_at,
        before_state=share_audit_state(link), after_state={"expires_at": expires_at},
    )
