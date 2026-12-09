"""The retained packs in the supervisor: fetching and the per-organization disk cache (design
Decisions 7 and 8, reduced to the lab bundle in cad-lab-port-v2 3.2b; Evence Wang's `bundle_data.py`
fetch, single-flight and purge plumbing, without his format's indexes).

- Every key starts with the organization: (org, digest, generation). A same-digest rebuild under a
  new generation, or the same digest in another organization, never shares an entry.
- One object per bundle, `retained.pack`, kept under `{cache_root}/{org}/{digest}/{generation}/`
  (CC22: card 6.1 unpacks it there into the lab's bundle layout and gives the lab's caches
  `{cache_root}/{org}` as their root, so `purge(org)` and the TTL cover them). The disk budget
  counts a bundle as its pack plus the members unpacked beside it (read-compressed-retained-packs).
- A downloaded zstd pack must state its decompressed size, at most MAX_PACK_BYTES, in its frame
  header, or it is refused before it is kept or counted (compress-cad-retained-pack, design
  Decision 4). The cache is wiped at every start, so every zstd pack on disk passed this check.
- Every fetch is a single-flight task per key that outlives the request that started it, with its
  own 120 s timeout, no redirects, and a temp name plus rename on disk.
- Signed links are never logged, and fetch errors never carry them (`raise ... from None`).
- A request may also carry the bundle's deviation sidecar (deliver-cad-deviation-sidecar, design Decision 6): fetched
  once per key with the same single-flight and epoch rules, at most 1 MiB, into the key's directory beside the pack,
  checked once per key, and never a reason to fail the request.
"""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, NamedTuple, Protocol

import zstandard

from app.core.observability import OperationalLogger
from app.geometry_query.contract import Sources
from app.services.cad_bundle.lab_converter import (
    DEVIATION_FILE, DEVIATION_MAX_BYTES, ZSTD_HEADER_BYTES, ZSTD_MAGIC, deviation_problem, zstd_content_size,
)

logger = OperationalLogger(__name__)

FETCH_TIMEOUT_SECONDS = 120.0
CHUNK = 1024 * 1024
PACK_NAME = "retained.pack"
# A retained pack larger than this is not downloaded (3.2b review N3), nor unpacked when its members
# total more (read-compressed-retained-packs).
MAX_PACK_BYTES = 1024 * 1024 * 1024
GZIP_MAGIC = b"\x1f\x8b"  # the first two bytes of a gzip pack
# A request waits at most this long for its deviation sidecar (deliver-cad-deviation-sidecar): a slow fetch goes on in
# the background for later requests, and this one is answered without it.
DEVIATION_WAIT_SECONDS = 2.0


class BundleKey(NamedTuple):
    org: str
    digest: str
    generation: str


class FetchFailed(Exception):
    """A fetch failed (status, network or size). Carries no URL."""

    def __init__(self, what: str) -> None:
        super().__init__(f"The bundle {what} could not be fetched.")
        self.what = what


class Warming(Exception):
    """The request's deadline passed while a fetch it needs is still running."""


class Purged(Exception):
    """The organization was purged while this work was in progress."""


# ------------------------------------------------------------------------------------------
# Fetcher (injectable)
# ------------------------------------------------------------------------------------------


@dataclass
class FetchResponse:
    status: int
    length: int  # bytes written or returned


class Fetcher(Protocol):
    async def read(self, url: str, *, limit: int) -> bytes: ...

    async def download(self, url: str, dest: Path, *, byte_range: tuple[int, int] | None = None,
                       limit: int | None = None) -> FetchResponse: ...


