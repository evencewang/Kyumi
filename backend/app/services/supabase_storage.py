from __future__ import annotations

import io
from urllib.parse import quote, urljoin, urlsplit
from uuid import UUID

import httpx

from app.core.constants import ErrorCode
from app.core.errors import ProcessingError
from app.core.observability import OperationalLogger

logger = OperationalLogger(__name__, provider="supabase_storage")


def _require_organization_path(path: str, organization_id: UUID) -> None:
    """Worker storage clients reject any hinted path outside `{org}/` (plan §3 Tenancy), and any
    empty or parent segment."""
    segments = path.split("/")
    if segments[0] != str(organization_id) or len(segments) < 2 or any(
            segment in ("", ".", "..") for segment in segments):
        raise ProcessingError(
            code=ErrorCode.STORAGE_UPLOAD_FAILED,
            message="The storage path is outside the organisation's prefix.",
        )


def _is_missing_object(exc: Exception) -> bool:
    """Storage's own answer that the object is not there. storage3 raises StorageApiError with the
    response body's `statusCode` as `status` ("404" for a missing object, also when an older
    Storage server sends it with HTTP 400); a network error, a timeout or a 5xx carries no 404."""
    return str(getattr(exc, "status", "")) == "404"


# Storage refusing the uploaded object itself, which the same bytes under the same key can never get past: too large
# (413, EntityTooLarge), a type the bucket does not take (415, InvalidMimeType) or a key it does not accept
# (InvalidKey, sent as 400). Any other 400 is not enough: Storage also answers a bad token with 400 (InvalidJWT).
_REJECTED_UPLOAD_STATUSES = frozenset({"413", "415"})
_REJECTED_UPLOAD_CODES = frozenset({"EntityTooLarge", "InvalidMimeType", "InvalidKey"})


def _upload_failure_code(exc: Exception) -> ErrorCode:
    """STORAGE_UPLOAD_REJECTED when Storage refused the object itself, which the workers never retry; otherwise
    STORAGE_UPLOAD_FAILED (network, timeout, auth, a 5xx, an object already under a new-only key), which they do.
    `status` is the body's `statusCode`, or the HTTP status when the body is not JSON (a gateway's 413); `code` is
    the body's `error`."""
    code = getattr(exc, "code", None)
    if (str(getattr(exc, "status", "")) in _REJECTED_UPLOAD_STATUSES
            or (isinstance(code, str) and code in _REJECTED_UPLOAD_CODES)):
        return ErrorCode.STORAGE_UPLOAD_REJECTED
    return ErrorCode.STORAGE_UPLOAD_FAILED


def _as_reader(data: bytes) -> io.BufferedReader:
    """The upload body as a reader, which httpx sends in 64 KiB reads. Handed `bytes`, httpcore's HTTP/2 sender
    copies the unsent rest of the body for every 16 KB frame, which grows with the square of the size (seconds to
    tens of seconds for a 50 MB object; stream-storage-uploads)."""
    return io.BufferedReader(io.BytesIO(data))


