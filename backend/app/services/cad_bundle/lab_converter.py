"""The lab converter inside the CAD bundle worker (cad-lab-port-v2 card 3.3a; design D5, CC18, CC19, CC28).

`convert_in_child` runs in an OCC child (`occ_subprocess.run_in_occ_subprocess`): it calls the installed
lab package's `kyumi_cad_service.convert.convert()` as the lab's own server does, then, in the same child
(move-cad-bundle-tail-off-critical-path, plan S2.1), gzips the lab's display file into `display.bin.gz`,
packs the retained parts into `retained.pack` and takes the exact digest, and answers only what the worker
stores (the bundle id, the contract, the units, the author system, the counts, the two objects, their
sizes, the index and the exact digest) and its own timings. Nothing here imports OCC in the API process,
which no longer gzips or packs.

`retained.pack` is one zstd frame (compress-cad-retained-pack, design Decision 1: level 1, a 32 MiB window,
long-distance matching, one thread; the frame states the tar's length and ends with a checksum of it, and nothing
follows it) holding one tar (ustar, every header zeroed but the name, size and mode), so the bytes are the same for
the same bundle on the same image (the pinned zstandard). Packs stored before that change are one gzip member of the
same tar. The tar's first member is `index.json`: the members that follow, each with its size and sha256 (the
manifest's own, for the parts), so a reader may check a part without reading the pack twice. Then
`manifest.json`, then every `part-N.brep` in the manifest's order.

Every reader of a pack goes through `open_retained_tar` (compress-cad-retained-pack, design Decision 3): one sequential
`tarfile` stream over a zstd frame, a gzip member or a plain tar, told apart by their first bytes, so packs stored in
any of the three forms stay readable. The query service unpacks a pack into the lab's bundle layout with it (and
checks a zstd frame to its end against the size its header states), `read_index` and the two operations scripts read
only its head.

per-definition-work-units (design Decisions 19 and 20): the converter also writes `{work}/definitions.json`,
outside the bundle directory, so it never enters the pack. The child checks it (a JSON object, an integer
`schemaVersion`, at most 4 MiB) and answers its path for the worker to store as one more opaque object; a
missing, malformed or oversized sidecar is logged and left out, never a failed build. From a `schemaVersion` 1
sidecar it also answers the receipt's aggregates (`totals`) and the converter's own stage times.

deliver-cad-deviation-sidecar (design Decision 4): likewise `{work}/deviation.json`, each non-analytic face's measured
drawn-mesh deviation. The child checks its envelope (`deviation_problem`: the build's bundle id and generation, at most
1 MiB, every entry a part id, a face index and a value from 0 to 50 mm) and answers its path and length; any other
sidecar is logged and left out, and the bundle keeps the non-analytic floor.

publish-cad-view-before-index (design Decision 1): with `view_first`, the child also asks the converter for its view
display (`{work}/view/display.bin`, the final drawing without the index) and for its indexing progress. `LiveFile`
holds the two callbacks: `on_view` gzips the view display beside it (at `VIEW_GZIP_LEVEL`, a faster level than the
final display's) and takes the bundle id and the file's units from its JSON part; both replace `{work}/live.json`
whole (`cad_bundle.live`), which the supervisor's poll reads in the parent. The callbacks never raise and never stop
a build. Without `view_first` the converter is called exactly as before and no extra file is written.
"""

from __future__ import annotations

import contextlib
import gzip
import hashlib
import io
import json
import math
import os
import sys
import tarfile
from collections.abc import Iterator
from functools import lru_cache
from pathlib import Path
from time import monotonic
from typing import IO, Any

import zstandard

from app.services.cad_bundle.live import (
    INDEXING_STAGE, LIVE_FILE, VIEW_DIRECTORY, VIEW_DISPLAY_FILE, VIEW_GZ_FILE, indexing_fraction,
)

