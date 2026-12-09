from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Protocol
from urllib.parse import quote, urljoin, urlsplit
from uuid import UUID

import httpx

from app.api.contracts import VersionedApiError
from app.auth import RequestCredentialContext
from app.schemas.thread_attachments import ThreadAttachmentState


THREAD_ATTACHMENTS_BUCKET = "thread-attachments"
SIGNED_DOWNLOAD_SECONDS = 300


@dataclass(frozen=True, slots=True)
class AttachmentReservation:
    attachment_id: UUID
    thread_id: UUID
    storage_path: str
    expires_at: datetime | None
    state: ThreadAttachmentState
    file_name: str
    content_type: str
    size_bytes: int
    operation_id: UUID
    # Optional owning reply; null is a thread-root attachment.
    message_id: UUID | None = None

    @property
    def reservation_version(self) -> str:
        # The legacy state machine never mutates an attachment identity. Requiring
        # this opaque version on grant refresh prevents an old reservation from
        # authorizing a replacement row created after expiry.
        return str(self.attachment_id)


@dataclass(frozen=True, slots=True)
class AttachmentProjection:
    attachment_id: UUID
    thread_id: UUID
    storage_path: str
    state: ThreadAttachmentState
    file_name: str
    content_type: str
    size_bytes: int
    uploaded_by: UUID | None
    created_at: datetime
    ready_at: datetime | None
    operation_id: UUID
    message_id: UUID | None = None


@dataclass(frozen=True, slots=True)
class AttachmentDeletion:
    deletion_id: UUID
    attachment_id: UUID
    storage_path: str


@dataclass(frozen=True, slots=True)
class AttachmentDownloadTarget:
    attachment_id: UUID
    storage_path: str
    file_name: str
    content_type: str
    size_bytes: int


@dataclass(frozen=True, slots=True)
class AttachmentOperationStatus:
    operation_id: UUID
    attachment_id: UUID
    thread_id: UUID
    state: ThreadAttachmentState
    expires_at: datetime | None
    ready_at: datetime | None


@dataclass(frozen=True, slots=True)
class AttachmentDeletionWork:
    deletion_id: UUID
    project_id: UUID
    thread_id: UUID
    storage_path: str
    created_at: datetime


@dataclass(frozen=True, slots=True)
class SignedStorageCapability:
    url: str
    expires_at: datetime
    required_headers: Mapping[str, str]


class ThreadAttachmentStorageCapabilities(Protocol):
    async def create_signed_upload(
        self,
        credentials: RequestCredentialContext,
        *,
        storage_path: str,
        usable_until: datetime,
    ) -> SignedStorageCapability: ...

    async def create_signed_download(
        self,
        credentials: RequestCredentialContext,
        *,
        storage_path: str,
        file_name: str,
    ) -> SignedStorageCapability: ...

    async def inspect_object(
        self,
        *,
        storage_path: str,
    ) -> Mapping[str, Any]: ...

    async def remove_object(
        self,
        credentials: RequestCredentialContext,
        *,
        storage_path: str,
    ) -> None: ...


class AttachmentStorageError(RuntimeError):
    """Credential-safe Storage failure; provider bodies and URLs stay internal."""

    def __init__(self, status_code: int, code: str) -> None:
        super().__init__("Attachment storage request failed.")
        self.status_code = status_code
        self.code = code


HttpRequester = Callable[..., Awaitable[httpx.Response]]