class SupabaseStorageService:
    def __init__(self, url: str, service_key: str) -> None:
        self._url = f"{url.rstrip('/')}/storage/v1/"
        self._client = httpx.Client(timeout=60, follow_redirects=False,
                                    headers={"Authorization": f"Bearer {service_key}", "apikey": service_key})

    @staticmethod
    def _object_path(operation: str, bucket: str, path: str | None = None) -> str:
        base = f"{operation}/{quote(bucket, safe='')}"
        return base if path is None else f"{base}/{quote(path, safe='/')}"

    def _request(self, method: str, path: str, **kwargs) -> httpx.Response:
        response = self._client.request(method, self._url + path, **kwargs)
        if response.status_code >= 300:
            raise StorageHttpError(response)
        return response

    def _upload(self, bucket: str, path: str, data: bytes, content_type: str, *, upsert: bool) -> None:
        self._request("POST", self._object_path("object", bucket, path), headers={"x-upsert": str(upsert).lower()},
                      files={"file": (path.rsplit("/", 1)[-1], _as_reader(data), content_type)})

    def _list(self, bucket: str, prefix: str, offset: int) -> list[dict]:
        return self._request("POST", self._object_path("object/list", bucket),
                             json={"prefix": prefix, "limit": self._LIST_PAGE_SIZE, "offset": offset}).json()

    def download_from_bucket(self, bucket: str, path: str) -> bytes:
        """The object's bytes. Only Storage saying the object is missing is SOURCE_FILE_NOT_FOUND;
        any other failure (network, timeout, auth, a 5xx, Storage unable to reach its database) is
        STORAGE_READ_FAILED, which the workers retry: on 2026-10-19 a Storage outage of a few
        minutes failed three conversions permanently whose sources were in place."""
        try:
            return self._request("GET", self._object_path("object", bucket, path)).content
        except Exception as exc:
            raise ProcessingError(
                code=ErrorCode.SOURCE_FILE_NOT_FOUND if _is_missing_object(exc) else ErrorCode.STORAGE_READ_FAILED,
                message=f"Failed to download '{path}' from bucket '{bucket}'.",
                details={"exception": str(exc)},
            ) from exc

    def upload_to_bucket(
        self,
        bucket: str,
        path: str,
        data: bytes,
        *,
        content_type: str = "application/octet-stream",
    ) -> str:
        try:
            self._upload(bucket, path, data, content_type, upsert=True)
            return path
        except Exception as exc:
            raise ProcessingError(
                code=_upload_failure_code(exc),
                message=f"Failed to upload '{path}' to bucket '{bucket}'.",
                details={"exception": str(exc)},
            ) from exc

    def upload_new_to_bucket(
        self,
        bucket: str,
        path: str,
        data: bytes,
        *,
        content_type: str = "application/octet-stream",
    ) -> str:
        """Upload one backend-authorized object without replacing existing bytes."""

        try:
            self._upload(bucket, path, data, content_type, upsert=False)
            return path
        except Exception as exc:
            raise ProcessingError(
                code=_upload_failure_code(exc),
                message=f"Failed to upload '{path}' to bucket '{bucket}'.",
                details={"exception": str(exc)},
            ) from exc

    _LIST_PAGE_SIZE = 100  # the storage API's default (and documented) page limit

    def list_objects(self, bucket: str, prefix: str) -> list[str]:
        """Full paths of ALL objects directly under `prefix` (non-recursive), paginated —
        a single list() call silently caps at 100 entries, which would leave orphans when a
        prefix holds more objects than one page. Folder placeholder entries (no id) are
        skipped. Best-effort: returns what was collected on any listing failure."""
        paths: list[str] = []
        offset = 0
        while True:
            try:
                entries = self._list(bucket, prefix, offset)
            except Exception as exc:
                logger.warning("Storage listing is incomplete.", event="integration.storage_list_incomplete",
                               collected_count=len(paths), error=exc)
                return paths

            entries = entries or []
            for entry in entries:
                if isinstance(entry, dict):
                    name, entry_id = entry.get("name"), entry.get("id")
                else:
                    name, entry_id = getattr(entry, "name", None), getattr(entry, "id", None)
                if name and entry_id is not None:
                    paths.append(f"{prefix}/{name}")
            if len(entries) < self._LIST_PAGE_SIZE:
                return paths
            offset += self._LIST_PAGE_SIZE

    def delete_from_bucket(self, bucket: str, paths: list[str]) -> None:
        if not paths:
            return
        try:
            self.remove_from_bucket(bucket, paths)
        except Exception as exc:
            logger.warning("Storage cleanup is incomplete.", event="integration.storage_delete_incomplete",
                           requested_count=len(paths), error=exc)

    def list_prefix_objects(self, bucket: str, prefix: str) -> list[str]:
        """List every concrete object below one server-resolved Storage prefix."""

        paths: list[str] = []
        pending = [prefix.rstrip("/")]
        while pending:
            current = pending.pop()
            offset = 0
            while True:
                entries = self._list(bucket, current, offset) or []
                for entry in entries:
                    if isinstance(entry, dict):
                        name, entry_id = entry.get("name"), entry.get("id")
                    else:
                        name = getattr(entry, "name", None)
                        entry_id = getattr(entry, "id", None)
                    if not name:
                        continue
                    path = f"{current}/{name}"
                    if entry_id is None:
                        pending.append(path)
                    else:
                        paths.append(path)
                if len(entries) < self._LIST_PAGE_SIZE:
                    break
                offset += self._LIST_PAGE_SIZE
        return paths

    def copy_within_bucket(self, bucket: str, from_path: str, to_path: str, *, organization_id: UUID) -> str:
        """Copy one object to another key of the same bucket, inside one organisation's prefix
        (reuse-identical-cad-bundles): `copied`, or `exists` when the destination is already there
        (the copy never overwrites: no `x-upsert`). A path outside `{organization_id}/` is refused
        before any call; a missing source is SOURCE_FILE_NOT_FOUND."""

        _require_organization_path(from_path, organization_id)
        _require_organization_path(to_path, organization_id)
        try:
            self._request("POST", "object/copy", json={"bucketId": bucket, "sourceKey": from_path, "destinationKey": to_path})
            return "copied"
        except Exception as exc:
            if str(getattr(exc, "status", "")) == "409":
                return "exists"
            raise ProcessingError(
                code=ErrorCode.SOURCE_FILE_NOT_FOUND if _is_missing_object(exc) else ErrorCode.STORAGE_UPLOAD_FAILED,
                message=f"Failed to copy '{from_path}' in bucket '{bucket}'.",
                details={"exception": str(exc)},
            ) from exc

    def object_size(self, bucket: str, path: str, *, organization_id: UUID) -> int:
        """The stored size of one object inside one organisation's prefix (refused before any call
        outside `{organization_id}/`)."""

        _require_organization_path(path, organization_id)
        try:
            info = self._request("GET", self._object_path("object/info", bucket, path)).json()
            return int(info["size"])
        except Exception as exc:
            raise ProcessingError(
                code=ErrorCode.STORAGE_UPLOAD_FAILED,
                message=f"Failed to read the size of '{path}' in bucket '{bucket}'.",
                details={"exception": str(exc)},
            ) from exc

    def remove_from_bucket(self, bucket: str, paths: list[str]) -> None:
        """Remove exact backend-authorized paths and surface provider failures."""

        if paths:
            self._request("DELETE", self._object_path("object", bucket), json={"prefixes": paths})

    def create_signed_url(
        self, bucket: str, path: str, expires_in: int = 3600, *, download: bool = False
    ) -> str:
        """A signed link to one stored object. `download` makes the store
        serve it as an attachment, never inline: what a file of type `other`
        takes, since nothing renders it and its bytes are the caller's
        (R336)."""

        options = {"expiresIn": str(expires_in), **({"download": True} if download else {})}
        result = self._request("POST", self._object_path("object/sign", bucket, path), json=options).json()
        relative = result.get("signedURL") or result["signedUrl"]
        url = urljoin(self._url, relative.lstrip("/"))
        if urlsplit(url).netloc != urlsplit(self._url).netloc or urlsplit(url).scheme != urlsplit(self._url).scheme:
            raise ValueError("Blob service returned a signed URL on a different origin")
        if download:
            url += "&download=" if urlsplit(url).query else "?download="
        return url


class StorageHttpError(Exception):
    def __init__(self, response: httpx.Response) -> None:
        try:
            payload = response.json()
        except ValueError:
            payload = {}
        if not isinstance(payload, dict):
            payload = {}
        self.status = str(payload.get("statusCode", response.status_code))
        code = payload.get("error")
        self.code = code if isinstance(code, str) and len(code) <= 64 else "storage_error"
        super().__init__(f"Storage request failed ({self.status})")
