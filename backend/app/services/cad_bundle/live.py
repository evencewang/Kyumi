"""The live record of a running CAD bundle build (publish-cad-view-before-index, design Decisions 1, 3, 4 and 6).

One build job, two publishes: the first build of a file version stores its view display, the final drawing without
the index, while it is still indexing, so the model can be opened before the bundle is ready. This module holds the
record's shape and its rules, for the four places that touch it:

- **The child** (`lab_converter.convert_in_child`, with `view_first`) gzips the converter's view display to
  `{work}/view/display.bin.gz` and replaces `{work}/live.json` whole, through a temporary file and `os.replace`:
  `{seq, view: {bundleId, bytes, units: {length, authorSystem}} | null, progress: {done, total, fraction} | null}`.
  `seq` rises by one per write. The file names no generation and no path.
- **The relay** (`LiveRelay.poll`, the OCC supervisor's `on_poll`, every 0.25 s in the build thread) reads that file,
  keeps the latest indexing progress in the box, and starts one upload of the view on the upload pool. Only the
  upload's success puts the view into the box, so nothing is ever published for an object that is not stored.
- **The lease keeper** (`durable_cad_bundle_worker`) asks the box what is due (`LiveBox.due`) and writes it into
  `terminal_receipt.live`: `{v: 1, generation, view: {bundleId, bytes, units: {length, authorSystem}},
  progress: {done, total, fraction} | null}`, rewritten whole each time. Nothing is written before the view is stored;
  the view is written at once, and afterwards a write needs a changed progress and a second since the last one.
- **The bundle read** (`cad_bundle_runtime`) offers the view only while `live_view` holds: the row is running, nothing
  is served, and the record is of the row's own generation. It never reads a path from the record.

Standard library only, and nothing here imports storage or database code: every spawned build child imports this
module through `lab_converter`.
"""

from __future__ import annotations

import json
import math
import re
import threading
from collections.abc import Callable, Mapping
from concurrent.futures import Future, wait
from pathlib import Path
from time import monotonic
from typing import Any

# What the child writes beside the bundle directory, under the attempt's own work directory.
LIVE_FILE = "live.json"
VIEW_DIRECTORY = "view"
VIEW_DISPLAY_FILE = "display.bin"
VIEW_GZ_FILE = "display.bin.gz"
# The stored record's version, and the one stage the converter reports (AUTHORING C2).
LIVE_VERSION = 1
INDEXING_STAGE = "indexing"
# After the view's own write, live writes are at least this far apart (design Decision 4).
WRITE_SECONDS = 1.0
# A unit value (the length unit, the STEP header's author system) is kept only while its JSON text is this short, so
# the rebuilt receipt stays under 1 KiB (design Decisions 3 and 5).
UNIT_MAX_BYTES = 256
# The largest whole number every JSON reader holds exactly; a count or a size beyond it is not one.
MAX_INTEGER = 2 ** 53 - 1
# While a part is still being indexed the fraction stays below 1: a client reads "Finishing…" at 1.
BELOW_COMPLETE = 0.999

_BUNDLE_ID = re.compile(r"[0-9a-f]{64}")


def is_bundle_id(value: Any) -> bool:
    """A lab bundle id: 64 lowercase hex characters, nothing else."""
    return isinstance(value, str) and _BUNDLE_ID.fullmatch(value) is not None


def _whole(value: Any, least: int) -> bool:
    return type(value) is int and least <= value <= MAX_INTEGER


def unit_value(value: Any) -> str | None:
    """A unit value as the record keeps it: a string whose JSON text holds at most UNIT_MAX_BYTES bytes (as the
    database stores it, UTF-8 in quotes); any other value is None."""
    if not isinstance(value, str):
        return None
    try:
        size = len(json.dumps(value, ensure_ascii=False).encode("utf-8"))
    except ValueError:  # text that is not Unicode (a lone surrogate)
        return None
    return value if size <= UNIT_MAX_BYTES else None


def units_of(value: Any) -> dict[str, str | None]:
    """`{length, authorSystem}` from a record's `units`, each value through `unit_value`."""
    units = value if isinstance(value, Mapping) else {}
    return {"length": unit_value(units.get("length")), "authorSystem": unit_value(units.get("authorSystem"))}


def valid_view(value: Any) -> dict[str, Any] | None:
    """`{bundleId, bytes, units}` when `value` names a bundle id and a positive size; else None. A unit value that is
    not a short string becomes None and never hides the view."""
    if not isinstance(value, Mapping) or not is_bundle_id(value.get("bundleId")) or not _whole(value.get("bytes"), 1):
        return None
    return {"bundleId": value["bundleId"], "bytes": value["bytes"], "units": units_of(value.get("units"))}