class HttpFetcher:
    """httpx with redirects off and no environment proxies; errors never carry the URL."""

    def __init__(self, transport: Any = None) -> None:
        import httpx

        self._client = httpx.AsyncClient(follow_redirects=False, trust_env=False, transport=transport,
                                         timeout=httpx.Timeout(FETCH_TIMEOUT_SECONDS, connect=10.0))

    async def read(self, url: str, *, limit: int) -> bytes:
        import httpx

        try:
            async with self._client.stream("GET", url) as response:
                if response.status_code != 200:
                    raise FetchFailed(f"status-{response.status_code}")
                chunks, size = [], 0
                async for chunk in response.aiter_bytes(CHUNK):
                    size += len(chunk)
                    if size > limit:
                        raise FetchFailed("too-large")
                    chunks.append(chunk)
                return b"".join(chunks)
        except httpx.HTTPError:
            raise FetchFailed("network") from None

    async def download(self, url: str, dest: Path, *, byte_range: tuple[int, int] | None = None,
                       limit: int | None = None) -> FetchResponse:
        import httpx

        headers = {"Range": f"bytes={byte_range[0]}-{byte_range[1] - 1}"} if byte_range else {}
        try:
            async with self._client.stream("GET", url, headers=headers) as response:
                if response.status_code not in (200, 206):
                    raise FetchFailed(f"status-{response.status_code}")
                declared = response.headers.get("content-length")
                if limit is not None and declared is not None and declared.isdigit() and int(declared) > limit:
                    raise FetchFailed("too-large")
                size = 0
                with open(dest, "wb") as handle:
                    async for chunk in response.aiter_bytes(CHUNK):
                        size += len(chunk)
                        if limit is not None and size > limit:
                            raise FetchFailed("too-large")
                        handle.write(chunk)
                return FetchResponse(response.status_code, size)
        except httpx.HTTPError:
            raise FetchFailed("network") from None

    async def close(self) -> None:
        await self._client.aclose()


# ------------------------------------------------------------------------------------------
# The cache
# ------------------------------------------------------------------------------------------


def unpacked_footprint(pack: Path) -> int:
    """What a retained pack takes on disk once a query child has unpacked it beside itself: the pack
    plus its members (read-compressed-retained-packs design Decision 3). A zstd pack's members weigh
    the decompressed size its frame header states (compress-cad-retained-pack design Decision 4:
    `_fetch_pack` keeps only a zstd pack that states one, so this never raises). A gzip pack's
    members weigh its trailer's ISIZE, the last 4 bytes (exact for the single-member gzip the writer
    made, under the 1 GiB cap); a plain pack's members fit in its own size, so it counts twice."""
    size = pack.stat().st_size
    with open(pack, "rb") as handle:
        head = handle.read(ZSTD_HEADER_BYTES)
        if head.startswith(ZSTD_MAGIC):
            return size + (zstd_content_size(head) or 0)
        if not head.startswith(GZIP_MAGIC):
            return 2 * size
        handle.seek(-4, os.SEEK_END)
        return size + int.from_bytes(handle.read(4), "little")


def _check_stated_size(pack: Path) -> None:
    """compress-cad-retained-pack (design Decision 4): a downloaded zstd pack whose frame header cannot be parsed is
    refused as an unusable pack; one that states no decompressed size, or one above MAX_PACK_BYTES, as too large.
    Gzip and plain packs pass. Called before the pack is kept, counted or decompressed."""
    with open(pack, "rb") as handle:
        head = handle.read(ZSTD_HEADER_BYTES)
    if not head.startswith(ZSTD_MAGIC):
        return
    try:
        stated = zstd_content_size(head)
    except zstandard.ZstdError:
        raise FetchFailed("pack") from None
    if stated is None or stated > MAX_PACK_BYTES:
        raise FetchFailed("too-large")


@dataclass
class _Disk:
    bytes: int = 0
    last_used: float = 0.0
    users: int = 0