INDEX_MEMBER = "index.json"
MANIFEST_MEMBER = "manifest.json"
DISPLAY_FILE = "display.bin"  # the served copy the converter links to its bundle's display file
DISPLAY_GZ_FILE = "display.bin.gz"
PACK_FILE = "retained.pack"
# compress-cad-retained-pack (design Decision 3): the first four bytes of a zstd frame; the most bytes a frame header
# takes (the size it states is read from them); the largest window a reader decodes (128 MiB, every zstd decoder's
# default limit); and the reader's read size (1 MiB: Garlic unpacks in 0.334 s against 0.384 s with the default).
ZSTD_MAGIC = b"\x28\xb5\x2f\xfd"
ZSTD_HEADER_BYTES = 18
ZSTD_MAX_WINDOW = 1 << 27
PACK_READ_SIZE = 1 << 20
# The pack's compression (compress-cad-retained-pack, design Decisions 1 and 2): one zstd frame at level 1, a 32 MiB
# window with long-distance matching (Garlic 55.8 MB as gzip, 14.6 MB), its content size stated and a checksum; no
# worker threads, so the bytes depend only on the tar and the pinned zstandard.
PACK_ZSTD = zstandard.ZstdCompressionParameters.from_level(1, window_log=25, enable_ldm=True, write_content_size=True,
                                                           write_checksum=True)
# The view's gzip level: on the drone's view 0.23 s and 12.1 MB, against level 6's 0.60 s and 11.8 MB (2026-10-04).
VIEW_GZIP_LEVEL = 1
# per-definition-work-units: the converter's definitions sidecar, its size limit and the converter stages a
# `schemaVersion` 1 sidecar times (design Decisions 14, 19 and 20).
DEFINITIONS_FILE = "definitions.json"
SIDECAR_MAX_BYTES = 4 * 1024 * 1024
SIDECAR_STAGES = ("read", "prepare", "parts", "assemble", "validate", "encode", "write")
# publish-cad-view-before-index (design Decision 12): the two halves of `parts` a two-pass converter times (the time
# until the last part is drawn, and the rest of the stage). They overlap `parts`, so they are answered apart from the
# top-level stages above, whose sum stays within the conversion time.
SIDECAR_SUBSTAGES = ("parts.view", "parts.index")
# The first four bytes of a display file (`kyumi_cad_service.display_format.MAGIC`); then a little-endian uint32 with
# the length of its JSON part, then that JSON.
DISPLAY_MAGIC = b"KCD1"
# deliver-cad-deviation-sidecar: the converter's deviation sidecar and the limits every reader applies (the build here,
# the query service's fetch and check, the converter's reader, the engine; tests/fixtures/cad-measured-pick-window).
DEVIATION_FILE = "deviation.json"
DEVIATION_MAX_BYTES = 1024 * 1024
DEVIATION_MAX_MM = 50
DEVIATION_KEYS = ("bundleId", "generation", "algorithm", "faces")


def child_max_rss_mb() -> float | None:
    """This process's own resident-memory high-water mark in MB, which a 0.25 s sample can miss
    (drain-cad-worker-on-shutdown D5). On Linux it is `VmHWM` of /proc/self/status: `ru_maxrss` there starts at the
    parent's peak at the fork, so a child spawned by a large process reported its parent's size (527 MB for a 45 MB
    child on the CI runner). Elsewhere it is `ru_maxrss` (macOS reports bytes); None where neither can be read."""
    try:
        with open("/proc/self/status", encoding="ascii", errors="replace") as handle:
            for line in handle:
                if line.startswith("VmHWM:"):
                    return round(int(line.split()[1]) / 1024, 1)
    except (OSError, ValueError, IndexError):
        pass
    try:
        import resource
    except ImportError:
        return None
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return round(peak / (1024 * 1024 if sys.platform == "darwin" else 1024), 1)


