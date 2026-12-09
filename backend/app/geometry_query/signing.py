"""The signed internal channel between the API and the geometry query service (design Decision 3).

Shared by the service (verification), the API's query client and the erasure purge client.
Standard library only. The signing key is derived from a dedicated root secret
(`CAD_QUERY_HMAC_SECRET`), never `EVENT_CURSOR_SECRET`, the way
`app/services/product_structure_version.py` derives its key.

Signed string: v1\\nPOST\\n<path>\\n<unix ts>\\n<request id>\\n<hex sha256(body)>.
"""

from __future__ import annotations

import hashlib
import hmac
import re
import time
from collections.abc import Mapping

KEY_DOMAIN = b"kyumi:cad-query:v1"
VERSION = "v1"
MAX_SKEW_SECONDS = 60
TIMESTAMP_HEADER = "X-Kyumi-Timestamp"
REQUEST_ID_HEADER = "X-Request-ID"
KEY_ID_HEADER = "X-Kyumi-Key-Id"
SIGNATURE_HEADER = "X-Kyumi-Signature"
_REQUEST_ID = re.compile(r"[A-Za-z0-9._:-]{1,128}")
_TIMESTAMP = re.compile(r"[0-9]{1,12}")
_KEY_ID = re.compile(r"[0-9a-f]{8}")
_SIGNATURE = re.compile(r"v1=([0-9a-f]{64})")


def derive_key(root_secret: str) -> bytes:
    """The query-channel key: HMAC-SHA256(root, "kyumi:cad-query:v1")."""
    if not root_secret:
        raise ValueError("The query signing secret is not configured.")
    return hmac.new(root_secret.encode("utf-8"), KEY_DOMAIN, hashlib.sha256).digest()


def key_id(key: bytes) -> str:
    """The first 8 hex characters of sha256(derived key): names the key, reveals nothing."""
    return hashlib.sha256(key).hexdigest()[:8]


def signed_string(method: str, path: str, timestamp: str, request_id: str, body: bytes) -> bytes:
    return "\n".join((VERSION, method.upper(), path, timestamp, request_id,
                      hashlib.sha256(body).hexdigest())).encode("utf-8")


def signature(key: bytes, method: str, path: str, timestamp: str, request_id: str, body: bytes) -> str:
    return hmac.new(key, signed_string(method, path, timestamp, request_id, body), hashlib.sha256).hexdigest()


def sign_headers(root_secret: str, method: str, path: str, body: bytes, request_id: str,
                 *, timestamp: int | None = None) -> dict[str, str]:
    """Headers for one signed request (the caller sends exactly `body`)."""
    if not _REQUEST_ID.fullmatch(request_id):
        raise ValueError("The request id must be 1-128 safe characters.")
    key = derive_key(root_secret)
    stamp = str(int(time.time()) if timestamp is None else int(timestamp))
    return {
        TIMESTAMP_HEADER: stamp,
        REQUEST_ID_HEADER: request_id,
        KEY_ID_HEADER: key_id(key),
        SIGNATURE_HEADER: f"{VERSION}={signature(key, method, path, stamp, request_id, body)}",
    }


class Verifier:
    """Accepts a request signed with the current root or, during rotation, the previous one."""

    def __init__(self, current_secret: str, previous_secret: str = "") -> None:
        self._keys: dict[str, bytes] = {}
        for secret in (current_secret, previous_secret):
            if secret:
                key = derive_key(secret)
                self._keys.setdefault(key_id(key), key)

    @property
    def key_ids(self) -> tuple[str, ...]:
        return tuple(self._keys)

    def verify(self, method: str, path: str, headers: Mapping[str, str], body: bytes,
               *, now: float | None = None) -> str | None:
        """The request id when the signature is valid, else None (one generic outcome)."""
        lowered = {name.lower(): value for name, value in headers.items()}
        stamp = lowered.get(TIMESTAMP_HEADER.lower(), "")
        request_id = lowered.get(REQUEST_ID_HEADER.lower(), "")
        kid = lowered.get(KEY_ID_HEADER.lower(), "")
        provided = _SIGNATURE.fullmatch(lowered.get(SIGNATURE_HEADER.lower(), ""))
        if not (_TIMESTAMP.fullmatch(stamp) and _REQUEST_ID.fullmatch(request_id)
                and _KEY_ID.fullmatch(kid) and provided):
            return None
        current = time.time() if now is None else now
        if abs(current - int(stamp)) > MAX_SKEW_SECONDS:
            return None
        key = self._keys.get(kid)
        if key is None:
            return None
        expected = signature(key, method, path, stamp, request_id, body)
        if not hmac.compare_digest(expected, provided.group(1)):
            return None
        return request_id
