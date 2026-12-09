"""Run native CAD (pythonocc/OCC) work in a disposable spawned child process.

A native fault inside OCC — SIGSEGV, SIGABRT, a kernel OOM-kill — is not a Python
exception: no try/except in this process can observe it, and with the API running as a
single uvicorn process it would take down every in-flight request. Running each OCC job
in its own child turns that uncatchable death into an observable exit code, and a hung
job into a kill-on-timeout, while the API process never maps the OCC native libraries
at all.

Process-per-job (not a pool) on purpose: jobs run seconds to minutes, so the ~1-3s
spawn+import cost is noise, and a fresh interpreter per job means no cross-job OCC
process-global state (Interface_Static, OSD_ThreadPool) and no leak accumulation.
Always the `spawn` start method — `fork` from a live event loop with native threads is
undefined behavior — and always a local context, never `set_start_method` (which would
mutate global state for the whole application).

The child communicates through a single result file (pickle, written atomically via a
temp name + os.replace) in the caller's per-job work dir, so the existing rmtree
finalizers own cleanup even after a crash. The invariant that makes exit codes
meaningful: a child that keeps control of the Python interpreter ALWAYS exits 0 and
writes a structured record — success or serialized exception alike. A non-zero exit
code therefore always means a native/hard death.

This module is re-imported inside every spawned child (multiprocessing pickles the
target by reference), so it must stay import-light: no fastapi, no supabase, no OCC.

Tree mode (supervise-cad-build-process-tree, design Decisions 14-17; CAD builds only): the child is not
daemonic, so the converter may start worker processes of its own; it leads a process group of its own and is
the kernel's preferred out-of-memory victim (`oom_score_adj` 1000, inherited by every process it starts). The
supervisor records that group, caps the memory of the whole group, kills the whole group on the cap, the
deadline, shutdown, interpreter exit and in its own clean-up, and tells an out-of-memory kill (the container
cgroup's `oom_kill` count rose) from any other death. Every other caller keeps today's behaviour.
"""

from __future__ import annotations

import atexit
import logging
import multiprocessing
import os
import pickle
import signal
import threading
import time
import traceback
import uuid
from collections import Counter
from dataclasses import dataclass
from multiprocessing.process import BaseProcess
from pathlib import Path
from typing import Any, Callable

from app.core.constants import ErrorCode
from app.core.errors import ProcessingError
from app.core.observability import (
    OperationalLogger, current_operational_context, operational_context, safe_exception_summary,
    _validated_child_summary,
)
from app.services.model_structure.types import ModelStructureLimitExceeded

logger = OperationalLogger(__name__)

_RESULT_VERSION = 1
# Short join slices keep the monitoring thread responsive to kill_active_children()
# during shutdown instead of blocking a full timeout inside the default executor.
_JOIN_POLL_SECONDS = 1.0
_KILL_GRACE_SECONDS = 5.0

# Children started and not yet reaped, so lifespan shutdown can kill stragglers and
# unblock their monitoring threads promptly on redeploy.
_ACTIVE: set[BaseProcess] = set()

# Live children per kind. The CAD bundle worker defers while any `flat` or `model_structure`
# child runs; counting by kind (never by the free-text label) keeps that rule exact.
OCC_KINDS = ("flat", "model_structure", "cad_bundle", "cad_frame", "cad_thumbnail")
_ACTIVE_KINDS: Counter[str] = Counter()
_ACTIVE_KINDS_LOCK = threading.Lock()
# With a resident-memory cap, the child's VmRSS is read this often.
_RSS_POLL_SECONDS = 0.25

# Tree mode (design Decisions 15-17). Each live tree-mode child maps to its recorded process group: None until the
# supervisor has seen the child, alive and unreaped, lead a group of its own (pgid == pid). Linux never reuses a pid
# while it names a live process group, so a recorded group stays safe to signal after its leader died.
_TREES: dict[BaseProcess, int | None] = {}
_EXIT_KILL_REGISTERED = False
_EXIT_KILL_LOCK = threading.Lock()
# The container's cgroup (v2 `memory.events`, or v1 `memory/memory.oom_control`) and /proc; tests point them elsewhere.
_CGROUP = Path("/sys/fs/cgroup")
_PROC = Path("/proc")
# Every process of a build tree is the kernel's first choice for an out-of-memory kill, ahead of the supervisor.
_TREE_OOM_SCORE_ADJ = "1000"
# The converter's error for a dead pool worker (kyumi_cad_service.unit_pool.PoolWorkerFailure, a RuntimeError), by
# its class name: the child serializes it, and this process never imports the converter. With the out-of-memory count
# risen, only it and a SIGKILL death of the child are read as an out-of-memory kill (design Decision 17).
POOL_WORKER_FAILURE = "PoolWorkerFailure"