@lru_cache(maxsize=1)
def converter_provenance() -> dict[str, str] | None:
    """The installed converter's `{implementationHash, environmentFingerprint}` for the build receipt, or None when
    it has no provenance module (before restapi add-converter-golden-gate). The module is standard library only and
    loads no kernel, so the API process reads it, once (drain-cad-worker-on-shutdown D5)."""
    try:
        from kyumi_cad_service import provenance
    except ImportError:
        return None
    try:
        return {"implementationHash": str(provenance.implementation_hash()),
                "environmentFingerprint": str(provenance.environment_fingerprint())}
    except Exception:  # noqa: BLE001 - provenance is evidence, never a reason to fail a build
        return None


def converter_environment() -> dict[str, Any] | None:
    """The converter's native environment in full, for the worker's start record; None without the module."""
    try:
        from kyumi_cad_service import provenance

        return dict(provenance.native_environment())
    except Exception:  # noqa: BLE001 - diagnostic only (an ImportError before the module exists)
        return None


def length_unit(source_units: Any) -> Any:
    """The file's length unit as the row stores it and the read names it: the converter's `sourceUnits` list joined
    with ", " (an empty one is None); any other value as it is. The ready answer and the viewable answer both form
    it here, so they cannot name different units (publish-cad-view-before-index, design Decision 1)."""
    if isinstance(source_units, (list, tuple)):
        return ", ".join(str(unit) for unit in source_units) or None
    return source_units


def read_display_header(path: Path) -> dict[str, Any]:
    """The JSON part of a display file, read without touching an array: the 8-byte prefix (DISPLAY_MAGIC and the JSON
    part's length), then that many bytes. Raises ValueError for anything else."""
    with open(path, "rb") as handle:
        prefix = handle.read(8)
        if len(prefix) != 8 or prefix[:4] != DISPLAY_MAGIC:
            raise ValueError("Not a display file")
        length = int.from_bytes(prefix[4:8], "little")
        raw = handle.read(length)
    if len(raw) != length:
        raise ValueError("The display file's JSON part is cut short")
    header = json.loads(raw)
    if not isinstance(header, dict) or not isinstance(header.get("payload"), dict):
        raise ValueError("The display file's JSON part has no payload")
    return header


class LiveFile:
    """The child's side of the live channel (publish-cad-view-before-index, design Decision 1): the converter's two
    callbacks, which keep `{out}/live.json` as `{seq, view: {bundleId, bytes, units: {length, authorSystem}} | null,
    progress: {done, total, fraction} | null}`, written whole through a temporary file and `os.replace`, `seq` one
    higher per write. The converter calls both on its converting thread, in any order (AUTHORING C2: in its pool
    flow every progress call may come before the view, or without one).

    Neither callback raises, so neither can fail or stop a build: the first failure is logged once
    (`cad_bundle.live_file_failed`) and later writes stop."""

    def __init__(self, out: Path, started: float) -> None:
        self.view_path = out / VIEW_DIRECTORY / VIEW_DISPLAY_FILE
        self._view_gz = out / VIEW_DIRECTORY / VIEW_GZ_FILE
        self._file = out / LIVE_FILE
        self._started = started
        self._seq = 0
        self._view: dict[str, Any] | None = None
        self._progress: dict[str, Any] | None = None
        self._stopped = False
        # The conversion's start to the end of `on_view`, once a view was handed over.
        self.view_seconds: float | None = None

    def keywords(self) -> dict[str, Any]:
        """What the converter is asked for (AUTHORING C2)."""
        return {"view_path": str(self.view_path), "on_view": self.on_view, "progress": self.progress}

    def on_view(self, path: Any) -> None:
        """The converter wrote its view display at `path`: gzip it beside it (`VIEW_GZIP_LEVEL`, no time stamp); take
        the bundle id and the units from its JSON part (never the arrays); replace live.json."""
        if self._stopped:
            return
        try:
            display = Path(path)
            size = gzip_display(display, self._view_gz, level=VIEW_GZIP_LEVEL)
            payload = read_display_header(display)["payload"]
            self._view = {"bundleId": payload["bundleId"], "bytes": size,
                          "units": {"length": length_unit(payload.get("sourceUnits")),
                                    "authorSystem": payload.get("authorSystem")}}
            self._write()
            self.view_seconds = monotonic() - self._started
        except Exception as error:  # noqa: BLE001 - a callback never fails or stops a build
            self._failed("on_view", error)

    def progress(self, stage: Any, done: Any, total: Any, *, fraction: Any = None) -> None:
        """One indexing report: parts done of all parts, and the weighted fraction (`indexing_fraction`: truncated
        to three decimals, below 1 until the last part). Any other stage is ignored."""
        if self._stopped or stage != INDEXING_STAGE:
            return
        try:
            done, total = int(done), int(total)
            self._progress = {"done": done, "total": total, "fraction": indexing_fraction(done, total, fraction)}
            self._write()
        except Exception as error:  # noqa: BLE001 - a callback never fails or stops a build
            self._failed("progress", error)

    def _write(self) -> None:
        self._seq += 1
        text = json.dumps({"seq": self._seq, "view": self._view, "progress": self._progress},
                          separators=(",", ":"), allow_nan=False)
        pending = self._file.with_name(self._file.name + ".pending")
        self._file.parent.mkdir(parents=True, exist_ok=True)  # the converter makes it too, before its first report
        pending.write_text(text, encoding="ascii")
        os.replace(pending, self._file)

    def _failed(self, callback: str, error: Exception) -> None:
        self._stopped = True
        from app.core.observability import OperationalLogger

        OperationalLogger(__name__).warning("The CAD bundle live file could not be written.",
                                            event="cad_bundle.live_file_failed", callback=callback, error=error)