def valid_progress(value: Any) -> dict[str, Any] | None:
    """`{done, total, fraction}` when `done` and `total` are whole numbers with 0 <= done <= total and `fraction` is a
    finite number from 0 to 1; else None. The fraction is kept as the child writes it (`indexing_fraction`): to three
    decimals, so its stored text is at most five characters whatever the file held, and below 1 while a part is
    still to be indexed, so 1 means every part is indexed at every hop, the read included."""
    if not isinstance(value, Mapping):
        return None
    done, total, fraction = value.get("done"), value.get("total"), value.get("fraction")
    if not _whole(done, 0) or not _whole(total, 0) or done > total:
        return None
    if isinstance(fraction, bool) or not isinstance(fraction, (int, float)) or not math.isfinite(fraction):
        return None
    if not 0 <= fraction <= 1:
        return None
    fraction = round(float(fraction), 3)
    return {"done": done, "total": total, "fraction": fraction if done >= total else min(fraction, BELOW_COMPLETE)}


def indexing_fraction(done: int, total: int, fraction: float | None) -> float:
    """The fraction the child writes (design Decision 1): the converter's number (absent, `done / total`), truncated
    to three decimals, never rounded up, and held at BELOW_COMPLETE or less until every part is indexed, so 1 always
    means `done == total`. Never decreases as its input rises."""
    if fraction is None:
        fraction = done / total if total else 0.0
    value = math.floor(min(1.0, max(0.0, float(fraction))) * 1000) / 1000
    return value if done >= total else min(value, BELOW_COMPLETE)


def live_record(generation: str, view: Mapping[str, Any], progress: Mapping[str, Any] | None) -> dict[str, Any]:
    """The stored record: `{v, generation, view, progress}`."""
    return {"v": LIVE_VERSION, "generation": generation,
            "view": {"bundleId": view["bundleId"], "bytes": view["bytes"], "units": dict(view["units"])},
            "progress": dict(progress) if progress is not None else None}


def encode(record: Mapping[str, Any]) -> str:
    """The record as the JSON text the live write binds (ASCII; the database stores it as jsonb)."""
    return json.dumps(record, separators=(",", ":"), allow_nan=False)


def live_view(*, status: Any, serves: bool, answer: str, live: Any, generation: Any) -> dict[str, Any] | None:
    """The bundle read's guard (design Decision 6): what a stored record offers, or None.

    The record counts only when all hold: the row is `running`; the read serves nothing and answers `preparing`; the
    record is an object of version 1 whose `generation` is the row's; its view names a bundle id and a positive size.
    Then `{bundleId, bytes, units: {length, authorSystem}, progress: {done, total, fraction} | None}`. The guard does
    not read the lease: a build whose task was killed keeps its view until the row is claimed again, which stamps a
    new generation. `live` may be the driver's JSON text."""
    if str(status) != "running" or serves or answer != "preparing" or generation is None:
        return None
    if isinstance(live, (str, bytes)):
        try:
            live = json.loads(live)
        except ValueError:
            return None
    if not isinstance(live, Mapping) or type(live.get("v")) is not int or live["v"] != LIVE_VERSION:
        return None
    if not isinstance(live.get("generation"), str) or live["generation"] != str(generation):
        return None
    view = valid_view(live.get("view"))
    if view is None:
        return None
    return {**view, "progress": valid_progress(live.get("progress"))}


class LiveBox:
    """What one attempt has to publish, and what it published: a lock-protected snapshot shared by the build thread
    (the relay: progress, the attempt's prefix), an upload thread (the stored view) and the lease keeper on the event
    loop (`due`, `accepted`). One box per claim; a claim without a box publishes nothing (design Decision 9)."""

    def __init__(self, generation: Any) -> None:
        self.generation = str(generation)
        self._lock = threading.Lock()
        self._prefix: str | None = None
        self._view: dict[str, Any] | None = None
        self._progress: dict[str, Any] | None = None
        self._written_at: float | None = None
        self._written_progress: tuple[Any, ...] | None = None
        self._writes = 0
        self._published_ms: int | None = None

    # -- the build: the relay and its upload ---------------------------------------------------------------------

    def store_started(self, prefix: str) -> None:
        """The attempt's storage prefix, recorded before its view upload is submitted, so every ending of the
        attempt can remove what it stored (design Decision 10)."""
        with self._lock:
            self._prefix = prefix

    def view_stored(self, view: Mapping[str, Any]) -> None:
        """The view object is stored: from now on it may be published."""
        with self._lock:
            self._view = {"bundleId": view["bundleId"], "bytes": view["bytes"], "units": dict(view["units"])}

    def set_progress(self, progress: Mapping[str, Any]) -> None:
        """The latest indexing progress; it may come before the view, and then it only waits here."""
        with self._lock:
            self._progress = dict(progress)

    # -- the lease keeper ----------------------------------------------------------------------------------------

    def due(self, now: float) -> dict[str, Any] | None:
        """The record to write now, or None (design Decision 4): nothing until the view is stored; then at once, with
        the latest progress the box holds; afterwards only when `(done, total, fraction)` differs from the last
        accepted write and at least WRITE_SECONDS have passed since it."""
        with self._lock:
            if self._view is None:
                return None
            if self._written_at is not None and (
                    _progress_key(self._progress) == self._written_progress
                    or now - self._written_at < WRITE_SECONDS):
                return None
            return live_record(self.generation, self._view, self._progress)

    def accepted(self, record: Mapping[str, Any], now: float, published_ms: int | None = None) -> bool:
        """A live write of `record` was accepted at `now`. True for the first one, the publication of the view;
        `published_ms` is then the time from the attempt's start."""
        with self._lock:
            first = self._written_at is None
            self._written_at = now
            self._written_progress = _progress_key(record.get("progress"))
            self._writes += 1
            if first:
                self._published_ms = published_ms
            return first

    # -- what the worker reads once the keeper has stopped --------------------------------------------------------

    @property
    def prefix(self) -> str | None:
        with self._lock:
            return self._prefix

    @property
    def published(self) -> bool:
        """Whether a live write carrying the view was accepted."""
        with self._lock:
            return self._written_at is not None

    @property
    def writes(self) -> int:
        with self._lock:
            return self._writes

    @property
    def published_ms(self) -> int | None:
        with self._lock:
            return self._published_ms


