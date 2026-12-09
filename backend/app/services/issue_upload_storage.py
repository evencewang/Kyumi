"""Bounded verification and exact-byte writes; no cleanup authority lives here."""

from __future__ import annotations

import base64
import hashlib
import json
import tempfile
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import BinaryIO, Protocol
from urllib.parse import parse_qs, urlsplit

import httpx

from app.services.thread_attachments import (
    AttachmentStorageError,
    SignedStorageCapability,
    SupabaseAttachmentStorageCapabilities,
)


@dataclass
class VerifiedUpload:
    stream: BinaryIO
    checksum_sha256: str
    size_bytes: int

    def close(self) -> None:
        self.stream.close()


class IssueUploadStorage(Protocol):
    async def sign(
        self, key: str, max_grant_seconds: int
    ) -> SignedStorageCapability: ...
    async def verify(
        self, key: str, *, size_bytes: int, content_type: str, checksum_sha256: str
    ) -> VerifiedUpload: ...
    async def write(
        self, key: str, upload: VerifiedUpload, content_type: str
    ) -> None: ...


def signature_matches(prefix: bytes, content_type: str) -> bool:
    if content_type == "image/png":
        return prefix.startswith(b"\x89PNG\r\n\x1a\n")
    if content_type == "image/jpeg":
        return prefix.startswith(b"\xff\xd8\xff")
    return (
        content_type == "image/webp"
        and prefix[:4] == b"RIFF"
        and prefix[8:12] == b"WEBP"
    )


def capability_expiry(url: str, max_seconds: int) -> datetime:
    """Read the expiry returned by the trusted exact-origin signing response, never a client token."""
    try:
        token = parse_qs(urlsplit(url).query)["token"][0]
        segment = token.split(".")[1]
        payload = json.loads(
            base64.urlsafe_b64decode(segment + "=" * (-len(segment) % 4))
        )
        expiry = payload["exp"]
        if type(expiry) is not int:
            raise ValueError()
        result = datetime.fromtimestamp(expiry, UTC)
        delta = (result - datetime.now(UTC)).total_seconds()
        if delta <= 0 or delta > max_seconds + 60:
            raise ValueError()
        return result
    except (KeyError, IndexError, ValueError, TypeError, OverflowError) as error:
        raise AttachmentStorageError(502, "storage_invalid_capability") from error


class SupabaseIssueUploadStorage:
    def __init__(
        self,
        *,
        supabase_url: str,
        gateway_api_key: str,
        transport: httpx.AsyncBaseTransport | None = None,
    ):
        self._base = SupabaseAttachmentStorageCapabilities(
            supabase_url=supabase_url, gateway_api_key=gateway_api_key
        )
        self._headers = {
            "Authorization": f"Bearer {gateway_api_key}",
            "apikey": gateway_api_key,
        }
        self._transport = transport
        if transport is not None:

            async def requester(method, url, **kwargs):
                async with httpx.AsyncClient(
                    transport=transport, follow_redirects=False
                ) as client:
                    return await client.request(method, url, **kwargs)

            self._base._requester = requester

    def __repr__(self) -> str:
        return "SupabaseIssueUploadStorage(credentials=<redacted>)"

    async def sign(self, key: str, max_grant_seconds: int) -> SignedStorageCapability:
        # The existing adapter supports both gateway sb_secret keys and legacy service JWTs.
        grant = await self._base.create_signed_upload(
            None,
            storage_path=key,
            usable_until=datetime.now(UTC),  # type: ignore[arg-type]
        )
        expected_path = urlsplit(self._base._object_url("object/upload/sign", key)).path
        if urlsplit(grant.url).path != expected_path:
            raise AttachmentStorageError(502, "storage_invalid_capability")
        return SignedStorageCapability(
            grant.url,
            capability_expiry(grant.url, max_grant_seconds),
            grant.required_headers,
        )

    async def verify(
        self, key: str, *, size_bytes: int, content_type: str, checksum_sha256: str
    ) -> VerifiedUpload:
        spool = tempfile.SpooledTemporaryFile(max_size=1024 * 1024, mode="w+b")
        digest = hashlib.sha256()
        total = 0
        prefix = b""
        try:
            async with httpx.AsyncClient(
                timeout=30, follow_redirects=False, transport=self._transport
            ) as client:
                async with client.stream(
                    "GET", self._base._object_url("object", key), headers=self._headers
                ) as response:
                    if response.status_code != 200:
                        raise AttachmentStorageError(502, "storage_read_failed")
                    if (
                        response.headers.get("content-type", "")
                        .split(";", 1)[0]
                        .strip()
                        .lower()
                        != content_type
                    ):
                        raise AttachmentStorageError(422, "upload_content_mismatch")
                    async for chunk in response.aiter_bytes(chunk_size=65536):
                        total += len(chunk)
                        if total > min(size_bytes, 50 * 1024 * 1024):
                            raise AttachmentStorageError(422, "upload_size_mismatch")
                        prefix = (prefix + chunk)[:12]
                        digest.update(chunk)
                        spool.write(chunk)
            if total != size_bytes:
                raise AttachmentStorageError(422, "upload_size_mismatch")
            if (
                not signature_matches(prefix, content_type)
                or digest.hexdigest() != checksum_sha256
            ):
                raise AttachmentStorageError(422, "upload_content_mismatch")
            spool.seek(0)
            return VerifiedUpload(spool, digest.hexdigest(), total)
        except httpx.HTTPError as error:
            spool.close()
            raise AttachmentStorageError(503, "storage_read_unavailable") from error
        except BaseException:
            spool.close()
            raise

    async def write(self, key: str, upload: VerifiedUpload, content_type: str) -> None:
        async def body():
            upload.stream.seek(0)
            while chunk := upload.stream.read(65536):
                yield chunk

        try:
            async with httpx.AsyncClient(
                timeout=30, follow_redirects=False, transport=self._transport
            ) as client:
                response = await client.post(
                    self._base._object_url("object", key),
                    headers={
                        **self._headers,
                        "Content-Type": content_type,
                        "x-upsert": "false",
                        "Content-Length": str(upload.size_bytes),
                    },
                    content=body(),
                )
            if response.status_code not in (200, 201):
                raise AttachmentStorageError(502, "storage_write_failed")
        except httpx.HTTPError as error:
            raise AttachmentStorageError(503, "storage_write_unknown") from error