def convert_in_child(source: str, work: str, cpu_budget: int | None = None, view_first: bool = False) -> dict[str, Any]:
    """Child entry: the lab conversion of `source` into `{work}/bundles/{bundleId}/`, then the bundle's
    stored objects beside it, `{work}/display.bin.gz` and `{work}/retained.pack`, with the exact digest
    (plan S2.1). A packing failure is this attempt's, retried like a crash (never a terminal read failure).

    `cpu_budget` is this build's share of the CPU budget (supervise-cad-build-process-tree, design Decision 18),
    for the converter's definition pool; None or 1 is a serial conversion. A pool worker's death reaches the parent
    as the converter's `RuntimeError` subclass (`PoolWorkerFailure`), the retryable `CAD_BUNDLE_BUILD_FAILED`, never a
    refusal.

    `view_first` (publish-cad-view-before-index, design Decision 1): the converter is also given `view_path`,
    `on_view` and `progress` (`LiveFile`), so `{work}/view/display.bin.gz` and `{work}/live.json` appear while it
    still indexes. False (the default, and the shadow-run script's) passes none of the three and writes neither."""
    from kyumi_cad_service.convert import convert

    from app.core.constants import ErrorCode
    from app.core.errors import ProcessingError

    out = Path(work)
    target = out / DISPLAY_FILE
    definitions = out / DEFINITIONS_FILE  # beside the bundle directory, never in it
    deviation = out / DEVIATION_FILE  # likewise (deliver-cad-deviation-sidecar)
    started = monotonic()
    live_file = LiveFile(out, started) if view_first else None
    try:
        result = convert(source, target, definitions_path=str(definitions), deviation_path=str(deviation),
                         cpu_budget=cpu_budget, **(live_file.keywords() if live_file is not None else {}))
    except ValueError as error:
        # The lab converter's own refusals (no shape, no transferable geometry, a roundtrip that
        # failed): a terminal read failure the parent rebuilds faithfully.
        raise ProcessingError(ErrorCode.CAD_READ_FAILED, str(error).splitlines()[0][:500]) from None
    converted = monotonic()
    bundle_dir = out / "bundles" / result["bundleId"]
    try:
        display_bytes = gzip_display(target, out / DISPLAY_GZ_FILE)
        retained_bytes, index, digest = pack_retained(bundle_dir, out / PACK_FILE)
    except Exception as error:  # noqa: BLE001 - the attempt fails retryably, as a crash does
        from app.core.observability import OperationalLogger

        OperationalLogger(__name__).error("CAD bundle packing failed.", event="cad_bundle.pack_failed", error=error)
        raise ProcessingError(ErrorCode.CAD_BUNDLE_BUILD_FAILED, "The CAD bundle could not be packed.") from None
    packed = monotonic()
    units = length_unit(result.get("sourceUnits"))
    stats = dict(result.get("stats") or {})
    sidecar, sidecar_bytes = read_sidecar(definitions)
    deviation_bytes = read_deviation_sidecar(deviation, result["bundleId"])
    timings = {"convert": converted - started, "pack": packed - converted}
    if live_file is not None and live_file.view_seconds is not None:
        timings["view"] = live_file.view_seconds  # only when a view was handed over; it overlaps `convert`
    view_equals_final = result.get("viewEqualsFinal")
    return {
        "bundleId": result["bundleId"],
        "contract": result["contract"],
        "sourceUnits": units,
        "authorSystem": result.get("authorSystem"),
        "counts": {**stats, "parts": len(result["shapes"]["parts"]),
                   "skippedGeometry": len(result.get("skippedGeometry") or [])},
        "bundleDir": str(bundle_dir),
        # `convert()` links (or copies) the bundle's display file to `target`, whatever the lab names it:
        # the thumbnail renders from it after the bundle is ready.
        "display": str(target),
        "displayGz": str(out / DISPLAY_GZ_FILE),
        "displayBytes": display_bytes,
        "pack": str(out / PACK_FILE),
        "retainedBytes": retained_bytes,
        "index": index,
        "exactDigest": digest,
        "timings": timings,
        "childMaxRssMb": child_max_rss_mb(),
        # The checked sidecar (None when skipped), its length, and what the receipt copies from it.
        "definitionsPath": str(definitions) if sidecar is not None else None,
        "definitionsBytes": sidecar_bytes if sidecar is not None else None,
        "definitions": definition_totals(sidecar),
        "convertStages": converter_stages(sidecar),
        "convertSubstages": converter_substages(sidecar),
        # The checked deviation sidecar (None when skipped) and its length (deliver-cad-deviation-sidecar).
        "deviationPath": str(deviation) if deviation_bytes is not None else None,
        "deviationBytes": deviation_bytes,
        # The converter's flag (AUTHORING C2): whether its view drew exactly the final bundle; None when it has none.
        "viewEqualsFinal": view_equals_final if isinstance(view_equals_final, bool) else None,
    }


