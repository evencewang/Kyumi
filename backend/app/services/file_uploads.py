from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping
from contextlib import suppress
from datetime import UTC, datetime, timedelta
import hashlib
from time import perf_counter
from typing import Any
from urllib.parse import quote, urljoin, urlsplit
from uuid import UUID

import httpx

from app.auth import RequestCredentialContext
from app.core.observability import OperationalLogger
from app.schemas.file_uploads import (
    SignedDownloadProjection,
    SignedUploadProjection,
)


SIGNED_DOWNLOAD_SECONDS = 300
# Per-request timeouts on the instance's one client: JSON calls, and a whole-object hash read.
_JSON_TIMEOUT_SECONDS = 20.0
_HASH_TIMEOUT_SECONDS = 120.0
logger = OperationalLogger(__name__, provider="supabase_storage")
HttpRequester = Callable[..., Awaitable[httpx.Response]]


class SealedObjectMetadata(dict[str, Any]):
    """The committed object's metadata as `seal` stores it. `hash_ms`, the time the checksum
    read took, rides beside the mapping as an attribute, so it never enters `object_metadata`."""

    hash_ms: int | None = None


class FileUploadStorageError(RuntimeError):
    def __init__(self, status_code: int, code: str) -> None:
        super().__init__("File upload storage request failed.")
        self.status_code = status_code
        self.code = code


