from datetime import UTC, datetime
from typing import Any

from app.api.contracts import VersionedApiError


def content_url_ttl(policy: Any, platform_ttl: int) -> int:
    """Bound bearer URLs by the current private owner or project invitation."""
    item = getattr(policy, "quick_review_item", None)
    request = getattr(policy, "request", None)
    guest_expiry = getattr(getattr(request, "principal", None), "guest_access_expires_at", None)
    expiry = item.expires_at if item is not None else guest_expiry
    remaining = platform_ttl if expiry is None else int((expiry - datetime.now(UTC)).total_seconds())
    if remaining <= 0:
        raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.")
    return min(platform_ttl, remaining)


def verify_content_url_lifetime(policy: Any, requested_ttl: int) -> None:
    """Storage starts its TTL remotely; reject a late result that could outlive access."""
    if content_url_ttl(policy, requested_ttl) < requested_ttl:
        raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.")