def read_sidecar(path: Path) -> tuple[dict[str, Any] | None, int]:
    """The converter's definitions sidecar and its length, when it is a JSON object with an integer
    `schemaVersion` of at most SIDECAR_MAX_BYTES (design Decision 19); otherwise (None, 0), logged as
    `cad_bundle.sidecar_skipped` with the reason: `missing`, `too_large` or `invalid`. Never raises."""
    reason = "invalid"
    try:
        size = path.stat().st_size
        if size > SIDECAR_MAX_BYTES:
            reason = "too_large"
        else:
            value = json.loads(path.read_bytes())
            version = value.get("schemaVersion") if isinstance(value, dict) else None
            if type(version) is int:
                return value, size
    except FileNotFoundError:
        reason = "missing"
    except Exception:  # noqa: BLE001 - unreadable or not JSON: the build stays ready without it
        reason = "invalid"
    from app.core.observability import OperationalLogger

    OperationalLogger(__name__).warning("The CAD bundle sidecar was skipped.", event="cad_bundle.sidecar_skipped",
                                        name=DEFINITIONS_FILE, reason=reason)
    return None, 0


def _number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def deviation_problem(value: Any, bundle_id: str, generation: str | None = None) -> str | None:
    """Why a parsed deviation sidecar's envelope is not one for the bundle `bundle_id`, or None (design Decisions 4
    and 6): a JSON object with the four keys (others ignored) whose `bundleId` is the bundle's (and `generation`, when
    given, the converter's generation), whose `algorithm` is a non-empty string and whose `faces` are
    `{partId, face, deviationMm}` entries with a string part id, a non-negative integer face index and a finite value
    from 0 to DEVIATION_MAX_MM. `mismatch` for another bundle, `invalid` otherwise. The algorithm name, the part ids,
    the face ranges and duplicates are the converter's reader's (`kyumi_cad_service.deviation`), so a later algorithm
    is stored without a server change."""
    if not isinstance(value, dict) or any(key not in value for key in DEVIATION_KEYS):
        return "invalid"
    if value["bundleId"] != bundle_id or (generation is not None and value["generation"] != generation):
        return "mismatch"
    if not isinstance(value["algorithm"], str) or not value["algorithm"] or not isinstance(value["faces"], list):
        return "invalid"
    for entry in value["faces"]:
        if not isinstance(entry, dict):
            return "invalid"
        part, face, deviation = entry.get("partId"), entry.get("face"), entry.get("deviationMm")
        if not isinstance(part, str) or type(face) is not int or face < 0:
            return "invalid"
        if not _number(deviation) or not math.isfinite(deviation) or not 0 <= deviation <= DEVIATION_MAX_MM:
            return "invalid"
    return None