# Warm build children per kind (design Decision 19), started by whichever process converts: the conversion runner,
# or the API while its in-process worker claims builds (start_warm_children).
_WARM: dict[str, "WarmChildren"] = {}
# A warm child that has not reported ready this long after its spawn is replaced (runtime-v2 §3.3, the query pool's).
_WARM_READY_SECONDS = 180.0


@dataclass
class ChildStats:
    """What the supervisor saw of one child (drain-cad-worker-on-shutdown D5): the largest VmRSS it sampled; in tree
    mode, the largest memory of the child's whole process group (supervise-cad-build-process-tree, Decision 16).
    `spawn_hidden_ms`: how long the warm child the job was handed to took to spawn and import (0 for a cold spawn)."""

    peak_rss_mb: float | None = None
    spawn_hidden_ms: int | None = None


def active_counts() -> dict[str, int]:
    """Live OCC children per kind (kinds with none are omitted)."""
    with _ACTIVE_KINDS_LOCK:
        return {kind: count for kind, count in _ACTIVE_KINDS.items() if count > 0}


def active_count(*kinds: str) -> int:
    with _ACTIVE_KINDS_LOCK:
        return sum(_ACTIVE_KINDS[kind] for kind in kinds)


def _read_rss_mb(pid: int | None) -> float | None:
    """The child's resident memory in MB: VmRSS from /proc on Linux (production), `ps` elsewhere
    (a developer's Mac); None where neither can be read, and the watchdog then only times out."""
    if pid is None:
        return None
    if os.path.isdir("/proc/self"):
        try:
            with open(f"/proc/{pid}/status", encoding="ascii", errors="replace") as handle:
                for line in handle:
                    if line.startswith("VmRSS:"):
                        return int(line.split()[1]) / 1024.0
        except (OSError, ValueError, IndexError):
            return None
        return None
    import subprocess

    try:
        completed = subprocess.run(["ps", "-o", "rss=", "-p", str(pid)], capture_output=True, text=True,
                                   timeout=2, check=False)
        return int(completed.stdout.strip()) / 1024.0 if completed.stdout.strip() else None
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def _group_rss_mb(pgid: int, proc: Path | None = None) -> float | None:
    """The memory of every process in group `pgid`, in MB (design Decision 16): `RssAnon + RssShmem` of each, plus
    the largest `RssFile` once, because the OCC libraries every process maps are shared file pages. Each process's
    group is read from `/proc/<pid>/stat` after the last `)` (its name may hold spaces and parentheses). None when no
    process of the group could be read."""
    root = _PROC if proc is None else proc
    private_kb = 0
    largest_file_kb = 0
    found = False
    try:
        entries = [entry for entry in os.scandir(root) if entry.name.isdigit()]
    except OSError:
        return None
    for entry in entries:
        try:
            with open(os.path.join(entry.path, "stat"), "rb") as handle:
                fields = handle.read().rsplit(b")", 1)[1].split()
            if int(fields[2]) != pgid:  # state, ppid, pgrp, ...
                continue
            values: dict[str, int] = {}
            with open(os.path.join(entry.path, "status"), encoding="ascii", errors="replace") as handle:
                for line in handle:
                    key, _, rest = line.partition(":")
                    if key in ("RssAnon", "RssFile", "RssShmem"):
                        values[key] = int(rest.split()[0])
        except (OSError, ValueError, IndexError):
            continue  # gone, or not readable: it holds no memory we could count
        found = True
        private_kb += values.get("RssAnon", 0) + values.get("RssShmem", 0)
        largest_file_kb = max(largest_file_kb, values.get("RssFile", 0))
    return (private_kb + largest_file_kb) / 1024.0 if found else None


def _read_oom_kills(root: Path | None = None) -> int | None:
    """The container cgroup's out-of-memory kill count (design Decision 17): `oom_kill` of cgroup v2 `memory.events`
    (hierarchical), else of cgroup v1 `memory/memory.oom_control`; None when neither can be read."""
    base = _CGROUP if root is None else root
    for path in (base / "memory.events", base / "memory" / "memory.oom_control"):
        try:
            text = path.read_text(encoding="ascii", errors="replace")
        except OSError:
            continue
        for line in text.splitlines():
            key, _, value = line.partition(" ")
            if key == "oom_kill":
                try:
                    return int(value)
                except ValueError:
                    return None
    return None


