"""A warm query child: spawned once, then serves one job at a time over a pipe.

The result and exit discipline follows `app/services/occ_subprocess.py`: `faulthandler` is on and
logging goes to stderr, a child that keeps control sends exactly one `{v, kind: ok|error, payload}`
reply per job, and a Python exception inside one query becomes that query's `unavailable` failure.
An EOF or a non-zero exit is therefore a native death. Before each query it reports the query's
start, which is how the supervisor charges deaths to parts (the poison breaker).

Evence Wang's child protocol (cad-port/implementation), imported in cad-lab-port-v2 card 3.2b
without his operations. Card 6.1 fills `run_query`: the job's retained pack is unpacked once into
the lab's bundle layout beside it (`{cache_root}/{org}/{digest}/{generation}/bundles/{bundleId}/`)
and the lab's `measure.measure()` answers with that root, the lab's Properties and cut-face caches
under `{cache_root}/{org}` (CC22) and this child's warm shape cache (the lab's `shapes` parameter,
keyed (bundleId, partId, sha256), bounded by CAD_QUERY_LRU_MB). The lab's maths is untouched (EK3B,
Z2A): its answer, or its own refusal (`{ok: false, code, error}`), goes back unchanged under the
envelope's id and op. The test-only operations work as before.
"""

from __future__ import annotations

import gc
import json
import logging
import os
import re
import shutil
import signal
import sys
import tarfile
import threading
import time
import uuid
from collections import OrderedDict
from pathlib import Path
from typing import Any, Callable

RESULT_VERSION = 1
IDLE_SWEEP_SECONDS = 60.0
BUNDLES_DIR = "bundles"  # the lab's layout: <root>/bundles/<bundleId>/{manifest.json, part-N.brep}
PACK_MEMBER = re.compile(r"index\.json|manifest\.json|part-[0-9]+\.brep")
DEFAULT_LRU_BYTES = 600 * 1024 * 1024

logger = logging.getLogger("app.geometry_query.child")
_HOG: list[bytearray] = []  # test_hog keeps its allocation alive here
_SHAPES: "ShapeCache | None" = None  # this child's warm shape cache, made in child_main


class ShapeCache:
    """The lab's `shapes` parameter (L36): loaded and verified parts keyed (bundleId, partId,
    sha256), kept between requests and bounded by bytes (each part weighs its B-rep file); the
    least recently used part goes first. Counts the hits and misses of the query in progress.
    A part's file name comes from the bundle's manifest through the lab's kept manifest, which
    `run_query` turns on (off, each stored part would parse the manifest again)."""

    def __init__(self, limit_bytes: int) -> None:
        self.limit = max(int(limit_bytes), 0)
        self._items: OrderedDict[tuple[str, str, str], Any] = OrderedDict()
        self._weights: dict[tuple[str, str, str], int] = {}
        self.bytes = 0
        self._directory: Path | None = None
        self.stats: dict[str, Any] = {}

    def prepare(self, directory: Path, stats: dict[str, Any]) -> None:
        self._directory, self.stats = directory, stats

    def __contains__(self, key: object) -> bool:
        held = key in self._items
        self.stats["hits" if held else "misses"] = self.stats.get("hits" if held else "misses", 0) + 1
        return held

    def __getitem__(self, key: tuple[str, str, str]) -> Any:
        self._items.move_to_end(key)
        return self._items[key]

    def __setitem__(self, key: tuple[str, str, str], shape: Any) -> None:
        weight = 0
        if self._directory is not None:
            from kyumi_cad_service.resolver import bundle_manifest

            manifest = bundle_manifest(self._directory)
            part = manifest.get("parts", {}).get(key[1]) if isinstance(manifest, dict) else None
            if isinstance(part, dict) and isinstance(part.get("file"), str):
                try:
                    weight = (self._directory / part["file"]).stat().st_size
                except OSError:
                    weight = 0
        if key in self._items:
            self.bytes -= self._weights.pop(key, 0)
            del self._items[key]
        while self._items and self.bytes + weight > self.limit:
            oldest, _ = self._items.popitem(last=False)
            self.bytes -= self._weights.pop(oldest, 0)
        self._items[key] = shape
        self._weights[key] = weight
        self.bytes += weight

    def __len__(self) -> int:
        return len(self._items)


