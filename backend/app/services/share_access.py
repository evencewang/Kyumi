"""FastAPI's pure permission decisions. A shared URL never creates org membership."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Mapping
from uuid import UUID

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal

ROLE_RANK = {"view": 0, "comment": 1, "edit": 2}


@dataclass(frozen=True)
class ShareIdentity:
    user_id: UUID | None = None
    email: str | None = None
    email_verified: bool = False
    display_name: str = "Visitor"
    principal: InteractiveUserPrincipal | None = None


@dataclass(frozen=True)
class ShareAccess:
    role: str
    is_member: bool
    can_comment: bool
    can_edit: bool
    can_download: bool
    identity: ShareIdentity
    visitor_id: UUID | None = None
    authority_expires_at: datetime | None = None

    def projection(self) -> dict[str, Any]:
        return {
            "role": self.role, "can_view": True, "can_comment": self.can_comment,
            "can_edit": self.can_edit, "can_download": self.can_download,
            "is_member": self.is_member, "email_verified": self.identity.email_verified,
            "requires_verification": ROLE_RANK[self.role] >= 1 and not self.identity.email_verified,
            "requires_sign_in": self.role == "edit" and self.identity.user_id is None,
        }


def unavailable() -> VersionedApiError:
    return VersionedApiError(404, "SNAPSHOT_SHARE_UNAVAILABLE", "This shared revision is unavailable.")


def resource_lifetime(expires_at: datetime) -> tuple[int, datetime]:
    """Never round an expired or sub-second remaining link up to a fresh grant."""
    now = datetime.now(UTC)
    seconds = min(300, int((expires_at - now).total_seconds()))
    if seconds <= 0:
        raise unavailable()
    return seconds, now + timedelta(seconds=seconds)


def verify_signed_lifetime(expires_at: datetime, requested_seconds: int) -> None:
    # Storage starts its TTL remotely. Use the response-time budget as the
    # conservative upper bound, and never return a signature that could outlive
    # the share because the signing call itself consumed the rounding margin.
    remaining_seconds, _expires = resource_lifetime(expires_at)
    if remaining_seconds < requested_seconds:
        raise unavailable()


def evaluate_share_access(link: Mapping[str, Any], identity: ShareIdentity,
                          *, is_member: bool, visitor_id: UUID | None = None,
                          member_role: str | None = None, member_can_download: bool = False) -> ShareAccess:
    roles: list[str] = []
    if is_member and member_role is not None:
        roles.append(member_role)
    if link.get("audience") == "anyone":
        roles.append(str(link.get("role", "view")))
    if identity.email_verified and identity.email:
        roles.extend(grant["role"] for grant in link.get("recipient_grants", [])
                     if grant.get("email", "").lower() == identity.email.lower())
    if not roles:
        raise VersionedApiError(403, "SHARE_IDENTITY_REQUIRED",
                                "Sign in or verify an invited email address to open this share.")
    role = max(roles, key=ROLE_RANK.__getitem__)
    return ShareAccess(
        role=role, is_member=is_member,
        can_comment=ROLE_RANK[role] >= 1 and identity.email_verified,
        can_edit=role == "edit" and identity.user_id is not None,
        can_download=member_can_download or bool(link.get("allow_download", False)),
        identity=identity, visitor_id=visitor_id,
    )


def require_share_role(access: ShareAccess, required_role: str) -> None:
    if required_role == "edit" and not access.can_edit:
        raise VersionedApiError(403, "SHARE_EDIT_FORBIDDEN", "Sign in with an account allowed to propose changes.")
    if required_role == "comment" and not access.can_comment:
        raise VersionedApiError(403, "SHARE_COMMENT_FORBIDDEN", "Verify an email with comment permission first.")
