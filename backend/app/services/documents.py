from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping
from datetime import UTC, datetime, timedelta
from urllib.parse import quote
from uuid import UUID

import httpx

from app.api.contracts import VersionedApiError
from app.auth import RequestCredentialContext
from app.schemas.documents import DocumentDownloadGrant


HttpRequester = Callable[..., Awaitable[httpx.Response]]
MAX_DOCUMENT_BYTES = 50 * 1024 * 1024
DOCUMENT_BUCKET = "drawings"


class DocumentStorageSigner:
    """Backend-owned exact-path signer after relational authorization."""

    def __init__(
        self,
        *,
        supabase_url: str,
        publishable_key: str,
        requester: HttpRequester | None = None,
    ) -> None:
        self._storage_url = f"{supabase_url.rstrip('/')}/storage/v1"
        self._publishable_key = publishable_key
        self._requester = requester

    def __repr__(self) -> str:
        return (
            "DocumentStorageSigner("
            f"storage_url={self._storage_url!r}, publishable_key=<redacted>)"
        )

    async def sign(
        self,
        credentials: RequestCredentialContext,
        *,
        document_id: UUID,
        storage_path: str,
        file_name: str,
    ) -> DocumentDownloadGrant:
        if not self._publishable_key:
            raise VersionedApiError(
                503,
                "object_store_temporarily_unavailable",
                "Controlled document download is temporarily unavailable.",
            )
        url = (
            f"{self._storage_url}/object/sign/drawings/"
            f"{quote(storage_path, safe='/')}"
        )
        request = self._requester
        try:
            if request is None:
                async with httpx.AsyncClient(timeout=10.0) as client:
                    response = await client.post(
                        url,
                        headers=self._headers(credentials),
                        json={"expiresIn": 60, "download": file_name},
                    )
            else:
                response = await request(
                    "POST",
                    url,
                    headers=self._headers(credentials),
                    json={"expiresIn": 60, "download": file_name},
                    timeout=10.0,
                )
            response.raise_for_status()
            payload = response.json()
        except (httpx.HTTPError, ValueError) as error:
            raise VersionedApiError(
                503,
                "object_store_temporarily_unavailable",
                "Controlled document download is temporarily unavailable.",
            ) from error
        signed_url = (
            payload.get("signedURL", payload.get("signedUrl"))
            if isinstance(payload, Mapping)
            else None
        )
        if not isinstance(signed_url, str) or not signed_url:
            raise VersionedApiError(
                503,
                "object_store_temporarily_unavailable",
                "Controlled document download is temporarily unavailable.",
            )
        return DocumentDownloadGrant(
            document_id=document_id,
            download_url=self._absolute_signed_url(signed_url),
            file_name=file_name,
            expires_at=datetime.now(UTC).replace(microsecond=0) + timedelta(seconds=60),
        )

    def _absolute_signed_url(self, signed_url: str) -> str:
        if signed_url.startswith(("https://", "http://")):
            return signed_url
        if signed_url.startswith("/storage/v1/"):
            return f"{self._storage_url.removesuffix('/storage/v1')}{signed_url}"
        return f"{self._storage_url}/{signed_url.lstrip('/')}"

    def _headers(self, credentials: RequestCredentialContext) -> dict[str, str]:
        del credentials
        return {
            "apikey": self._publishable_key,
            "Authorization": f"Bearer {self._publishable_key}",
            "Content-Type": "application/json",
        }
