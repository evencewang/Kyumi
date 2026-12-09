"""Small projection of already verified provider claims for audit provenance."""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Mapping
from uuid import UUID


def session_audit_context(claims: Mapping[str, Any]) -> tuple[UUID | None, str, datetime | None]:
    """Never decode a token here or consult user_metadata/provider email labels.

    AMR timestamps describe authentication; JWT iat describes the current token
    and changes on refresh. A missing or malformed optional AMR stays unknown.
    """
    try:
        session_id = UUID(claims["session_id"])
    except (KeyError, ValueError, TypeError, AttributeError):
        session_id = None
    amr = claims.get("amr")
    if not isinstance(amr, list):
        return session_id, "unknown", None
    candidates: list[tuple[datetime, str]] = []
    methods = {"password": "password", "otp": "email_otp", "magiclink": "email_otp",
               "oauth": "other", "sso/saml": "other", "sso": "other"}
    for entry in amr[:32]:
        if not isinstance(entry, dict) or not isinstance(entry.get("method"), str) or entry["method"] not in methods:
            continue
        timestamp = entry.get("timestamp")
        if isinstance(timestamp, bool) or not isinstance(timestamp, (int, float)):
            continue
        try:
            moment = datetime.fromtimestamp(timestamp, UTC)
        except (ValueError, OverflowError, OSError):
            continue
        if moment.year < 2000 or moment > datetime.now(UTC):
            continue
        candidates.append((moment, methods[entry["method"]]))
    if not candidates:
        return session_id, "unknown", None
    moment, method = min(candidates)
    return session_id, method, moment