class SupabaseAttachmentStorageCapabilities:
    """Mint exact-path capabilities through the backend-only Storage credential.

    Authorization happens before this port receives a canonical object path. The
    server credential is never returned; only short-lived exact-object grants are.
    """

    def __init__(
        self,
        *,
        supabase_url: str,
        gateway_api_key: str,
        requester: HttpRequester | None = None,
    ) -> None:
        self._storage_url = f"{supabase_url.rstrip('/')}/storage/v1"
        self._gateway_api_key = gateway_api_key
        self._requester = requester

    def __repr__(self) -> str:
        return (
            "SupabaseAttachmentStorageCapabilities("
            f"storage_url={self._storage_url!r}, gateway_api_key=<redacted>)"
        )

    async def create_signed_upload(
        self,
        credentials: RequestCredentialContext,
        *,
        storage_path: str,
        usable_until: datetime,
    ) -> SignedStorageCapability:
        payload = await self._request(
            credentials,
            "POST",
            self._object_url("object/upload/sign", storage_path),
            extra_headers={"x-upsert": "false"},
        )
        if not isinstance(payload, Mapping):
            raise AttachmentStorageError(502, "storage_invalid_response")
        provider_url = payload.get("url")
        if not isinstance(provider_url, str) or not provider_url:
            raise AttachmentStorageError(502, "storage_invalid_response")
        return SignedStorageCapability(
            url=self._absolute_provider_url(provider_url),
            expires_at=usable_until,
            required_headers={},
        )

    async def create_signed_download(
        self,
        credentials: RequestCredentialContext,
        *,
        storage_path: str,
        file_name: str,
    ) -> SignedStorageCapability:
        payload = await self._request(
            credentials,
            "POST",
            self._object_url("object/sign", storage_path),
            json={"expiresIn": str(SIGNED_DOWNLOAD_SECONDS), "download": file_name},
        )
        if not isinstance(payload, Mapping):
            raise AttachmentStorageError(502, "storage_invalid_response")
        provider_url = payload.get("signedURL", payload.get("signedUrl"))
        if not isinstance(provider_url, str) or not provider_url:
            raise AttachmentStorageError(502, "storage_invalid_response")
        return SignedStorageCapability(
            url=self._absolute_provider_url(provider_url),
            expires_at=datetime.now(UTC).replace(microsecond=0)
            + timedelta(seconds=SIGNED_DOWNLOAD_SECONDS),
            required_headers={},
        )

    async def inspect_object(
        self,
        *,
        storage_path: str,
    ) -> Mapping[str, Any]:
        payload = await self._request(
            None,
            "GET",
            self._object_url("object/info", storage_path),
        )
        if not isinstance(payload, Mapping):
            raise AttachmentStorageError(502, "storage_invalid_response")
        return payload

    async def remove_object(
        self,
        credentials: RequestCredentialContext,
        *,
        storage_path: str,
    ) -> None:
        await self._request(
            credentials,
            "DELETE",
            f"{self._storage_url}/object/{THREAD_ATTACHMENTS_BUCKET}",
            json={"prefixes": [storage_path]},
        )

    def _object_url(self, operation: str, storage_path: str) -> str:
        encoded_path = quote(storage_path, safe="/")
        return (
            f"{self._storage_url}/{operation}/"
            f"{THREAD_ATTACHMENTS_BUCKET}/{encoded_path}"
        )

    def _absolute_provider_url(self, provider_url: str) -> str:
        candidate = urljoin(f"{self._storage_url}/", provider_url.lstrip("/"))
        expected = urlsplit(self._storage_url)
        actual = urlsplit(candidate)
        if (actual.scheme, actual.netloc) != (expected.scheme, expected.netloc):
            raise AttachmentStorageError(502, "storage_invalid_response")
        return candidate

    async def _request(
        self,
        credentials: RequestCredentialContext | None,
        method: str,
        url: str,
        *,
        json: Mapping[str, Any] | None = None,
        extra_headers: Mapping[str, str] | None = None,
    ) -> Mapping[str, Any] | list[Any]:
        # The caller credential remains part of the service boundary for request
        # correlation, but Storage authority is held only by the backend adapter.
        del credentials
        headers = {
            "Authorization": f"Bearer {self._gateway_api_key}",
            "apikey": self._gateway_api_key,
            "X-Client-Info": "kyumi-restapi-thread-attachments",
            **dict(extra_headers or {}),
        }
        try:
            if self._requester is None:
                async with httpx.AsyncClient(
                    timeout=10.0,
                    follow_redirects=False,
                ) as client:
                    response = await client.request(
                        method,
                        url,
                        headers=headers,
                        json=json,
                    )
            else:
                response = await self._requester(
                    method,
                    url,
                    headers=headers,
                    json=json,
                )
        except httpx.TimeoutException as error:
            raise AttachmentStorageError(504, "storage_timeout") from error
        except httpx.HTTPError as error:
            raise AttachmentStorageError(503, "storage_unavailable") from error

        if response.status_code >= 400:
            code = (
                "storage_forbidden"
                if response.status_code in {401, 403}
                else "storage_not_found"
                if response.status_code == 404
                else "storage_conflict"
                if response.status_code == 409
                else "storage_unavailable"
            )
            status_code = response.status_code if response.status_code < 500 else 503
            raise AttachmentStorageError(status_code, code)

        try:
            payload = response.json()
        except ValueError as error:
            raise AttachmentStorageError(502, "storage_invalid_response") from error
        if not isinstance(payload, (Mapping, list)):
            raise AttachmentStorageError(502, "storage_invalid_response")
        return payload


def _map_storage_failure(error: AttachmentStorageError) -> VersionedApiError:
    if error.code == "storage_forbidden":
        return VersionedApiError(
            403,
            "attachment_action_forbidden",
            "You do not have permission to access this attachment.",
        )
    if error.code == "storage_not_found":
        return VersionedApiError(
            404, "object_not_found", "Attachment object not found."
        )
    if error.code == "storage_conflict":
        return VersionedApiError(
            409,
            "attachment_conflict",
            "The attachment object already exists.",
        )
    return VersionedApiError(
        error.status_code,
        "attachment_storage_unavailable",
        "Attachment storage is temporarily unavailable.",
    )