def _record_group(process: BaseProcess) -> int | None:
    """The tree child's recorded process group, recording it once the child leads a group of its own while it is
    unreaped (design Decision 15): running, or exited but not yet reaped, so its pid cannot have been reused. None
    until then (it has not called setpgid yet) and for a child not in tree mode. Never reaps the child."""
    if process not in _TREES:
        return None
    pgid = _TREES.get(process)
    if pgid is not None:
        return pgid
    try:
        popen = getattr(process, "_popen", None)  # multiprocessing sets `returncode` only when it reaps the child
        pid = process.pid
        if popen is None or pid is None or popen.returncode is not None:
            return None
        if os.getpgid(pid) == pid:
            _TREES[process] = pid
            return pid
    except (OSError, ValueError):  # gone, or already closed
        pass
    return None


def _wait_unreaped(process: BaseProcess, seconds: float) -> None:
    """Tree mode's poll: wait until the child exits or `seconds` pass without reaping it (unlike `join`), so a child
    that dies between two polls, leaving its workers behind, still has its group recorded before it is reaped."""
    from multiprocessing.connection import wait

    wait([process.sentinel], seconds)


def _kill(process: BaseProcess) -> None:
    """SIGKILL the child, and in tree mode its whole recorded process group (design Decision 15): `killpg` only for
    a group recorded as the child's own and never for the supervisor's own group; the child alone otherwise (it has
    not reached setpgid, so it started nothing yet). A group already gone is not an error. The caller joins."""
    pgid = _record_group(process)
    if pgid is not None and pgid != os.getpgrp():
        try:
            os.killpg(pgid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        except OSError as error:
            logger.warning("OCC build group could not be killed.", event="occ.group_kill_failed", pgid=pgid,
                           error=error)
    try:
        if process.is_alive():
            process.kill()
    except (ValueError, AssertionError):  # already closed
        pass


def _kill_trees_at_exit() -> None:
    """At interpreter exit, kill every live build tree and every idle warm child, so multiprocessing's own exit
    handler (registered before this one, so run after it) never waits on a non-daemonic child's `join()`
    (design Decisions 15 and 19)."""
    _close_warm_children()
    for process in list(_TREES):
        _kill(process)


def _register_exit_kill() -> None:
    """Register `_kill_trees_at_exit` once, after multiprocessing's own exit handler (which `multiprocessing.util`
    registers when it is first imported, lazily at the first `start()`), because atexit runs the last one first."""
    global _EXIT_KILL_REGISTERED
    import multiprocessing.util  # noqa: F401 - registers its exit handler now, before ours

    with _EXIT_KILL_LOCK:
        if not _EXIT_KILL_REGISTERED:
            atexit.register(_kill_trees_at_exit)
            _EXIT_KILL_REGISTERED = True


def kill_active_children() -> None:
    """Kill any still-running OCC workers (called from lifespan shutdown), each tree-mode child with its whole
    process group, even when its leader already died. Their monitoring threads observe the death within one join
    slice. Lifespan cancels the durable attempts first, leaving their leases available for normal reclamation. Idle
    warm children are killed too, and no more are started."""
    _close_warm_children()
    for process in list(_ACTIVE):
        _record_group(process)  # a tree child's group, before is_alive() may reap a child that just exited
        try:
            alive = process.is_alive()
        except ValueError:  # already closed
            continue
        if alive:
            logger.warning("Killing OCC worker for shutdown.", event="occ.shutdown_kill", child_pid=process.pid)
            process._operational_shutdown_requested = True
        if alive or process in _TREES:
            _kill(process)
    for process in list(_ACTIVE):
        try:
            process.join(_KILL_GRACE_SECONDS)
        except (ValueError, AssertionError):
            continue


@dataclass
class _IdleChild:
    process: BaseProcess
    connection: Any  # the parent's end of the job pipe
    spawned: float  # monotonic
    hidden_ms: int | None = None  # spawn to ready, once the child said ready
    import_ms: int | None = None
    rss_mb: float | None = None


class WarmChildren:
    """Idle tree-mode build children of one kind, each started with `preload` imported and handed exactly one job
    (supervise-cad-build-process-tree, design Decision 19; runtime-v2 §3.3). At most `size` are idle at a time (one
    per build slot). `take()` hands over a ready one and spawns its replacement at once; with none ready the job takes
    today's cold spawn, with identical outcomes. Every idle child is killed by `close()`, which kill_active_children()
    and the exit kill call. Started by the conversion runner, and by the API while its in-process worker converts."""

    def __init__(self, kind: str, size: int, preload: tuple[str, ...]) -> None:
        self.kind, self.size, self.preload = kind, max(1, int(size)), tuple(preload)
        self._idle: list[_IdleChild] = []
        self._lock = threading.Lock()
        self._closed = False

    def _spawn(self) -> None:
        ctx = multiprocessing.get_context("spawn")
        parent, child = ctx.Pipe(duplex=True)
        process = ctx.Process(target=_warm_child_main, args=(child, self.preload, time.time()), daemon=False,
                              name=f"occ-warm-{self.kind}")
        process.start()
        child.close()
        self._idle.append(_IdleChild(process, parent, time.monotonic()))

    def _discard(self, idle: _IdleChild) -> None:
        self._idle.remove(idle)
        try:
            if idle.process.is_alive():
                idle.process.kill()
            idle.process.join(_KILL_GRACE_SECONDS)
            idle.process.close()
        except (ValueError, AssertionError):
            pass
        idle.connection.close()

    def _refresh(self, idle: _IdleChild) -> bool:
        """Whether `idle` is alive and has said ready; a dead one, or one not ready in time, is discarded."""
        if idle.hidden_ms is None:
            try:
                if idle.connection.poll():
                    _ready, idle.hidden_ms, idle.import_ms, idle.rss_mb = idle.connection.recv()
            except (EOFError, OSError, ValueError):
                pass
        if not idle.process.is_alive() or (
                idle.hidden_ms is None and time.monotonic() - idle.spawned > _WARM_READY_SECONDS):
            self._discard(idle)
            return False
        return idle.hidden_ms is not None

    def fill(self) -> None:
        """Spawn idle children up to `size`."""
        with self._lock:
            if not self._closed:
                while len(self._idle) < self.size:
                    self._spawn()

    def take(self) -> _IdleChild | None:
        """A ready idle child for one job, its replacement spawned at once; None (a cold spawn) when none is ready."""
        with self._lock:
            if self._closed:
                return None
            chosen = next((idle for idle in list(self._idle) if self._refresh(idle)), None)
            if chosen is not None:
                self._idle.remove(chosen)
            while len(self._idle) < self.size:
                self._spawn()
            return chosen

    def idle_processes(self) -> list[BaseProcess]:
        with self._lock:
            return [idle.process for idle in self._idle]

    def close(self) -> None:
        """Kill every idle child and spawn no more."""
        with self._lock:
            self._closed = True
            for idle in list(self._idle):
                self._discard(idle)


def start_warm_children(kind: str, size: int, preload: tuple[str, ...]) -> WarmChildren:
    """Keep `size` warm children of `kind` (tree mode only), from the start of the process that converts: the
    conversion runner, or the API while its in-process worker claims builds (design Decision 19)."""
    _register_exit_kill()
    warm = _WARM[kind] = WarmChildren(kind, size, preload)
    warm.fill()
    return warm


def _close_warm_children() -> None:
    for warm in list(_WARM.values()):
        warm.close()
    _WARM.clear()


def _maybe_inject_test_fault() -> None:
    """Verification hook: when KYUMI_OCC_TEST_SIGNAL names a signal (e.g. SIGSEGV), the
    worker kills itself with it before doing any work — a controlled stand-in for a
    native OCC crash. Read only here, in the child; never set it in production."""
    name = os.environ.get("KYUMI_OCC_TEST_SIGNAL", "").strip()
    if not name:
        return
    signum = getattr(signal, name, None)
    if not isinstance(signum, signal.Signals):
        logger.error("Invalid OCC fault-injection signal; ignoring.", event="occ.test_signal_invalid")
        return
    logger.error(
        "Intentionally crashing OCC worker for testing.", event="occ.test_signal", signal=int(signum),
    )
    os.kill(os.getpid(), signum)


def _error_record(exc: BaseException) -> dict[str, Any]:
    record: dict[str, Any] = {
        "v": _RESULT_VERSION,
        "kind": "error",
        "exc_class": type(exc).__name__,
        "code": None,
        "message": str(exc),
        "details": None,
        "traceback": traceback.format_exc(),
        "_operational_diagnostics": safe_exception_summary(exc),
    }
    if isinstance(exc, ProcessingError):
        code = exc.code
        record["code"] = code.value if isinstance(code, ErrorCode) else str(code)
        record["message"] = exc.message
        record["details"] = exc.details
    return record


def _write_atomic(result_path: Path, record: dict[str, Any]) -> None:
    temp_path = result_path.with_suffix(".tmp")
    with temp_path.open("wb") as handle:
        pickle.dump(record, handle)
    os.replace(temp_path, result_path)


def _enter_own_group() -> None:
    """Tree mode, first thing in the child (design Decision 14): lead a process group of its own, which every
    process it starts inherits, then make the tree the kernel's first out-of-memory victim (skipped without /proc)."""
    os.setpgid(0, 0)
    try:
        with open("/proc/self/oom_score_adj", "w", encoding="ascii") as handle:
            handle.write(_TREE_OOM_SCORE_ADJ)
    except OSError:
        pass


def _child_main(
    target: Callable[..., Any],
    args: tuple[Any, ...],
    kwargs: dict[str, Any],
    result_path_str: str,
    observation_context: dict[str, object] | None = None,
    tree: bool = False,
) -> None:
    """Child entry. Exits 0 whenever Python keeps control — success and serialized
    failure alike — so the parent can read a non-zero exit as a native death."""
    if tree:
        _enter_own_group()
    _prepare_child()
    _run_job(target, args, kwargs, result_path_str, observation_context)


def _prepare_child() -> None:
    import faulthandler
    import sys

    # The child inherits stderr → container logs; faulthandler makes a native crash
    # leave a stack trace there instead of dying silently.
    logging.basicConfig(stream=sys.stderr, level=logging.INFO)
    faulthandler.enable()


def _warm_child_main(connection: Any, preload: tuple[str, ...], spawned_at: float) -> None:
    """A warm build child (design Decision 19; runtime-v2 §3.3): tree mode, the `preload` modules imported, then
    `ready` (with the wall-clock time it took since the parent spawned it, the import time and its memory), then
    exactly one job, received at hand-off: fault injection, the operational context and the target as a cold child
    runs them. The parent closing the connection (no job) ends it."""
    import importlib

    _enter_own_group()
    _prepare_child()
    imported = time.perf_counter()
    for name in preload:
        importlib.import_module(name)
    connection.send(("ready", round((time.time() - spawned_at) * 1000), round((time.perf_counter() - imported) * 1000),
                     _read_rss_mb(os.getpid())))
    try:
        job = connection.recv()
    except (EOFError, OSError):
        return
    connection.close()
    _run_job(*job)


def _run_job(
    target: Callable[..., Any],
    args: tuple[Any, ...],
    kwargs: dict[str, Any],
    result_path_str: str,
    observation_context: dict[str, object] | None = None,
) -> None:
    """One job in a child, cold or warm: the fault-injection hook first, then the target, its record written."""
    _maybe_inject_test_fault()

    with operational_context(inherit=False, **(observation_context or {})):
        result_path = Path(result_path_str)
        try:
            payload = target(*args, **kwargs)
            record: dict[str, Any] = {"v": _RESULT_VERSION, "kind": "ok", "payload": payload}
            try:
                _write_atomic(result_path, record)
            except Exception as exc:  # noqa: BLE001 - unpicklable payload must not read as a crash
                _write_atomic(
                    result_path,
                    _error_record(
                        ProcessingError(
                            ErrorCode.PROCESSING_FAILED,
                            f"OCC worker result could not be serialized: {exc}",
                        )
                    ) | {"_operational_diagnostics": safe_exception_summary(exc)},
                )
        except BaseException as exc:  # noqa: BLE001 - the whole point: serialize, exit 0
            _write_atomic(result_path, _error_record(exc))


def _rebuild_known_exception(record: dict[str, Any]) -> Exception | None:
    """Reconstruct the exception types the services' except-branches dispatch on.

    Reconstructed by registry, never unpickled: ProcessingError's (code, message)
    constructor breaks pickle's default `cls(*args)` round-trip, and
    ModelStructureLimitExceeded must come back as its own type or the caller's
    `except ModelStructureLimitExceeded` branch (which records reason='too_large') is lost.
    """
    message = record.get("message") or "OCC worker failed."
    details = record.get("details")
    exc_class = record.get("exc_class")
    if exc_class == "ModelStructureLimitExceeded":
        return ModelStructureLimitExceeded(message, details)
    if exc_class == "ProcessingError":
        raw_code = record.get("code")
        try:
            code = ErrorCode(raw_code)
        except ValueError:
            code = ErrorCode.PROCESSING_FAILED
        return ProcessingError(code, message, details)
    return None


def _load_result(result_path: Path) -> dict[str, Any] | None:
    try:
        with result_path.open("rb") as handle:
            record = pickle.load(handle)
    except FileNotFoundError:
        return None
    except Exception as exc:  # noqa: BLE001 - a corrupt file maps to a crash, never raw errors
        logger.warning("OCC worker result is unreadable.", event="occ.result_unreadable", error=exc)
        return None
    if not isinstance(record, dict) or record.get("v") != _RESULT_VERSION:
        logger.warning("OCC worker result has an unsupported shape/version.", event="occ.result_invalid")
        return None
    return record


def _describe_death(exitcode: int | None, label: str) -> str:
    if exitcode is not None and exitcode < 0:
        signum = -exitcode
        try:
            name = signal.Signals(signum).name
        except ValueError:
            name = "unknown signal"
        hint = " — possibly out of memory" if signum == signal.SIGKILL else ""
        return f"OCC worker for {label} died with signal {signum} ({name}){hint}."
    return f"OCC worker for {label} exited with code {exitcode} without a readable result."


def _oom_kills_since(before: int | None, process: BaseProcess, *, build_failed: bool) -> int:
    """Tree mode, once the build has ended: how many out-of-memory kills the container's cgroup counted since the
    spawn (0 when none, or when the count cannot be read), each rise logged once as `occ.oom_killed`
    (design Decision 17)."""
    if before is None:
        return 0
    after = _read_oom_kills()
    if after is None or after <= before:
        return 0
    kills = after - before
    logger.log(logging.ERROR if build_failed else logging.WARNING,
               "The kernel killed a process of an OCC build tree for memory.", event="occ.oom_killed",
               child_pid=process.pid, oom_kills=kills, build_failed=build_failed)
    return kills


def run_in_occ_subprocess(
    target: Callable[..., Any],
    /,
    *args: Any,
    timeout_s: float,
    work_dir: Path,
    crash_error_code: ErrorCode,
    label: str,
    kind: str = "other",
    max_rss_mb: float | None = None,
    rss_error_code: ErrorCode | None = None,
    timeout_error_code: ErrorCode | None = None,
    interrupt: threading.Event | None = None,
    stats: ChildStats | None = None,
    tree: bool = False,
    on_poll: Callable[[], None] | None = None,
    **kwargs: Any,
) -> Any:
    """Run `target(*args, **kwargs)` in a spawned child and return its result.

    Synchronous by design — callers already run inside asyncio.to_thread, so the
    services' orchestration and semaphores are untouched. `target` must be a
    module-level function and all arguments picklable. Raises ProcessingError (with
    `crash_error_code`) for native deaths, timeouts, and unreadable results;
    re-raises the child's own ProcessingError/ModelStructureLimitExceeded faithfully so the
    callers' existing except-branches behave exactly as they did in-process.

    `kind` (one of OCC_KINDS) is counted while the child lives (`active_count`). With
    `max_rss_mb`, the child's VmRSS is polled every 250 ms and the child is killed when over,
    raising `rss_error_code`; a timeout raises `timeout_error_code` when given.

    `interrupt`, `stats` and `tree` belong to the supervisor and never reach `target`
    (drain-cad-worker-on-shutdown). Once `interrupt` is set, the child is stopped within one
    250 ms poll as a shutdown kill (its `occ.child_unavailable` record says `shutdown_requested`)
    and `ErrorCode.JOB_INTERRUPTED` is raised. `stats.peak_rss_mb` keeps the largest VmRSS sampled.

    `tree` (supervise-cad-build-process-tree, design Decisions 14-17): the child is not daemonic and leads its
    own process group; `max_rss_mb` caps the memory of the whole group, every kill is a group kill, and a SIGKILL
    death of the child or the converter's pool failure (POOL_WORKER_FAILURE), while the container's out-of-memory
    count rose, raises `rss_error_code` (the kernel's out-of-memory killer stopped a process of the tree).

    `on_poll` (publish-cad-view-before-index, design Decision 2) is the supervisor's own too and never reaches
    `target`: it is called once per pass of the 250 ms loop, after that pass's interrupt and memory checks and never
    after the loop, so the caller can read what the child has left in its work directory. It must return within
    milliseconds. An exception from it is logged once per run (`occ.on_poll_failed`) and swallowed; later passes
    still call it.
    """
    ctx = multiprocessing.get_context("spawn")
    result_path = Path(work_dir) / f"occ-result-{uuid.uuid4().hex}.pkl"
    job = (target, tuple(args), dict(kwargs), str(result_path), {
        key: value for key, value in current_operational_context().items()
        if key in {"worker_id", "worker_kind", "organization_id", "project_id", "job_id",
                   "file_version_id", "run_id", "operation_id", "attempt", "request_id"}
    })
    # A warm child (design Decision 19) when the process keeps some and one of this kind is ready; else a cold spawn.
    warm = _WARM.get(kind) if tree else None
    idle = warm.take() if warm is not None else None
    if idle is not None:
        process = idle.process
        logger.info("OCC worker handed to a warm child.", event="occ.warm_child_taken", child_pid=process.pid,
                    spawn_hidden_ms=idle.hidden_ms, import_ms=idle.import_ms, idle_rss_mb=idle.rss_mb)
    else:
        process = ctx.Process(target=_child_main, args=(*job, tree), daemon=not tree,
                              name=f"occ-worker-{label.replace(' ', '-')[:48]}")
    if stats is not None:
        stats.spawn_hidden_ms = idle.hidden_ms if idle is not None else 0
    _ACTIVE.add(process)
    with _ACTIVE_KINDS_LOCK:
        _ACTIVE_KINDS[kind] += 1
    rss_cap = float(max_rss_mb) if max_rss_mb else None
    sample_rss = rss_cap is not None or stats is not None
    poll_seconds = (_RSS_POLL_SECONDS if sample_rss or interrupt is not None or tree or on_poll is not None
                    else _JOIN_POLL_SECONDS)
    interrupted = False
    poll_failed = False
    oom_before: int | None = None
    if tree:
        _TREES[process] = None
        _register_exit_kill()
        oom_before = _read_oom_kills()
    try:
        if idle is not None:
            _record_group(process)  # it set its group before it said ready
            try:
                idle.connection.send(job)
            except OSError:
                pass  # it died since it said ready: the loop below sees a native death, as for a cold child
            idle.connection.close()
        else:
            process.start()
        deadline = time.monotonic() + max(1.0, float(timeout_s))  # from the hand-off (design Decision 19)
        while process.is_alive() and time.monotonic() < deadline:
            if tree:
                _wait_unreaped(process, poll_seconds)
                pgid = _record_group(process)
            else:
                process.join(poll_seconds)
                pgid = None
            if interrupt is not None and interrupt.is_set() and process.is_alive():
                # A shutdown kill, as kill_active_children() makes one: the record below says so.
                interrupted = True
                process._operational_shutdown_requested = True
                _kill(process)
                process.join(_KILL_GRACE_SECONDS)
                break
            if sample_rss and process.is_alive():
                # Tree mode reads the whole recorded group from /proc; the child alone before it is recorded and
                # wherever /proc is missing (a developer's Mac).
                rss_mb = (_group_rss_mb(pgid) if pgid is not None and os.path.isdir("/proc/self") else None) \
                    or _read_rss_mb(process.pid)
                if rss_mb is not None and stats is not None:
                    stats.peak_rss_mb = max(stats.peak_rss_mb or 0.0, round(rss_mb, 1))
                if rss_cap is not None and rss_mb is not None and rss_mb > rss_cap:
                    _kill(process)
                    process.join(_KILL_GRACE_SECONDS)
                    logger.error("OCC worker exceeded its memory cap and was killed.",
                                 event="occ.rss_exceeded", child_pid=process.pid,
                                 rss_mb=round(rss_mb, 1), max_rss_mb=rss_cap,
                                 **({"scope": "tree"} if tree else {}))
                    raise ProcessingError(
                        rss_error_code or crash_error_code,
                        f"OCC worker for {label} exceeded {int(rss_cap)} MB of memory and was killed.",
                        details={"rss_mb": round(rss_mb, 1), "max_rss_mb": rss_cap},
                    )
            if on_poll is not None:
                try:
                    on_poll()
                except Exception as error:  # noqa: BLE001 - the caller's poll never ends or fails the job
                    if not poll_failed:
                        poll_failed = True
                        logger.warning("The OCC supervisor's poll callback failed.", event="occ.on_poll_failed",
                                       child_pid=process.pid, error=error)
        if process.is_alive():
            # kill + reap here (not just in finally) so exitcode reflects the kill
            # before we raise, and the message can honestly say "was killed".
            _kill(process)
            process.join(_KILL_GRACE_SECONDS)
            logger.error("OCC worker exceeded its deadline and was killed.",
                         event="occ.timed_out", timeout_seconds=timeout_s, child_pid=process.pid)
            raise ProcessingError(
                timeout_error_code or crash_error_code,
                f"OCC worker for {label} timed out after {int(timeout_s)}s and was killed.",
            )

        record = _load_result(result_path)
        if process.exitcode == 0 and record is not None:
            if record.get("kind") == "ok":
                if tree:
                    _oom_kills_since(oom_before, process, build_failed=False)
                return record.get("payload")
            known = _rebuild_known_exception(record)
            logger.warning("OCC worker returned a Python failure.", event="occ.child_error",
                           child_pid=process.pid, child_exit_code=process.exitcode,
                           child_evidence=_validated_child_summary(record.get("_operational_diagnostics")) is not None)
            oom_kills = _oom_kills_since(oom_before, process, build_failed=True) if tree else 0
            if known is not None:
                known._operational_child_diagnostics = record.get("_operational_diagnostics")
                raise known
            if oom_kills and record.get("exc_class") == POOL_WORKER_FAILURE:
                # A pool worker the kernel killed for memory: the converter reports its pool failed (Decision 17).
                raise _out_of_memory(label, rss_error_code or crash_error_code, oom_kills)
            error = ProcessingError(
                crash_error_code,
                f"OCC worker for {label} raised {record.get('exc_class')}: "
                f"{record.get('message')}",
                details={"traceback": record.get("traceback")},
            )
            error._operational_child_diagnostics = record.get("_operational_diagnostics")
            raise error
        exitcode = process.exitcode
        shutdown_requested = getattr(process, "_operational_shutdown_requested", False)
        logger.log(logging.WARNING if shutdown_requested else logging.ERROR,
                     "OCC worker was interrupted by shutdown." if shutdown_requested else "OCC worker ended without usable result evidence.",
                     event="occ.child_unavailable",
                     child_pid=process.pid, child_exit_code=exitcode,
                     signal=-exitcode if exitcode is not None and exitcode < 0 else None,
                     reason="shutdown_requested" if shutdown_requested else "signal" if exitcode is not None and exitcode < 0 else "missing_result" if exitcode == 0 else "nonzero_exit",
                     possible_oom=exitcode == -signal.SIGKILL and not shutdown_requested)
        if interrupted:
            raise ProcessingError(ErrorCode.JOB_INTERRUPTED, f"OCC worker for {label} was stopped for shutdown.")
        if tree and not shutdown_requested:
            oom_kills = _oom_kills_since(oom_before, process, build_failed=True)
            if oom_kills and exitcode == -signal.SIGKILL:
                raise _out_of_memory(label, rss_error_code or crash_error_code, oom_kills)
        raise ProcessingError(crash_error_code, _describe_death(process.exitcode, label))
    finally:
        if tree:
            # The whole recorded group, even when the leader already exited: its workers may outlive a crash.
            _kill(process)
            if process.is_alive():
                process.join(_KILL_GRACE_SECONDS)
        elif process.is_alive():
            process.kill()
            process.join(_KILL_GRACE_SECONDS)
        _ACTIVE.discard(process)
        _TREES.pop(process, None)
        with _ACTIVE_KINDS_LOCK:
            _ACTIVE_KINDS[kind] -= 1
            if _ACTIVE_KINDS[kind] <= 0:
                del _ACTIVE_KINDS[kind]
        try:
            process.close()
        except ValueError:
            logger.error("OCC worker survived kill; abandoning it.", event="occ.kill_incomplete")
        result_path.unlink(missing_ok=True)
        result_path.with_suffix(".tmp").unlink(missing_ok=True)


def _out_of_memory(label: str, code: ErrorCode, kills: int) -> ProcessingError:
    """The terminal error of a build tree the kernel's out-of-memory killer stopped (design Decision 17)."""
    return ProcessingError(code, f"OCC worker for {label} ran out of memory and was killed.",
                           details={"oom_kills": kills})
