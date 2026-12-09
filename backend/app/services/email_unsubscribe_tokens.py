"""Signed one-click unsubscribe tokens (OpenSpec change email-notifications).

`v1.<user>.<topic>.<scope>.<signature>`: the topic with its dots written as `~`, the scope `g`
(a person topic), `o:<org>` (an organization) or `p:<org>:<project>` (one project), and an
HMAC-SHA256 under EMAIL_UNSUBSCRIBE_SECRET. Stateless and without expiry: an unsubscribe link
must keep working for as long as the email exists. Every failure reads the same.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
from dataclasses import dataclass
from uuid import UUID

from app.services.notification_topics import TOPIC_NAME, TOPIC_NAME_MAX_LENGTH

_VERSION = "v1"
_DOMAIN = b"kyumi.email-unsubscribe.v1\x00"
_GENERIC_ERROR = "This unsubscribe link is not valid."


class EmailUnsubscribeTokenError(ValueError):
    pass


@dataclass(frozen=True, slots=True)
class EmailUnsubscribeToken:
    user_id: UUID
    topic: str
    organization_id: UUID | None = None
    project_id: UUID | None = None


class EmailUnsubscribeTokenCodec:
    def __init__(self, secret: str) -> None:
        if len(secret) < 32:
            raise ValueError("Email unsubscribe links require a strong signing secret.")
        self._secret = secret.encode("utf-8")

    def encode(
        self,
        *,
        user_id: UUID,
        topic: str,
        organization_id: UUID | None = None,
        project_id: UUID | None = None,
    ) -> str:
        if not TOPIC_NAME.fullmatch(topic) or len(topic) > TOPIC_NAME_MAX_LENGTH:
            raise ValueError("Not an email topic name.")
        if project_id is not None and organization_id is None:
            raise ValueError("A project scope needs its organization.")
        payload = f"{_VERSION}.{user_id}.{topic.replace('.', '~')}.{_scope(organization_id, project_id)}"
        return f"{payload}.{self._signature(payload)}"

    def decode(self, token: str) -> EmailUnsubscribeToken:
        try:
            version, user, topic_text, scope, signature = token.split(".")
            if version != _VERSION:
                raise ValueError
            user_id = UUID(user)
            topic = topic_text.replace("~", ".")
            if not TOPIC_NAME.fullmatch(topic) or len(topic) > TOPIC_NAME_MAX_LENGTH:
                raise ValueError
            organization_id, project_id = _parse_scope(scope)
            payload = f"{version}.{user_id}.{topic.replace('.', '~')}.{_scope(organization_id, project_id)}"
            if not hmac.compare_digest(signature, self._signature(payload)):
                raise ValueError
        except (TypeError, ValueError) as error:
            raise EmailUnsubscribeTokenError(_GENERIC_ERROR) from error
        return EmailUnsubscribeToken(user_id, topic, organization_id, project_id)

    def _signature(self, payload: str) -> str:
        digest = hmac.new(self._secret, _DOMAIN + payload.encode("ascii"), hashlib.sha256).digest()
        return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def _scope(organization_id: UUID | None, project_id: UUID | None) -> str:
    if organization_id is None:
        return "g"
    if project_id is None:
        return f"o:{organization_id}"
    return f"p:{organization_id}:{project_id}"


def _parse_scope(scope: str) -> tuple[UUID | None, UUID | None]:
    kind, *parts = scope.split(":")
    if kind == "g" and not parts:
        return None, None
    if kind == "o" and len(parts) == 1:
        return UUID(parts[0]), None
    if kind == "p" and len(parts) == 2:
        return UUID(parts[0]), UUID(parts[1])
    raise ValueError