def read_deviation_sidecar(path: Path, bundle_id: str) -> int | None:
    """The converter's deviation sidecar's length when its envelope is the build's (`deviation_problem`, the bundle id
    as the generation too: the converter's generation is its bundle id) and it holds at most DEVIATION_MAX_BYTES;
    otherwise None, logged as `cad_bundle.sidecar_skipped` with `name=deviation.json` and the reason: `missing`,
    `too_large`, `mismatch` or `invalid`. Never raises."""
    reason: str | None = "invalid"
    try:
        size = path.stat().st_size
        if size > DEVIATION_MAX_BYTES:
            reason = "too_large"
        else:
            reason = deviation_problem(json.loads(path.read_bytes()), bundle_id, bundle_id)
            if reason is None:
                return size
    except FileNotFoundError:
        reason = "missing"
    except Exception:  # noqa: BLE001 - unreadable or not JSON: the build stays ready without it
        reason = "invalid"
    from app.core.observability import OperationalLogger

    OperationalLogger(__name__).warning("The CAD bundle sidecar was skipped.", event="cad_bundle.sidecar_skipped",
                                        name=DEVIATION_FILE, reason=reason)
    return None


def definition_totals(sidecar: dict[str, Any] | None) -> dict[str, Any] | None:
    """The receipt's `definitions` (design Decision 20): `{count, instances, guardFallbacks, seconds: {p50, max}}`
    copied from a `schemaVersion` 1 sidecar's `totals`, so the two cannot disagree; None for any other version or
    an incomplete `totals`. Only these four figures, never a key or a per-definition time."""
    totals = sidecar.get("totals") if sidecar is not None and sidecar.get("schemaVersion") == 1 else None
    if not isinstance(totals, dict):
        return None
    seconds = totals.get("seconds")
    figures = [totals.get(name) for name in ("count", "instances", "guardFallbacks")]
    if not (all(_number(value) for value in figures) and isinstance(seconds, dict)
            and _number(seconds.get("p50")) and _number(seconds.get("max"))):
        return None
    count, instances, fallbacks = figures
    return {"count": count, "instances": instances, "guardFallbacks": fallbacks,
            "seconds": {"p50": seconds["p50"], "max": seconds["max"]}}


def converter_stages(sidecar: dict[str, Any] | None) -> dict[str, float] | None:
    """The converter's own stage seconds from a `schemaVersion` 1 sidecar's `stagesSeconds` (design Decision 20:
    without row 25b's relay, the receipt carries them as `convert.<stage>`), in SIDECAR_STAGES order; None for
    any other version or when none is given."""
    return _sidecar_seconds(sidecar, SIDECAR_STAGES)