def _progress_key(progress: Mapping[str, Any] | None) -> tuple[Any, ...] | None:
    return None if progress is None else (progress["done"], progress["total"], progress["fraction"])


class LiveRelay:
    """The build thread's side of the channel (design Decision 3). `poll()` is the supervisor's `on_poll`: it reads
    `{out}/live.json` and acts only when `seq` rose. `store(local file, storage path)` uploads one object and answers
    its length; `submit` runs a function on the upload pool; `object_path(bundle id)` answers the attempt's prefix and
    the view object's path under it. All three are the caller's: this module knows no storage."""

    def __init__(self, out: Path, box: LiveBox, *, object_path: Callable[[str], tuple[str, str]],
                 store: Callable[[Path, str], int], submit: Callable[..., Future], logger: Any) -> None:
        self._file = Path(out) / LIVE_FILE
        self._view_file = Path(out) / VIEW_DIRECTORY / VIEW_GZ_FILE
        self._box = box
        self._object_path = object_path
        self._store = store
        self._submit = submit
        self._logger = logger
        self._seq = 0
        self._logged: set[str] = set()
        self._upload: Future | None = None
        # Set by the upload thread before its future ends; read after `settle()`.
        self.view_bundle_id: str | None = None
        self.upload_seconds: float | None = None

    def poll(self) -> None:
        """One pass: progress goes into the box at once; the first valid view starts its upload. Never blocks on the
        upload, so the supervisor's memory cap and interrupt keep their 0.25 s."""
        try:
            raw = self._file.read_bytes()
        except OSError:
            return  # nothing written yet
        try:
            value = json.loads(raw)
        except ValueError:
            return self._invalid("not_json")
        if not isinstance(value, Mapping) or type(value.get("seq")) is not int:
            return self._invalid("shape")
        if value["seq"] <= self._seq:
            return
        self._seq = value["seq"]
        if value.get("progress") is not None:
            progress = valid_progress(value["progress"])
            if progress is None:
                self._invalid("progress")
            else:
                self._box.set_progress(progress)
        if value.get("view") is not None and self._upload is None:
            view = valid_view(value["view"])
            if view is None:
                return self._invalid("view")
            given = value["view"].get("units")
            given = given if isinstance(given, Mapping) else {}
            if any(given.get(name) is not None and view["units"][name] is None for name in view["units"]):
                self._invalid("units")  # the value is dropped; the view is still published
            prefix, path = self._object_path(view["bundleId"])
            self._box.store_started(prefix)
            self._upload = self._submit(self._store_view, view, path)

    def settle(self) -> None:
        """Wait for a submitted view upload to end, so the attempt's clean-up sees what was stored. Never raises."""
        if self._upload is not None:
            wait([self._upload])

    def _store_view(self, view: Mapping[str, Any], path: str) -> None:
        """On an upload thread: store `{out}/view/display.bin.gz`; only then may the view be published. A missing
        file or a failed upload publishes nothing and never fails the build."""
        started = monotonic()
        if not self._view_file.is_file():
            self._logger.warning("The CAD bundle view was not published.", event="cad_bundle.view_skipped",
                                 reason="missing_file")
            return
        try:
            size = self._store(self._view_file, path)
        except Exception as error:  # noqa: BLE001 - logged and skipped; the build goes on
            self._logger.warning("The CAD bundle view was not published.", event="cad_bundle.view_skipped",
                                 reason="upload_failed", error=error)
            return
        self.upload_seconds = monotonic() - started
        self.view_bundle_id = view["bundleId"]
        self._box.view_stored({**view, "bytes": int(size)})

    def _invalid(self, reason: str) -> None:
        """`cad_bundle.live_file_invalid`, once per attempt and reason: `not_json`, `shape`, `progress`, `view` (the
        file's part was ignored) or `units` (a unit value was dropped)."""
        if reason not in self._logged:
            self._logged.add(reason)
            self._logger.warning("The CAD bundle live file was ignored.", event="cad_bundle.live_file_invalid",
                                 reason=reason)
