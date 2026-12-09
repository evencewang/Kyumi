from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Mapping
from uuid import uuid4

from pydantic import BaseModel


REQUEST_ID_HEADER = "X-Request-ID"
OPERATION_ID_HEADER = "X-Operation-ID"
IDEMPOTENCY_KEY_HEADER = "Idempotency-Key"
ORGANIZATION_ID_HEADER = "X-Kyumi-Organization-Id"
# An API key's approved session (kyumi-app#128).
API_SESSION_HEADER = "X-Kyumi-Api-Session"
# A route that also takes an API key names the scope the key needs here, in its
# `openapi_extra`; every other route refuses keys. The authorization ledger reads
# the same mark from OpenAPI.
API_KEY_SCOPE_EXTENSION = "x-kyumi-api-key-scope"
_CLIENT_IDENTIFIER = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")


def api_key_scope(scope: str) -> dict[str, str]:
    """`openapi_extra` for a read route that takes an API key holding `scope`."""
    return {API_KEY_SCOPE_EXTENSION: scope}


class VersionedErrorBody(BaseModel):
    code: str
    message: str
    request_id: str
    details: dict[str, Any] | None = None


class VersionedErrorEnvelope(BaseModel):
    error: VersionedErrorBody


class VersionedApiError(Exception):
    """Stable failure for routes that have adopted the versioned API envelope."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        details: dict[str, Any] | None = None,
        *,
        headers: Mapping[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details
        # Response headers such as Retry-After; the envelope handler passes them on.
        self.headers = dict(headers) if headers else None


@dataclass(frozen=True)
class RequestContext:
    request_id: str
    operation_id: str | None
    idempotency_key: str | None


def _bounded_identifier(value: str | None) -> str | None:
    if value is None:
        return None
    candidate = value.strip()
    return candidate if _CLIENT_IDENTIFIER.fullmatch(candidate) else None


def make_request_context(headers: Mapping[str, str]) -> RequestContext:
    normalized = {key.lower(): value for key, value in headers.items()}
    return RequestContext(
        request_id=str(uuid4()),
        operation_id=_bounded_identifier(normalized.get(OPERATION_ID_HEADER.lower())),
        idempotency_key=_bounded_identifier(
            normalized.get(IDEMPOTENCY_KEY_HEADER.lower())
        ),
    )


def versioned_error(
    *,
    code: str,
    message: str,
    request_id: str,
    details: dict[str, Any] | None = None,
) -> VersionedErrorEnvelope:
    return VersionedErrorEnvelope(
        error=VersionedErrorBody(
            code=code,
            message=message,
            request_id=request_id,
            details=details,
        )
    )
