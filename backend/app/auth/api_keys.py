"""Organization API key and API session tokens (kyumi-app#128).

A key is `kyumi_ak_` + the organization id + the issuer's user id + a 32-byte
secret, each lowercase base32 without padding (26 + 26 + 52 characters). It
carries the ids so FastAPI can open the issuer's own tenant transaction and
look the key's hash up under the ordinary tenant wall, with no database
function. A session token is `kyumi_as_` + a 32-byte secret. Only the sha256 of
either is ever stored; neither is logged.

A user code is what the approval page shows for the program's session to be
checked against: eight of the twenty consonants RFC 8628 suggests, as
`XXXX-XXXX`.
"""

from __future__ import annotations

import base64
import hashlib
import re
import secrets
from dataclasses import dataclass
from uuid import UUID


API_KEY_PREFIX = "kyumi_ak_"
API_SESSION_PREFIX = "kyumi_as_"
KYUMI_TOKEN_PREFIX = "kyumi_"

API_KEY_SCOPES = ("projects:read", "files:read", "issues:read")

_UUID_LENGTH = 26
_SECRET_BYTES = 32
_SECRET_LENGTH = 52
_API_KEY = re.compile(rf"^{API_KEY_PREFIX}[a-z2-7]{{{2 * _UUID_LENGTH + _SECRET_LENGTH}}}$")
_API_SESSION = re.compile(rf"^{API_SESSION_PREFIX}[a-z2-7]{{{_SECRET_LENGTH}}}$")

USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ"
_USER_CODE = re.compile(rf"^[{USER_CODE_ALPHABET}]{{4}}-[{USER_CODE_ALPHABET}]{{4}}$")


@dataclass(frozen=True, slots=True, repr=False)
class ParsedApiKey:
    organization_id: UUID
    user_id: UUID
    token_hash: bytes

    def __repr__(self) -> str:
        return f"ParsedApiKey(organization_id={self.organization_id}, user_id={self.user_id}, <redacted>)"


@dataclass(frozen=True, slots=True, repr=False)
class IssuedToken:
    """A freshly made token: `value` goes to the caller once, the rest is stored."""

    value: str
    token_hash: bytes

    @property
    def hint(self) -> str:
        return self.value[-4:]

    def __repr__(self) -> str:
        return f"IssuedToken(<redacted>, hint={self.hint})"


def _encode(raw: bytes) -> str:
    return base64.b32encode(raw).decode("ascii").rstrip("=").lower()


def _decode_uuid(value: str) -> UUID:
    return UUID(bytes=base64.b32decode(value.upper() + "======"))


def token_hash(token: str) -> bytes:
    return hashlib.sha256(token.encode("ascii")).digest()


def is_kyumi_token(token: str) -> bool:
    return token.startswith(KYUMI_TOKEN_PREFIX)


def issue_api_key(organization_id: UUID, user_id: UUID) -> IssuedToken:
    value = (
        API_KEY_PREFIX
        + _encode(organization_id.bytes)
        + _encode(user_id.bytes)
        + _encode(secrets.token_bytes(_SECRET_BYTES))
    )
    return IssuedToken(value=value, token_hash=token_hash(value))


def parse_api_key(token: str) -> ParsedApiKey | None:
    """The ids a well-formed key claims and its hash, or None. The claim is
    only proven by finding the hash in the claimed issuer's organization."""
    if not _API_KEY.fullmatch(token):
        return None
    body = token[len(API_KEY_PREFIX):]
    try:
        organization_id = _decode_uuid(body[:_UUID_LENGTH])
        user_id = _decode_uuid(body[_UUID_LENGTH:2 * _UUID_LENGTH])
    except ValueError:
        return None
    return ParsedApiKey(organization_id, user_id, token_hash(token))


def issue_api_session() -> IssuedToken:
    value = API_SESSION_PREFIX + _encode(secrets.token_bytes(_SECRET_BYTES))
    return IssuedToken(value=value, token_hash=token_hash(value))


def api_session_hash(token: str) -> bytes | None:
    return token_hash(token) if _API_SESSION.fullmatch(token) else None


def issue_user_code() -> str:
    letters = "".join(secrets.choice(USER_CODE_ALPHABET) for _ in range(8))
    return f"{letters[:4]}-{letters[4:]}"


def is_user_code(value: str) -> bool:
    return bool(_USER_CODE.fullmatch(value))
