from __future__ import annotations

import base64
import hashlib
import hmac
from dataclasses import dataclass
from uuid import UUID


_VERSION = "v1"
_DOMAIN = b"kyumi.snapshot-share.v1\x00"
_GENERIC_ERROR = "This shared revision is unavailable."


class SnapshotShareTokenError(ValueError):
    pass


@dataclass(frozen=True, slots=True)
class SnapshotShareToken:
    organization_id: UUID
    link_id: UUID
    generation: int


class SnapshotShareTokenCodec:
    """Opaque, deterministic capability codec for one persisted snapshot scope."""

    def __init__(self, secret: str) -> None:
        if len(secret) < 32:
            raise ValueError("Snapshot sharing requires a strong signing secret.")
        self._secret = secret.encode("utf-8")

    def encode(
        self,
        *,
        organization_id: UUID,
        link_id: UUID,
        generation: int,
    ) -> str:
        if generation <= 0:
            raise ValueError("Snapshot share generation must be positive.")
        payload = f"{_VERSION}.{organization_id}.{link_id}.{generation}"
        return f"{payload}.{self._signature(payload)}"

    def decode(self, token: str) -> SnapshotShareToken:
        try:
            version, organization, link, generation_text, signature = token.split(".")
            if version != _VERSION:
                raise ValueError
            organization_id = UUID(organization)
            link_id = UUID(link)
            generation = int(generation_text)
            if generation <= 0:
                raise ValueError
            payload = f"{version}.{organization_id}.{link_id}.{generation}"
            if not hmac.compare_digest(signature, self._signature(payload)):
                raise ValueError
        except (TypeError, ValueError) as error:
            raise SnapshotShareTokenError(_GENERIC_ERROR) from error
        return SnapshotShareToken(organization_id, link_id, generation)

    def _signature(self, payload: str) -> str:
        digest = hmac.new(
            self._secret,
            _DOMAIN + payload.encode("ascii"),
            hashlib.sha256,
        ).digest()
        return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