def converter_substages(sidecar: dict[str, Any] | None) -> dict[str, float] | None:
    """The two halves of the converter's `parts` stage from a `schemaVersion` 1 sidecar (SIDECAR_SUBSTAGES), which
    the receipt carries as `convert.parts.view` and `convert.parts.index`; None for any other version or when the
    converter times neither. Never part of `converter_stages`: they overlap `parts`."""
    return _sidecar_seconds(sidecar, SIDECAR_SUBSTAGES)


def _sidecar_seconds(sidecar: dict[str, Any] | None, names: tuple[str, ...]) -> dict[str, float] | None:
    stages = sidecar.get("stagesSeconds") if sidecar is not None and sidecar.get("schemaVersion") == 1 else None
    if not isinstance(stages, dict):
        return None
    picked = {name: float(stages[name]) for name in names if _number(stages.get(name))}
    return picked or None


def gzip_display(display: Path, target: Path, level: int = 6) -> int:
    """The lab's display file gzip-compressed as its server serves it (level 6, no timestamp). Only the view display
    passes another `level` (`VIEW_GZIP_LEVEL`)."""
    with open(display, "rb") as source, open(target, "wb") as sink:
        with gzip.GzipFile(fileobj=sink, mode="wb", compresslevel=level, mtime=0) as packed:
            while chunk := source.read(1024 * 1024):
                packed.write(chunk)
    return target.stat().st_size