class SupabaseFileUploadStorage:
    """Exact-path upload grants with verified final-object lifecycle operations."""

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
        # One pooled client per instance (the instances are process singletons), so calls reuse
        # their connection instead of paying a new TLS handshake each. Opened on first use.
        self._client: httpx.AsyncClient | None = None

    async def aclose(self) -> None:
        """Close the pooled client, if it was ever opened."""
        client, self._client = self._client, None
        if client is not None:
            await client.aclose()

    def _http(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(
                timeout=_JSON_TIMEOUT_SECONDS, follow_redirects=False
            )
        return self._client

    def __repr__(self) -> str:
        return (
            "SupabaseFileUploadStorage("
            f"storage_url={self._storage_url!r}, gateway_api_key=<redacted>)"
        )

    async def create_signed_upload(
        self,
        credentials: RequestCredentialContext,
        *,
        bucket: str,
        path: str,
        expires_at: datetime,
    ) -> SignedUploadProjection:
        payload = await self._request(
            "POST",
            self._object_url("object/upload/sign", bucket, path),
            credentials=credentials,
            extra_headers={"x-upsert": "false"},
        )
        if not isinstance(payload, Mapping) or not isinstance(payload.get("url"), str):
            raise FileUploadStorageError(502, "storage_invalid_response")
        return SignedUploadProjection(
            reservation_id=UUID(int=0),
            signed_upload_url=self._absolute_provider_url(str(payload["url"])),
            expires_at=expires_at,
            required_headers={},
        )

    async def create_signed_download(
        self,
        credentials: RequestCredentialContext,
        *,
        bucket: str,
        path: str,
        draft_file_id: UUID,
        file_name: str,
    ) -> SignedDownloadProjection:
        payload = await self._request(
            "POST",
            self._object_url("object/sign", bucket, path),
            credentials=credentials,
            json={"expiresIn": str(SIGNED_DOWNLOAD_SECONDS), "download": file_name},
        )
        provider_url = (
            payload.get("signedURL", payload.get("signedUrl"))
            if isinstance(payload, Mapping)
            else None
        )
        if not isinstance(provider_url, str) or not provider_url:
            raise FileUploadStorageError(502, "storage_invalid_response")
        return SignedDownloadProjection(
            draft_file_id=draft_file_id,
            file_name=file_name,
            signed_download_url=self._absolute_provider_url(provider_url),
            expires_at=datetime.now(UTC).replace(microsecond=0)
            + timedelta(seconds=SIGNED_DOWNLOAD_SECONDS),
        )

    async def seal(
        self,
        *,
        bucket: str,
        path: str,
        expected_size: int,
        expected_content_type: str,
        expected_checksum_sha256: str,
    ) -> SealedObjectMetadata:
        committed = await self._info(bucket, path)
        self._validate_object(committed, expected_size, expected_content_type)
        started = perf_counter()
        committed_checksum = await self._sha256(bucket, path)
        hash_ms = round((perf_counter() - started) * 1000)
        if committed_checksum != expected_checksum_sha256:
            raise FileUploadStorageError(409, "object_metadata_mismatch")
        sealed = SealedObjectMetadata(
            _stored_metadata(committed) | {"content_sha256": committed_checksum}
        )
        sealed.hash_ms = hash_ms
        return sealed

    async def copy_verified(
        self,
        *,
        source_bucket: str,
        source_path: str,
        destination_bucket: str,
        destination_path: str,
        expected_size: int,
        expected_content_type: str,
        expected_checksum_sha256: str,
    ) -> dict[str, Any]:
        """Copy a sealed draft object into place without reading its bytes again.

        The source path is unique to its reservation, signed uploads never overwrite
        (`x-upsert: false`), and `seal` already hashed exactly these bytes, so the digest is
        the expected one. Storage copies server-side and byte-exact, so the destination's size
        and content type are the whole check (speed-up-upload-storage Decision 1).
        """
        destination = await self._info(
            destination_bucket, destination_path, missing_ok=True
        )
        if destination is None:
            try:
                await self._request(
                    "POST",
                    f"{self._storage_url}/object/copy",
                    json={
                        "bucketId": source_bucket,
                        "sourceKey": source_path,
                        "destinationBucket": destination_bucket,
                        "destinationKey": destination_path,
                    },
                )
            except FileUploadStorageError as error:
                if error.status_code != 409 or error.code != "storage_conflict":
                    raise
                logger.info("Storage copy conflicted; verifying the current destination.",
                            event="integration.upload_copy_conflict", outcome="verification_pending")
                # Another retry may have won the copy race. Its object is accepted only
                # after the same size and content-type check.
                destination = await self._info(
                    destination_bucket, destination_path, missing_ok=True
                )
                if destination is None:
                    raise
            else:
                destination = await self._info(destination_bucket, destination_path)
        assert destination is not None
        self._validate_object(destination, expected_size, expected_content_type)
        return _stored_metadata(destination) | {"content_sha256": expected_checksum_sha256}

    async def remove(self, *, bucket: str, path: str) -> None:
        await self._request(
            "DELETE",
            f"{self._storage_url}/object/{quote(bucket, safe='')}",
            json={"prefixes": [path]},
        )

    async def _info(
        self,
        bucket: str,
        path: str,
        *,
        missing_ok: bool = False,
    ) -> Mapping[str, Any] | None:
        payload = await self._request(
            "GET",
            self._object_url("object/info", bucket, path),
            missing_ok=missing_ok,
        )
        if payload is None:
            return None
        if not isinstance(payload, Mapping):
            raise FileUploadStorageError(502, "storage_invalid_response")
        return payload

    async def _sha256(self, bucket: str, path: str) -> str:
        url = self._object_url("object/authenticated", bucket, path)
        token = self._gateway_api_key
        headers = {
            "Authorization": f"Bearer {token}",
            "apikey": token,
            "X-Client-Info": "kyumi-restapi-file-uploads",
        }
        digest = hashlib.sha256()
        try:
            if self._requester is None:
                async with self._http().stream(
                    "GET", url, headers=headers, timeout=_HASH_TIMEOUT_SECONDS
                ) as response:
                    if response.status_code >= 400:
                        raise FileUploadStorageError(
                            response.status_code if response.status_code < 500 else 503,
                            "object_not_found"
                            if response.status_code == 404
                            else "storage_unavailable",
                        )
                    async for chunk in response.aiter_bytes():
                        digest.update(chunk)
            else:
                response = await self._requester("GET", url, headers=headers)
                if response.status_code >= 400:
                    raise FileUploadStorageError(
                        response.status_code if response.status_code < 500 else 503,
                        "object_not_found"
                        if response.status_code == 404
                        else "storage_unavailable",
                    )
                digest.update(response.content)
        except FileUploadStorageError as error:
            logger.warning("Storage hash read failed.", event="integration.upload_hash_failed",
                           status=error.status_code, error_code=error.code)
            raise
        except httpx.TimeoutException as error:
            logger.warning("Storage hash read timed out.", event="integration.upload_hash_timeout")
            raise FileUploadStorageError(504, "storage_timeout") from error
        except httpx.HTTPError as error:
            logger.warning("Storage hash transport failed.", event="integration.upload_hash_transport_failed")
            raise FileUploadStorageError(503, "storage_unavailable") from error
        return digest.hexdigest()

    @staticmethod
    def _validate_object(
        payload: Mapping[str, Any],
        expected_size: int,
        expected_content_type: str,
    ) -> None:
        size = payload.get("size")
        content_type = payload.get("content_type")
        try:
            size_matches = int(size) == expected_size
        except (TypeError, ValueError):
            size_matches = False
        if not size_matches or content_type != expected_content_type:
            raise FileUploadStorageError(409, "object_metadata_mismatch")

    def _object_url(self, operation: str, bucket: str, path: str) -> str:
        return (
            f"{self._storage_url}/{operation}/"
            f"{quote(bucket, safe='')}/{quote(path, safe='/')}"
        )

    def _absolute_provider_url(self, provider_url: str) -> str:
        candidate = urljoin(f"{self._storage_url}/", provider_url.lstrip("/"))
        expected = urlsplit(self._storage_url)
        actual = urlsplit(candidate)
        if (actual.scheme, actual.netloc) != (expected.scheme, expected.netloc):
            raise FileUploadStorageError(502, "storage_invalid_response")
        return candidate

    async def _request(
        self,
        method: str,
        url: str,
        *,
        credentials: RequestCredentialContext | None = None,
        json: Mapping[str, Any] | None = None,
        extra_headers: Mapping[str, str] | None = None,
        missing_ok: bool = False,
    ) -> Mapping[str, Any] | list[Any] | None:
        # Storage grants are minted by the backend after the request principal has
        # passed capability authorization. Never pass the browser bearer token to
        # Storage or make object policy part of the command's authority boundary.
        del credentials
        token = self._gateway_api_key
        headers = {
            "Authorization": f"Bearer {token}",
            "apikey": self._gateway_api_key,
            "X-Client-Info": "kyumi-restapi-file-uploads",
            **dict(extra_headers or {}),
        }
        try:
            if self._requester is None:
                response = await self._http().request(
                    method, url, headers=headers, json=json, timeout=_JSON_TIMEOUT_SECONDS
                )
            else:
                response = await self._requester(
                    method, url, headers=headers, json=json
                )
        except httpx.TimeoutException as error:
            logger.warning("Storage request timed out.", event="integration.upload_request_timeout")
            raise FileUploadStorageError(504, "storage_timeout") from error
        except httpx.HTTPError as error:
            logger.warning("Storage request transport failed.", event="integration.upload_transport_failed")
            raise FileUploadStorageError(503, "storage_unavailable") from error

        if missing_ok and response.status_code in {400, 404}:
            with suppress(ValueError):
                missing = response.json()
                if isinstance(missing, Mapping) and (
                    str(missing.get("statusCode")) == "404"
                    or missing.get("error") == "not_found"
                ):
                    return None
        if response.status_code >= 400:
            code = (
                "storage_forbidden"
                if response.status_code in {401, 403}
                else "object_not_found"
                if response.status_code == 404
                else "storage_conflict"
                if response.status_code == 409
                else "storage_unavailable"
            )
            logger.warning("Storage request failed.", event="integration.upload_request_failed",
                           status=response.status_code, error_code=code)
            raise FileUploadStorageError(
                response.status_code if response.status_code < 500 else 503,
                code,
            )
        if not response.content:
            return {}
        try:
            payload = response.json()
        except ValueError as error:
            logger.warning("Storage response is not JSON.", event="integration.upload_invalid_response")
            raise FileUploadStorageError(502, "storage_invalid_response") from error
        if not isinstance(payload, (Mapping, list)):
            logger.warning("Storage response has an invalid shape.", event="integration.upload_invalid_response")
            raise FileUploadStorageError(502, "storage_invalid_response")
        return payload


def _stored_metadata(payload: Mapping[str, Any]) -> dict[str, Any]:
    return {
        key: payload.get(key)
        for key in ("id", "version", "etag", "size", "content_type", "last_modified")
        if payload.get(key) is not None
    }
