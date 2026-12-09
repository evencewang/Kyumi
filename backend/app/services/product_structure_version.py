"""The opaque public Product Structure version token.

The internal epoch is a bare counter; publishing it would leak operation
counts and invite ordering comparisons. The public token is an HMAC over the
scope facts — organization, project, principal — and the epoch, so:

- equality is the only supported operation (non-sortable by construction);
- a token from another project or principal never matches (scope-bound);
- the epoch cannot be recovered from it (no hidden operation count);
- possession grants nothing — execute always re-authorizes and re-compares
  exact row/release/plan facts under lock, with the token match merely the
  cheapest of those preconditions.

Verification never decodes: the server recomputes the token from the current
facts and compares in constant time. A mismatch is the stable stale-structure
conflict; the caller refetches and previews again.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
from uuid import UUID

_PREFIX = "psv1_"
_KEY_DOMAIN = b"kyumi:product-structure-version:v1"


def _signing_key(root_secret: str) -> bytes:
    """Derive a Product-Structure-only key from the deployment root secret."""
    return hmac.new(
        root_secret.encode("utf-8"), _KEY_DOMAIN, hashlib.sha256
    ).digest()


def encode_structure_version(
    *,
    secret: str,
    organization_id: UUID,
    project_id: UUID,
    principal_user_id: UUID,
    epoch: int,
) -> str:
    if not secret:
        raise ValueError("structure version secret is not configured")
    message = (
        f"psv1:{organization_id}:{project_id}:{principal_user_id}:{epoch}"
    ).encode("utf-8")
    digest = hmac.new(_signing_key(secret), message, hashlib.sha256).digest()
    return _PREFIX + base64.urlsafe_b64encode(digest).decode("ascii").rstrip(
        "="
    )


def matches_structure_version(
    token: str,
    *,
    secret: str,
    organization_id: UUID,
    project_id: UUID,
    principal_user_id: UUID,
    epoch: int,
) -> bool:
    """Does `token` name exactly this scope at exactly this epoch?"""
    expected = encode_structure_version(
        secret=secret,
        organization_id=organization_id,
        project_id=project_id,
        principal_user_id=principal_user_id,
        epoch=epoch,
    )
    return hmac.compare_digest(token.encode(), expected.encode())