def exact_digest(parts: dict[str, Any]) -> str:
    """The bundle's exact digest (decouple-cad-bundle-identity, plan S1.3): the sha256 hex of the retained
    manifest's `parts` in canonical JSON (sorted keys, no spaces, UTF-8, no NaN). The manifest file's own bytes
    also carry the bundle id, the generation and the contract, so they are never hashed. Identical part records
    give the same digest whatever the bundle id; any changed part record changes it. The worker, the backfill
    and the tests share this one function."""
    canonical = json.dumps(parts, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def pack_retained(bundle_dir: Path, target: Path) -> tuple[int, dict[str, Any], str]:
    """`retained.pack` from a lab bundle directory: (bytes written, the index, the exact digest of the
    manifest's parts). The tar is written first, exactly as an uncompressed pack was, then streamed into
    `target` as one zstd frame (`PACK_ZSTD`, compress-cad-retained-pack): its length is given first, so the
    frame states it, and the frame ends with a checksum of the tar. One thread, so the bytes depend only on
    the bundle and the pinned zstandard, whatever the target is called. Decompressed, it is the plain pack."""
    plain = target.with_name(target.name + ".tar")
    try:
        index, digest = write_retained_tar(bundle_dir, plain)
        with open(plain, "rb") as source, open(target, "wb") as sink:
            zstandard.ZstdCompressor(compression_params=PACK_ZSTD).copy_stream(
                source, sink, size=plain.stat().st_size, read_size=PACK_READ_SIZE, write_size=PACK_READ_SIZE)
    finally:
        plain.unlink(missing_ok=True)
    return target.stat().st_size, index, digest


def write_retained_tar(bundle_dir: Path, target: Path) -> tuple[dict[str, Any], str]:
    """The uncompressed pack (the tar) at `target`: (the index, the exact digest of the manifest's parts)."""
    manifest = json.loads((bundle_dir / MANIFEST_MEMBER).read_text())
    members: list[dict[str, Any]] = []
    files: list[tuple[str, Path]] = [(MANIFEST_MEMBER, bundle_dir / MANIFEST_MEMBER)]
    for part_id, part in manifest["parts"].items():
        files.append((part["file"], bundle_dir / part["file"]))
    for name, path in files:
        data = path.read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        entry: dict[str, Any] = {"name": name, "bytes": len(data), "sha256": digest}
        if name != MANIFEST_MEMBER:
            expected = next(part["sha256"] for part in manifest["parts"].values() if part["file"] == name)
            if expected != digest:
                raise ValueError(f"Retained part {name} does not match the manifest")
        members.append(entry)
    index = {"v": 1, "bundleId": manifest["bundleId"], "members": members}
    index_bytes = json.dumps(index, sort_keys=True, separators=(",", ":")).encode()
    with tarfile.open(target, "w", format=tarfile.USTAR_FORMAT) as pack:
        _add(pack, INDEX_MEMBER, index_bytes)
        for name, path in files:
            _add(pack, name, path.read_bytes())
    return index, exact_digest(manifest["parts"])


def _add(pack: tarfile.TarFile, name: str, data: bytes) -> None:
    info = tarfile.TarInfo(name)
    info.size = len(data)
    info.mtime = 0
    info.mode = 0o644
    info.uid = info.gid = 0
    info.uname = info.gname = ""
    pack.addfile(info, io.BytesIO(data))


def zstd_content_size(head: bytes) -> int | None:
    """The decompressed size a zstd frame's header states, from the frame's first bytes (`ZSTD_HEADER_BYTES` hold any
    header), or None when it states none (zstandard's `CONTENTSIZE_UNKNOWN`). Raises `zstandard.ZstdError` on a
    header it cannot parse (compress-cad-retained-pack, design Decision 3)."""
    size = zstandard.get_frame_parameters(head).content_size
    return None if size == zstandard.CONTENTSIZE_UNKNOWN else int(size)


@contextlib.contextmanager
def open_retained_tar(stream: IO[bytes], *, content_size: int | None = None) -> Iterator[tarfile.TarFile]:
    """A retained pack as a stream-mode `TarFile`, whether the pack is a zstd frame, a gzip member or a plain tar
    (compress-cad-retained-pack, design Decision 3). Reads `stream` once, from where it stands, and never seeks, so a
    stream that cannot seek is read too.

    `stream` is wrapped in an `io.BufferedReader`, whose `peek` reads the first bytes without consuming them. A zstd
    frame is decompressed as it is read (a window over 128 MiB is refused) and read with `tarfile` mode `r|`; any
    other pack goes to `tarfile` mode `r|*` exactly as before (gzip or plain). The decompressor checks a frame's
    checksum when it reaches the frame's end, which `tarfile` does for a pack the writer makes.

    `content_size` (the size the frame's own header states; only the query child's unpack passes it): on a clean exit
    from the `with` block, a zstd frame is also read to its end, so its checksum is checked even past the tar's end,
    and the bytes it gave in all must equal `content_size`, or `ValueError` is raised. It changes nothing for a gzip
    or a plain pack.

    The wrapper is detached on exit and the decompressor never closes its source, so `stream` stays open: the caller
    opened it and closes it. A damaged frame raises `zstandard.ZstdError` while it is read."""
    buffered = io.BufferedReader(stream)  # type: ignore[arg-type]
    try:
        if buffered.peek(len(ZSTD_MAGIC))[:len(ZSTD_MAGIC)] == ZSTD_MAGIC:
            reader = zstandard.ZstdDecompressor(max_window_size=ZSTD_MAX_WINDOW).stream_reader(
                buffered, read_size=PACK_READ_SIZE, closefd=False)
            try:
                with tarfile.open(fileobj=reader, mode="r|") as archive:
                    yield archive
                if content_size is not None:
                    while reader.read(PACK_READ_SIZE):
                        pass
                    if reader.tell() != content_size:
                        raise ValueError(f"The retained pack's frame gave {reader.tell()} of the {content_size} "
                                         "bytes it states.")
            finally:
                reader.close()
        else:
            with tarfile.open(fileobj=buffered, mode="r|*") as archive:
                yield archive
    finally:
        buffered.detach()


def read_index(pack: Path) -> dict[str, Any]:
    """The pack's index (its first member), from a zstd, a gzip or a plain pack, read as a stream that stops after it
    (`open_retained_tar`). A zstd pack is decompressed only up to the end of the block that holds the index."""
    with open(pack, "rb") as handle, open_retained_tar(handle) as archive:
        first = archive.next()
        if first is None or first.name != INDEX_MEMBER:
            raise ValueError("retained.pack does not start with its index")
        member = archive.extractfile(first)
        assert member is not None
        return json.loads(member.read())
