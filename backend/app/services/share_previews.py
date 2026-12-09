"""Bounded raster previews: display permission never returns an original document."""
from __future__ import annotations

import asyncio
import base64
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import BoundedSemaphore

from app.api.contracts import VersionedApiError
from app.core.constants import ErrorCode
from app.core.errors import ProcessingError
from app.services.document_raster import ImageTooLarge, open_pdf, png_bytes, rasterize_image, rasterize_page
from app.services.occ_subprocess import run_in_occ_subprocess

MAX_SOURCE_BYTES = 32 * 1024 * 1024
MAX_IMAGE_PIXELS = 40_000_000
DISPLAY_SIZE = 2048
MAX_PREVIEW_BYTES = 16 * 1024 * 1024
_render_slots = BoundedSemaphore(2)


def _render_isolated(source: bytes, mime: str, page_number: int):
    # Documents are untrusted native-decoder input. Preserve the conversion
    # worker's isolation boundary and cap both runtime and resident memory.
    with TemporaryDirectory(prefix="kyumi-share-preview-") as directory:
        try:
            return run_in_occ_subprocess(render_preview, source, mime, page_number,
                timeout_s=20, max_rss_mb=512, work_dir=Path(directory), kind="flat",
                crash_error_code=ErrorCode.PROCESSING_FAILED, label="shared drawing preview")
        except ProcessingError as error:
            raise VersionedApiError(422, "SHARE_PREVIEW_UNAVAILABLE", "This document cannot be previewed.") from error


def render_preview(source: bytes, mime: str, page_number: int) -> tuple[bytes, int]:
    if len(source) > MAX_SOURCE_BYTES:
        raise VersionedApiError(422, "SHARE_PREVIEW_TOO_LARGE", "This document is too large to preview.")
    try:
        if mime == "application/pdf":
            with open_pdf(source) as document:
                count = len(document)
                if not 0 <= page_number < count:
                    raise ValueError("Page number is out of range.")
                return png_bytes(rasterize_page(document[page_number], DISPLAY_SIZE)), count
        if mime in {"image/png", "image/jpeg", "image/webp"} and page_number == 0:
            paper = rasterize_image(source, DISPLAY_SIZE, max_pixels=MAX_IMAGE_PIXELS)
            return png_bytes(paper), 1
        raise ValueError("Image format or page number is unsupported.")
    except ImageTooLarge as error:
        raise VersionedApiError(422, "SHARE_PREVIEW_TOO_LARGE", "This image is too large to preview.") from error
    except Exception as error:
        raise VersionedApiError(422, "SHARE_PREVIEW_UNAVAILABLE", "This document cannot be previewed.") from error


def _prepare_preview(storage, link, file_version_id, entry, page_number: int):
    if (entry.get("file_size_bytes") or 0) > MAX_SOURCE_BYTES:
        raise VersionedApiError(422, "SHARE_PREVIEW_TOO_LARGE", "This document is too large to preview.")
    if not _render_slots.acquire(blocking=False):
        raise VersionedApiError(429, "SHARE_PREVIEW_BUSY", "The preview is busy. Try again shortly.")
    try:
        source = entry["source"]
        data = storage.download_from_bucket(source["bucket"], source["storage_path"])
        preview, count = _render_isolated(data, entry["mime_type"], page_number)
        if len(preview) > MAX_PREVIEW_BYTES:
            raise VersionedApiError(422, "SHARE_PREVIEW_TOO_LARGE", "This page is too large to preview.")
        # Inline derived bytes leave no untracked objects after project deletion.
        # Original documents are never signed or returned for display requests.
        return "data:image/png;base64," + base64.b64encode(preview).decode("ascii"), count
    finally:
        _render_slots.release()


async def prepare_preview(storage, link, file_version_id, entry, page_number: int):
    # The worker owns its semaphore until native work finishes, even if the
    # requester disconnects and cancels this awaiting task.
    return await asyncio.to_thread(_prepare_preview, storage, link, file_version_id, entry, page_number)