def unpack_pack(pack: Path, bundle_id: str) -> Path:
    """The lab's bundle root for a retained pack: `<pack dir>/bundles/`, holding `<bundleId>/` with
    the pack's manifest and parts. Unpacked once (a second child that races loses its copy), in one
    sequential pass over a zstd, a gzip or a plain pack (`lab_converter.open_retained_tar`,
    compress-cad-retained-pack); only the pack's own member names are taken, through tarfile's data
    filter, and a pack whose members total more than a downloaded pack may weigh is refused. A zstd
    pack is read to its frame's end and must give the size its header states (read from the file's
    first bytes), so a frame whose content fails its checksum or ends short is refused. The bundle id
    is checked against the pack's small `index.json`, never by parsing the manifest
    (read-cad-manifest-once): every pack carries one, and a pack without it, or without its manifest,
    is not the requested bundle. A refused pack leaves nothing unpacked. Returns the root."""
    from app.geometry_query.retained import MAX_PACK_BYTES
    from app.services.cad_bundle.lab_converter import (
        ZSTD_HEADER_BYTES, ZSTD_MAGIC, open_retained_tar, zstd_content_size,
    )

    root = pack.parent / BUNDLES_DIR
    target = root / bundle_id
    if (target / "manifest.json").is_file():
        return root
    temp = pack.parent / f".unpack-{uuid.uuid4().hex}"
    taken = 0

    def pack_member(member: tarfile.TarInfo, path: str) -> tarfile.TarInfo | None:
        nonlocal taken
        if not (member.isfile() and PACK_MEMBER.fullmatch(member.name)):
            return None  # skipped: read past, never written
        taken += member.size
        if taken > MAX_PACK_BYTES:
            raise ValueError("The retained pack unpacks to more than the pack size limit.")
        return tarfile.data_filter(member, path)

    try:
        with open(pack, "rb") as handle:
            head = handle.read(ZSTD_HEADER_BYTES)
            handle.seek(0)
            stated = zstd_content_size(head) if head.startswith(ZSTD_MAGIC) else None
            with open_retained_tar(handle, content_size=stated) as archive:
                archive.extractall(temp, filter=pack_member)
        try:
            index = json.loads((temp / "index.json").read_text())
        except (OSError, ValueError):
            index = None
        if (not isinstance(index, dict) or index.get("bundleId") != bundle_id
                or not (temp / "manifest.json").is_file()):
            raise ValueError("The retained pack is not the requested bundle.")
        root.mkdir(parents=True, exist_ok=True)
        try:
            os.rename(temp, target)
        except OSError:
            if not (target / "manifest.json").is_file():
                raise
    finally:
        shutil.rmtree(temp, ignore_errors=True)
    return root


def self_rss_mb() -> float | None:
    """VmRSS of this process from /proc (Linux, production); None elsewhere."""
    try:
        with open("/proc/self/status", encoding="ascii", errors="replace") as handle:
            for line in handle:
                if line.startswith("VmRSS:"):
                    return int(line.split()[1]) / 1024.0
    except (OSError, ValueError, IndexError):
        return None
    return None


def _test_op(query: dict[str, Any]) -> dict[str, Any]:
    op = query["op"]
    if op == "test_sleep":
        if query.get("ignoreSigterm"):
            signal.signal(signal.SIGTERM, signal.SIG_IGN)
        time.sleep(float(query.get("seconds", 1.0)))
        return {"status": "complete"}
    if op == "test_hog":
        block = bytearray(int(query.get("mb", 64)) * 1024 * 1024)
        for offset in range(0, len(block), 4096):
            block[offset] = 1
        _HOG.append(block)
        time.sleep(0.8)  # long enough for the supervisor's 250 ms watchdog to see it busy
        return {"status": "complete"}
    raise RuntimeError("test_raise")