class RetainedStore:
    def __init__(self, cache_root: Path, *, disk_cache_bytes: int, fetcher: Fetcher,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self.cache_root = Path(cache_root)
        self.disk_capacity = int(disk_cache_bytes)
        self.fetcher = fetcher
        self.clock = clock
        self.disk: dict[BundleKey, _Disk] = {}
        self._flights: dict[tuple[Any, ...], asyncio.Task[Any]] = {}
        self._epoch: dict[str, int] = {}
        self.fetch_counts: dict[str, int] = {"pack": 0, "deviation": 0}
        # Each key's deviation sidecar, once checked: True when it may be used (deliver-cad-deviation-sidecar).
        self._deviations: dict[BundleKey, bool] = {}

    # -- lifecycle ------------------------------------------------------------------------

    def wipe(self) -> None:
        """Startup: the disk cache starts empty (D36)."""
        shutil.rmtree(self.cache_root, ignore_errors=True)
        self.cache_root.mkdir(parents=True, exist_ok=True)
        (self.cache_root / "tmp").mkdir(parents=True, exist_ok=True)

    @property
    def tmp_dir(self) -> Path:
        return self.cache_root / "tmp"

    def organization_dir(self, org: str) -> Path:
        """The root the lab's Properties and cut-face caches take (CC22, `{cache_root}/{org}`)."""
        return self.cache_root / org

    def bundle_dir(self, key: BundleKey) -> Path:
        return self.cache_root / key.org / key.digest / key.generation

    def pack_path(self, key: BundleKey) -> Path:
        return self.bundle_dir(key) / PACK_NAME

    def deviation_path(self, key: BundleKey) -> Path:
        return self.bundle_dir(key) / DEVIATION_FILE

    def epoch(self, org: str) -> int:
        return self._epoch.get(org, 0)

    def keys(self) -> list[BundleKey]:
        return list(self.disk)

    # -- single flight --------------------------------------------------------------------

    async def _await(self, name: tuple[Any, ...], factory: Callable[[], Awaitable[Any]], deadline: float) -> Any:
        task = self._flights.get(name)
        if task is None:
            async def run() -> Any:
                try:
                    async with asyncio.timeout(FETCH_TIMEOUT_SECONDS):
                        return await factory()
                except TimeoutError:  # the fetch's own limit, not a request deadline
                    raise FetchFailed("timeout") from None

            task = asyncio.create_task(run())
            self._flights[name] = task

            def done(finished: asyncio.Task[Any], name: tuple[Any, ...] = name) -> None:
                if self._flights.get(name) is finished:
                    del self._flights[name]
                if not finished.cancelled():
                    finished.exception()  # retrieved: awaiters get it; nothing is logged

            task.add_done_callback(done)
        remaining = deadline - asyncio.get_running_loop().time()
        if remaining <= 0:
            raise Warming()
        try:
            return await asyncio.wait_for(asyncio.shield(task), timeout=remaining)
        except TimeoutError:
            raise Warming() from None
        except asyncio.CancelledError:
            if task.cancelled():  # a purge cancelled the fetch, not this request
                raise Purged() from None
            raise

    def _check_epoch(self, org: str, epoch: int) -> None:
        if self.epoch(org) != epoch:
            raise Purged()

    # -- the pack -------------------------------------------------------------------------

    async def fetch(self, key: BundleKey, sources: Sources, deadline: float) -> tuple[Path, bool]:
        """(the local retained pack, fetched now). A pack already on disk is served at once."""
        path = self.pack_path(key)
        if path.exists():
            entry = self.disk.setdefault(key, _Disk())
            entry.last_used = self.clock()
            return path, False
        await self._await(("pack", key), lambda: self._fetch_pack(key, sources), deadline)
        return path, True

    async def _fetch_pack(self, key: BundleKey, sources: Sources) -> None:
        epoch = self.epoch(key.org)
        self.fetch_counts["pack"] += 1
        target = self.pack_path(key)
        target.parent.mkdir(parents=True, exist_ok=True)
        temp = target.with_name(f"{PACK_NAME}.tmp-{uuid.uuid4().hex}")
        try:
            response = await self.fetcher.download(sources.retained_url, temp, limit=MAX_PACK_BYTES)
            if response.status != 200 or temp.stat().st_size == 0:
                raise FetchFailed("pack")
            _check_stated_size(temp)
            self._check_epoch(key.org, epoch)
            os.replace(temp, target)
        finally:
            temp.unlink(missing_ok=True)
        self._account(key, unpacked_footprint(target))

    # -- the deviation sidecar (deliver-cad-deviation-sidecar) ----------------------------------------------------

    async def fetch_deviation(self, key: BundleKey, sources: Sources, deadline: float) -> Path | None:
        """The request's deviation sidecar on disk, or None when the request carries none or it cannot be used.
        Fetched once per key (the pack's single flight and epoch rules, at most DEVIATION_MAX_BYTES) beside the pack,
        so the TTL sweep and the organisation purge take it with the pack; checked once per key: its envelope must
        be the build's and its `bundleId` the requested digest (the request's generation is the storage path's, so
        the sidecar's own is compared with the manifest by the converter's reader). The request waits for it at most
        DEVIATION_WAIT_SECONDS; a failed fetch is remembered for the key, as a failed check is, until the sweep or a
        purge drops it. A failure is logged `cad_query.deviation_unavailable` and the request goes on without it; it
        never raises."""
        if sources.deviation_url is None:
            return None
        path = self.deviation_path(key)
        if not path.exists():
            if self._deviations.get(key) is False:
                return None  # this key's fetch failed before
            wait = min(deadline, asyncio.get_running_loop().time() + DEVIATION_WAIT_SECONDS)
            try:
                await self._await(("deviation", key), lambda: self._fetch_deviation(key, sources), wait)
            except FetchFailed as failed:
                self._deviations[key] = False
                return self._unavailable(key, failed.what)
            except Warming:
                return self._unavailable(key, "deadline")
            except Purged:
                return self._unavailable(key, "purged")
        if key not in self._deviations:
            self._deviations[key] = self._check_deviation(key, path)
        entry = self.disk.get(key)
        if entry is not None:
            entry.last_used = self.clock()
        return path if self._deviations[key] else None

    async def _fetch_deviation(self, key: BundleKey, sources: Sources) -> None:
        epoch = self.epoch(key.org)
        self.fetch_counts["deviation"] += 1
        target = self.deviation_path(key)
        target.parent.mkdir(parents=True, exist_ok=True)
        temp = target.with_name(f"{DEVIATION_FILE}.tmp-{uuid.uuid4().hex}")
        try:
            assert sources.deviation_url is not None
            response = await self.fetcher.download(sources.deviation_url, temp, limit=DEVIATION_MAX_BYTES)
            if response.status != 200:
                raise FetchFailed(f"status-{response.status}")
            self._check_epoch(key.org, epoch)
            os.replace(temp, target)
        finally:
            temp.unlink(missing_ok=True)
        self._deviations.pop(key, None)
        self._account(key, target.stat().st_size)

    def _check_deviation(self, key: BundleKey, path: Path) -> bool:
        """Whether a fetched sidecar's envelope is the requested bundle's (logged once per key when not)."""
        try:
            problem = deviation_problem(json.loads(path.read_bytes()), key.digest)
        except (OSError, ValueError):
            problem = "invalid"
        if problem is not None:
            self._unavailable(key, problem)
        return problem is None

    @staticmethod
    def _unavailable(key: BundleKey, reason: str) -> None:
        logger.warning("The deviation sidecar is not used; the queries keep the non-analytic floor.",
                       event="cad_query.deviation_unavailable", reason=reason, organization_id=key.org)
        return None

    def _account(self, key: BundleKey, size: int) -> None:
        entry = self.disk.setdefault(key, _Disk())
        entry.bytes += size
        entry.last_used = self.clock()
        total = sum(item.bytes for item in self.disk.values())
        for other in sorted(self.disk, key=lambda k: self.disk[k].last_used):
            if total <= self.disk_capacity:
                break
            if other == key or self.disk[other].users:
                continue
            total -= self.disk[other].bytes
            self._remove_disk(other)
            logger.info("Query cache entry evicted.", event="cad_query.cache_evicted", cache="disk",
                        organization_id=other.org)

    def use(self, key: BundleKey, delta: int) -> None:
        """Hold a disk entry against eviction while a request uses it. Only an entry that exists
        is touched: a purge that removed it must not see it come back."""
        entry = self.disk.get(key)
        if entry is not None:
            entry.users = max(0, entry.users + delta)

    def _remove_disk(self, key: BundleKey) -> int:
        self._deviations.pop(key, None)
        entry = self.disk.pop(key, None)
        shutil.rmtree(self.bundle_dir(key), ignore_errors=True)
        return entry.bytes if entry else 0

    # -- expiry and purge -----------------------------------------------------------------

    def sweep(self, ttl_seconds: float) -> int:
        """Drop disk entries idle longer than the TTL; returns how many."""
        cutoff = self.clock() - ttl_seconds
        dropped = 0
        for key in [k for k, entry in self.disk.items() if entry.last_used < cutoff and not entry.users]:
            self._remove_disk(key)
            dropped += 1
        for key in [k for k in self._deviations if k not in self.disk]:  # a remembered failure without its pack
            del self._deviations[key]
        return dropped

    async def purge(self, org: str) -> int:
        """Cancel the organization's fetches and delete its directory (its packs and, from card 6.1,
        the lab's caches under it)."""
        self._epoch[org] = self.epoch(org) + 1
        tasks = [task for name, task in self._flights.items() if name[1].org == org]
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        removed = 0
        for key in [k for k in self._deviations if k.org == org]:
            del self._deviations[key]
        for key in [k for k in self.disk if k.org == org]:
            removed += self.disk.pop(key).bytes
        directory = self.organization_dir(org)
        if directory.exists():
            removed += sum(path.stat().st_size for path in directory.rglob("*") if path.is_file())
            shutil.rmtree(directory, ignore_errors=True)
        return removed

    def holds(self, org: str) -> bool:
        return any(k.org == org for k in self.disk) or self.organization_dir(org).exists()