def run_query(query: dict[str, Any], key: tuple[str, str, str], pack: str | None, stats: dict[str, Any],
              *, test_ops: bool, deviation: str | None = None) -> dict[str, Any]:
    """One query's result record; never raises. `deviation`: this job's deviation sidecar on disk, or None
    (deliver-cad-deviation-sidecar): its measured face deviations set this query's on-face windows only."""
    from app.geometry_query.contract import NOT_MEASURED, NOT_WIRED, QueryRefused, lab_request, query_failure

    query_id, op = query["id"], query["op"]
    try:
        if test_ops and isinstance(op, str) and op.startswith("test_"):
            return {"id": query_id, "op": op, "ok": True, **_test_op(query)}
        if pack is None:
            return query_failure(query_id, op, "unavailable", NOT_WIRED, reason="no-pack")
        from kyumi_cad_service.measure import measure
        from kyumi_cad_service.resolver import MeasurementError, keep_manifests, manifest_parse_seconds

        keep_manifests(True)  # read-cad-manifest-once: a warm query reads no manifest
        parsed_before = manifest_parse_seconds()
        digest = key[1]
        pack_path = Path(pack)
        decode_started = time.perf_counter()
        root = unpack_pack(pack_path, digest)
        stats["decodeMs"] = (time.perf_counter() - decode_started) * 1000
        cache = _SHAPES if _SHAPES is not None else ShapeCache(DEFAULT_LRU_BYTES)
        cache.prepare(root / digest, stats)
        # The lab's caches under the organization's root (CC22): pack = {root}/{org}/{digest}/{generation}/retained.pack
        organization_root = pack_path.parents[2]
        compute_started = time.perf_counter()
        try:
            result = measure(str(root), lab_request(query), cache_root=str(organization_root), shapes=cache,
                             **({"deviation_path": deviation} if deviation is not None else {}))
        except MeasurementError as error:
            extra = {name: getattr(error, name) for name in ("reason", "entity") if getattr(error, name, None) is not None}
            return query_failure(query_id, op, str(error.code), str(error), **extra)
        finally:
            stats["computeMs"] = (time.perf_counter() - compute_started) * 1000
            stats["manifestMs"] = (manifest_parse_seconds() - parsed_before) * 1000
            if stats["manifestMs"] > 0:
                # The kept manifest's objects leave the cyclic collector's walks: a full collection over a kept Garlic
                # manifest takes about 0.27 s otherwise. Acyclic, it is still freed by reference counting when dropped.
                gc.freeze()
        return {"id": query_id, "op": op, **result}
    except QueryRefused as refused:
        return refused.result(query_id, op)
    except Exception as error:  # noqa: BLE001 - a Python failure is this query's alone
        logger.warning("Query failed in the geometry child. event=cad_query.child_query_failed error_class=%s",
                       type(error).__name__)
        return query_failure(query_id, op, "unavailable", NOT_MEASURED)


def run_job(job: dict[str, Any], send: Callable[[dict[str, Any]], None], *, test_ops: bool) -> dict[str, Any]:
    from app.services.occ_subprocess import _maybe_inject_test_fault

    key = tuple(job["key"])
    pack = job.get("pack")
    deviation = job.get("deviation")
    results = []
    for query in job["queries"]:
        send({"t": "start", "job": job["job"], "slot": query["slot"]})
        _maybe_inject_test_fault()  # KYUMI_OCC_TEST_SIGNAL: a controlled native death (tests only)
        stats = {"decodeMs": 0.0, "computeMs": 0.0, "manifestMs": 0.0, "hits": 0, "misses": 0, "measureHits": 0,
                 "measureMisses": 0}
        started = time.perf_counter()
        record = run_query(query, key, pack, stats, test_ops=test_ops, deviation=deviation)
        stats["computeMs"] = stats["computeMs"] or (time.perf_counter() - started) * 1000
        results.append({"slot": query["slot"], "result": record, "stats": stats})
    return {"results": results, "rssMb": self_rss_mb()}


# ------------------------------------------------------------------------------------------
# Process entry
# ------------------------------------------------------------------------------------------


def child_main(conn: Any, config: dict[str, Any]) -> None:
    """Spawn entry. Pre-imports the kernel when present, reports ready, then serves jobs until told
    to stop."""
    import faulthandler

    logging.basicConfig(stream=sys.stderr, level=logging.WARNING)
    faulthandler.enable()
    # Keep signed links out of any library log in this process too.
    for name in ("httpx", "httpcore"):
        logging.getLogger(name).setLevel(logging.WARNING)
    started = time.perf_counter()
    global _SHAPES
    if config.get("preload", True):
        try:
            import OCC.Core.BRep  # noqa: F401 - warm the kernel
            import kyumi_cad_service.measure  # noqa: F401 - and the lab's measuring code (6.1)
        except ImportError:
            pass
    _SHAPES = ShapeCache(int(config.get("lru_bytes", DEFAULT_LRU_BYTES)))
    test_ops = bool(config.get("test_ops"))
    lock = threading.Lock()
    # The lab's caches under the organization root expire with the supervisor's sweep (ttl_seconds).

    def send(message: dict[str, Any]) -> None:
        with lock:
            conn.send(message)

    send({"t": "ready", "pid": os.getpid(), "rssMb": self_rss_mb(),
          "importMs": round((time.perf_counter() - started) * 1000, 1)})
    while True:
        try:
            if not conn.poll(IDLE_SWEEP_SECONDS):
                continue
            message = conn.recv()
        except (EOFError, OSError):
            break
        kind = message.get("t") if isinstance(message, dict) else None
        if kind == "stop":
            break
        if kind != "job":
            continue
        try:
            payload = run_job(message, send, test_ops=test_ops)
            reply = {"t": "result", "job": message.get("job"), "v": RESULT_VERSION, "kind": "ok", "payload": payload}
        except BaseException as error:  # noqa: BLE001 - one structured reply per job, always
            reply = {"t": "result", "job": message.get("job"), "v": RESULT_VERSION, "kind": "error",
                     "payload": {"errorClass": type(error).__name__}}
        send(reply)
    try:
        conn.close()
    except OSError:
        pass
