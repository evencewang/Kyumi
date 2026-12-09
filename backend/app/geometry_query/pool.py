"""The supervisor's warm worker pool, admission, fairness and the poison breaker (design
Decisions 5 and 6). Runs in the uvicorn event loop; never imports OCC.

- **Admission.** Per organization at most 1 request in flight and 2 waiting; a global bound on
  waiting requests. Overflow answers busy at once. Dispatch takes, among waiting requests whose
  organization has nothing in flight, the one whose organization was served least recently
  (then the oldest), so organizations take turns. An idle child that last served the same
  (org, digest, generation) is preferred.
- **Children.** N spawned children pre-import OCC and serve one job at a time over a pipe; a
  reader thread per child forwards its messages to the loop. At the request deadline the child
  is killed and the deadline answer goes out at once; the reap and the respawn run in the
  background. VmRSS is polled every 250 ms while a child is busy; a busy child over the cap is
  killed, an idle one over the cap or past K jobs is retired and then replaced, so there are
  never N + 1 children.
"""

from __future__ import annotations

import asyncio
import itertools
import multiprocessing
import os
import threading
import time
from collections import Counter, OrderedDict
from collections.abc import Callable, Hashable
from dataclasses import dataclass, field
from typing import Any

from app.core.observability import OperationalLogger

logger = OperationalLogger(__name__)

RSS_POLL_SECONDS = 0.25
KILL_GRACE_SECONDS = 5.0
READY_TIMEOUT_SECONDS = 180.0
RESPAWN_BACKOFF_SECONDS = 2.0
PER_ORG_IN_FLIGHT = 1
PER_ORG_WAITING = 2


class Busy(Exception):
    pass


class NotReady(Exception):
    pass


class DeadlinePassed(Exception):
    """The deadline passed before a child was free (no dispatch)."""


class DeadlineKilled(Exception):
    """The deadline passed during compute; the child was killed. `ran_seconds` is how long the
    query in `slot` had been computing (0 when no query had started)."""

    def __init__(self, slot: int | None, ran_seconds: float = 0.0) -> None:
        super().__init__("deadline")
        self.slot = slot
        self.ran_seconds = ran_seconds


class WorkerDied(Exception):
    def __init__(self, reason: str, slot: int | None) -> None:
        super().__init__(reason)
        self.reason = reason
        self.slot = slot


class Cancelled(Exception):
    """The organization is being purged."""


def read_rss_mb(pid: int | None) -> float | None:
    """A child's resident memory in MB: /proc on Linux, `ps` elsewhere; None when unreadable."""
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


# ------------------------------------------------------------------------------------------
# Poison breaker
# ------------------------------------------------------------------------------------------


class Breaker:
    """Pauses one (org, digest, generation, definitionId) whose queries keep failing, by cause:

    - `death` (a native death or the memory cap, the poison signal): 2 within 10 minutes pause it
      for 10 minutes;
    - `deadline` (a query killed at the deadline after computing for a while): 3 within 2 minutes
      pause it for 60 s. The killed query itself is remembered (`SlowQueries`) and not dispatched
      again, so these charges come from different queries: one slow selection never pauses a file.
    """

    RULES: dict[str, tuple[int, float, float]] = {"death": (2, 600.0, 600.0), "deadline": (3, 120.0, 60.0)}

    def __init__(self, *, rules: dict[str, tuple[int, float, float]] | None = None,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self.rules = dict(rules or self.RULES)
        self.clock = clock
        self.charges: dict[tuple[str, ...], list[tuple[str, float]]] = {}  # key -> [(cause, at)]
        self.open_until: dict[tuple[str, ...], float] = {}

    def charge(self, keys: list[tuple[str, ...]], cause: str = "death") -> list[tuple[str, ...]]:
        threshold, _window, open_for = self.rules[cause]
        now = self.clock()
        opened = []
        for key in keys:
            recent = [(kind, at) for kind, at in self.charges.get(key, []) if now - at < self.rules[kind][1]]
            recent.append((cause, now))
            self.charges[key] = recent
            if sum(kind == cause for kind, _ in recent) >= threshold and not self.is_open(key):
                self.open_until[key] = now + open_for
                self.charges.pop(key, None)
                opened.append(key)
        return opened

    def is_open(self, key: tuple[str, ...]) -> bool:
        until = self.open_until.get(key)
        if until is None:
            return False
        if self.clock() >= until:
            del self.open_until[key]
            return False
        return True

    def purge(self, org: str) -> int:
        keys = [key for key in (*self.charges, *self.open_until) if key[0] == org]
        for key in keys:
            self.charges.pop(key, None)
            self.open_until.pop(key, None)
        return len(set(keys))


class SlowQueries:
    """Queries killed at the deadline, by (org, digest, generation, signature): asked again within
    10 minutes, such a query is answered at once as too complex instead of holding a worker for
    the whole deadline again, while every other query on the file still runs. Bounded: the
    oldest entry goes first."""

    def __init__(self, *, remember_seconds: float = 600.0, capacity: int = 1024,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self.remember_for = remember_seconds
        self.capacity = capacity
        self.clock = clock
        self.until: OrderedDict[tuple[str, ...], float] = OrderedDict()

    def remember(self, key: tuple[str, ...]) -> None:
        self.until[key] = self.clock() + self.remember_for
        self.until.move_to_end(key)
        while len(self.until) > self.capacity:
            self.until.popitem(last=False)

    def is_slow(self, key: tuple[str, ...]) -> bool:
        until = self.until.get(key)
        if until is None:
            return False
        if self.clock() >= until:
            del self.until[key]
            return False
        return True

    def purge(self, org: str) -> int:
        keys = [key for key in self.until if key[0] == org]
        for key in keys:
            del self.until[key]
        return len(keys)


# ------------------------------------------------------------------------------------------
# Children
# ------------------------------------------------------------------------------------------


@dataclass(eq=False)
class Child:
    number: int
    process: Any = None
    conn: Any = None
    state: str = "starting"  # starting | idle | busy | retiring | dead
    jobs: int = 0
    orgs: set[str] = field(default_factory=set)
    last_key: Hashable | None = None
    current_slot: int | None = None
    slot_started: float | None = None  # time.monotonic() when the current query started
    job_id: int | None = None
    pending: asyncio.Future[Any] | None = None
    ready: asyncio.Future[None] | None = None
    exit_reason: str | None = None  # why the supervisor ended it (deadline, rss, count, purge, drain)
    retire_after_job: str | None = None
    rss_mb: float | None = None
    spawned_at: float = 0.0
    was_warm: bool = False

    @property
    def pid(self) -> int | None:
        return getattr(self.process, "pid", None)

    @property
    def warm(self) -> bool:
        return self.state in ("idle", "busy")


@dataclass(eq=False)
class Ticket:
    seq: int
    org: str
    key: Hashable | None = None
    future: asyncio.Future[Child] | None = None
    ready: bool = False
    dispatched: bool = False
    finished: bool = False
    queued_at: float = 0.0
    # A long operation (properties, section_profile_v1): admitted beside the organization's slot,
    # so quick picks keep answering during a 30 s Properties (R4-4A; 3.2b review N4). Bounded per
    # (org, bundle) by the supervisor's long_in_flight and by the global queue.
    long: bool = False


class WorkerPool:
    def __init__(self, *, workers: int, recycle_after: int, max_rss_mb: float, child_config: dict[str, Any],
                 queue_limit: int, target: Callable[..., None] | None = None) -> None:
        self.size = workers
        self.recycle_after = recycle_after
        self.max_rss_mb = max_rss_mb
        self.child_config = dict(child_config)
        self.queue_limit = queue_limit
        self._target = target
        self.children: list[Child] = []
        self._numbers = itertools.count(1)
        self._seq = itertools.count(1)
        self._jobs = itertools.count(1)
        self._turn = itertools.count(1)
        self._waiting: list[Ticket] = []  # admitted, not yet dispatched (FIFO by seq)
        self._org_count: Counter[str] = Counter()
        self._in_flight: set[str] = set()
        self._last_served: dict[str, int] = {}
        self._background: set[asyncio.Task[Any]] = set()
        self._ctx = multiprocessing.get_context("spawn")
        self.draining = False
        self.stopped = False
        self.dispatched_jobs = 0

    # -- lifecycle ------------------------------------------------------------------------

    def _spawn_background(self, coroutine: Any) -> asyncio.Task[Any]:
        task = asyncio.get_running_loop().create_task(coroutine)
        self._background.add(task)
        task.add_done_callback(self._background.discard)
        return task

    async def start(self) -> None:
        for _ in range(self.size):
            self._spawn_background(self._spawn())

    def warm_count(self) -> int:
        return sum(1 for child in self.children if child.warm)

    async def wait_warm(self, count: int = 1, timeout: float = READY_TIMEOUT_SECONDS) -> None:
        deadline = time.monotonic() + timeout
        while self.warm_count() < count:
            if time.monotonic() > deadline:
                raise TimeoutError("children did not become warm")
            await asyncio.sleep(0.05)

    async def _spawn(self) -> None:
        if self.draining or self.stopped:
            return
        from app.geometry_query.child import child_main

        loop = asyncio.get_running_loop()
        child = Child(number=next(self._numbers), spawned_at=time.monotonic())
        child.ready = loop.create_future()
        parent_conn, child_conn = self._ctx.Pipe()
        process = self._ctx.Process(target=self._target or child_main, args=(child_conn, self.child_config),
                                    daemon=True, name=f"cad-query-child-{child.number}")
        child.process, child.conn = process, parent_conn
        self.children.append(child)
        try:
            await asyncio.to_thread(process.start)
        except Exception:  # noqa: BLE001 - a failed spawn is retried after a backoff
            self.children.remove(child)
            logger.error("A geometry query child could not be started.", event="cad_query.worker_spawn_failed")
            await asyncio.sleep(RESPAWN_BACKOFF_SECONDS)
            self._spawn_background(self._spawn())
            return
        child_conn.close()
        threading.Thread(target=self._reader, args=(child, loop), daemon=True,
                         name=f"cad-query-reader-{child.number}").start()
        try:
            await asyncio.wait_for(asyncio.shield(child.ready), READY_TIMEOUT_SECONDS)
        except (TimeoutError, asyncio.CancelledError, WorkerDied):
            if child.state != "dead":
                child.exit_reason = child.exit_reason or "startup"
                self._kill(child)
            return

    def _reader(self, child: Child, loop: asyncio.AbstractEventLoop) -> None:
        while True:
            try:
                message = child.conn.recv()
            except (EOFError, OSError):
                message = None
            except Exception:  # noqa: BLE001 - an unreadable message is a dead channel
                message = None
            try:
                if message is None:
                    loop.call_soon_threadsafe(self._on_eof, child)
                    return
                loop.call_soon_threadsafe(self._on_message, child, message)
            except RuntimeError:  # the loop is closed (shutdown)
                return

    def _on_message(self, child: Child, message: Any) -> None:
        kind = message.get("t") if isinstance(message, dict) else None
        if kind == "ready":
            if child.state == "starting":
                child.state = "idle"
                child.was_warm = True
                child.rss_mb = message.get("rssMb")
                logger.info("Geometry query child started.", event="cad_query.worker_started",
                            worker=child.number, spawn_ms=round((time.monotonic() - child.spawned_at) * 1000, 1),
                            import_ms=message.get("importMs"))
                if child.ready is not None and not child.ready.done():
                    child.ready.set_result(None)
                self._pump()
        elif kind == "start":
            if message.get("job") == child.job_id:
                child.current_slot = message.get("slot")
                child.slot_started = time.monotonic()
        elif kind == "result":
            if message.get("job") == child.job_id and child.pending is not None and not child.pending.done():
                child.pending.set_result(message)

    def _on_eof(self, child: Child) -> None:
        was = child.state
        child.state = "dead"
        if child.ready is not None and not child.ready.done():
            child.ready.set_exception(WorkerDied("startup", None))
            child.ready.exception()
        if child.pending is not None and not child.pending.done():
            child.pending.set_exception(WorkerDied(child.exit_reason or "crash", child.current_slot))
            child.pending.exception()  # an awaiting request still gets it; nobody else logs it
        if child.exit_reason is None:  # nobody asked it to go: a native death
            child.exit_reason = "crash"
            self._spawn_background(self._reap(child, respawn=not self.draining, died=was != "retiring"))

    def _kill(self, child: Child) -> None:
        """SIGKILL now; the join and the respawn run in the background."""
        try:
            if child.process is not None and child.process.is_alive():
                child.process.kill()
        except (ValueError, OSError):
            pass
        self._spawn_background(self._reap(child, respawn=not self.draining))

    async def _reap(self, child: Child, *, respawn: bool, died: bool = False) -> None:
        if child in self.children:
            self.children.remove(child)
        try:
            await asyncio.to_thread(child.process.join, KILL_GRACE_SECONDS)
            if child.process.is_alive():
                child.process.kill()
                await asyncio.to_thread(child.process.join, KILL_GRACE_SECONDS)
        except (ValueError, AssertionError, OSError):
            pass
        exitcode = getattr(child.process, "exitcode", None)
        if died:
            logger.error("Geometry query child died.", event="cad_query.worker_died", worker=child.number,
                         exit_code=exitcode, possible_oom=exitcode == -9)
        reason = child.exit_reason or "crash"
        if reason != "drain":
            logger.info("Geometry query child recycled.", event="cad_query.worker_recycled", worker=child.number,
                        reason=reason, jobs=child.jobs)
        try:
            child.conn.close()
        except OSError:
            pass
        try:
            child.process.close()
        except ValueError:
            pass
        child.state = "dead"
        if respawn and not self.draining and not self.stopped:
            if reason in ("crash", "startup"):
                # A child that never became warm is not respawned in a tight loop.
                await asyncio.sleep(0.05 if child.was_warm else RESPAWN_BACKOFF_SECONDS)
            await self._spawn()

    async def _retire(self, child: Child, reason: str) -> None:
        """Ask an idle child to stop, wait for it to exit, then spawn its replacement."""
        child.state = "retiring"
        child.exit_reason = reason
        try:
            child.conn.send({"t": "stop"})
        except (OSError, ValueError):
            pass
        await self._reap(child, respawn=True)

    # -- admission ------------------------------------------------------------------------

    def admit(self, org: str, *, long: bool = False) -> Ticket:
        if self.draining or self.warm_count() == 0:
            raise NotReady()
        if not long and self._org_count[org] >= PER_ORG_IN_FLIGHT + PER_ORG_WAITING:
            raise Busy()
        if len(self._waiting) >= self.queue_limit:
            raise Busy()
        ticket = Ticket(seq=next(self._seq), org=org, queued_at=time.monotonic(), long=long)
        self._waiting.append(ticket)
        if not long:
            self._org_count[org] += 1
        return ticket

    async def acquire(self, ticket: Ticket, key: Hashable, deadline: float) -> Child:
        """Wait for this ticket's turn and an idle child; DeadlinePassed without dispatch."""
        loop = asyncio.get_running_loop()
        ticket.key = key
        ticket.future = loop.create_future()
        ticket.ready = True
        self._pump()
        remaining = deadline - loop.time()
        try:
            if remaining <= 0 and not ticket.future.done():
                raise TimeoutError
            return await asyncio.wait_for(asyncio.shield(ticket.future), timeout=max(remaining, 0.0))
        except TimeoutError:
            if ticket.future.done() and not ticket.future.cancelled() and ticket.future.exception() is None:
                return ticket.future.result()  # dispatched at the last moment
            raise DeadlinePassed() from None

    def _pump(self) -> None:
        while True:
            idle = [child for child in self.children if child.state == "idle"]
            if not idle:
                return
            eligible = [t for t in self._waiting if t.ready and (t.long or t.org not in self._in_flight)
                        and t.future is not None and not t.future.done()]
            if not eligible:
                return
            ticket = min(eligible, key=lambda t: (self._last_served.get(t.org, 0), t.seq))
            child = next((c for c in idle if c.last_key == ticket.key), None)
            if child is None:
                child = next((c for c in idle if c.last_key is None), idle[0])
            self._waiting.remove(ticket)
            ticket.dispatched = True
            if not ticket.long:
                self._in_flight.add(ticket.org)
            self._last_served[ticket.org] = next(self._turn)
            child.state = "busy"
            assert ticket.future is not None
            if not ticket.future.done():
                ticket.future.set_result(child)

    def finish(self, ticket: Ticket, child: Child | None) -> None:
        """The request is over: free its slot, return or recycle the child."""
        if ticket.finished:
            return
        ticket.finished = True
        if ticket in self._waiting:
            self._waiting.remove(ticket)
        if not ticket.long:
            self._org_count[ticket.org] -= 1
            if self._org_count[ticket.org] <= 0:
                del self._org_count[ticket.org]
        if ticket.dispatched and not ticket.long:
            self._in_flight.discard(ticket.org)
            future = ticket.future
            if child is None and future is not None and future.done() and not future.cancelled() \
                    and future.exception() is None:
                child = future.result()
        if child is not None and child.state == "busy":
            self._return(child)
        self._pump()

    def _return(self, child: Child) -> None:
        child.pending = None
        child.job_id = None
        child.current_slot = None
        child.slot_started = None
        if child.retire_after_job:
            self._spawn_background(self._retire(child, child.retire_after_job))
            return
        if child.jobs >= self.recycle_after:
            self._spawn_background(self._retire(child, "count"))
            return
        if child.rss_mb is not None and child.rss_mb > self.max_rss_mb:
            self._spawn_background(self._retire(child, "rss"))
            return
        child.state = "idle"

    def cancel_org(self, org: str) -> int:
        """Fail the organization's waiting (undispatched) tickets."""
        count = 0
        for ticket in [t for t in self._waiting if t.org == org and t.future is not None and not t.future.done()]:
            ticket.future.set_exception(Cancelled())
            ticket.future.exception()
            count += 1
        return count

    # -- one job --------------------------------------------------------------------------

    async def run(self, child: Child, job: dict[str, Any], deadline: float, org: str, key: Hashable) -> dict[str, Any]:
        """Send one job and wait for its one reply, the deadline, the RSS cap or a death."""
        loop = asyncio.get_running_loop()
        child.job_id = next(self._jobs)
        child.current_slot = None
        child.slot_started = None
        child.pending = loop.create_future()
        child.orgs.add(org)
        child.last_key = key
        child.jobs += 1
        self.dispatched_jobs += 1
        try:
            child.conn.send({**job, "t": "job", "job": child.job_id})
        except (OSError, ValueError):
            child.exit_reason = child.exit_reason or "crash"
            self._kill(child)
            raise WorkerDied("crash", None) from None
        watchdog = loop.create_task(self._watch(child))
        try:
            remaining = deadline - loop.time()
            if remaining <= 0:
                raise TimeoutError
            reply = await asyncio.wait_for(asyncio.shield(child.pending), timeout=remaining)
        except TimeoutError:
            slot = child.current_slot
            ran = time.monotonic() - child.slot_started if child.slot_started is not None else 0.0
            child.exit_reason = "deadline"
            child.state = "dead"
            self._kill(child)
            raise DeadlineKilled(slot, ran) from None
        finally:
            watchdog.cancel()
        payload = reply.get("payload") or {}
        if reply.get("kind") != "ok":
            return {"jobError": payload.get("errorClass", "error")}
        child.rss_mb = payload.get("rssMb") if payload.get("rssMb") is not None else child.rss_mb
        return payload

    async def _watch(self, child: Child) -> None:
        """Busy-child RSS watchdog: over the cap, the child is killed and the request fails."""
        while True:
            await asyncio.sleep(RSS_POLL_SECONDS)
            rss = await asyncio.to_thread(read_rss_mb, child.pid)
            if rss is None:
                continue
            child.rss_mb = rss
            if rss > self.max_rss_mb and child.pending is not None and not child.pending.done():
                child.exit_reason = "rss"
                child.pending.set_exception(WorkerDied("rss", child.current_slot))
                child.pending.exception()
                child.state = "dead"
                self._kill(child)
                return

    # -- purge and drain ------------------------------------------------------------------

    async def retire_org(self, org: str, timeout: float) -> int:
        """Retire every child that loaded this organization's data (after its current job) and
        wait for them to exit. Ending the process releases memory LRU eviction might keep."""
        targets = [child for child in self.children if org in child.orgs and child.state != "dead"]
        for child in targets:
            if child.state == "idle":
                self._spawn_background(self._retire(child, "purge"))
            elif child.state in ("busy", "starting"):
                child.retire_after_job = "purge"
            if child.last_key is not None and getattr(child.last_key, "org", None) == org:
                child.last_key = None
        deadline = time.monotonic() + timeout
        while any(child in self.children and child.state != "dead" for child in targets):
            if time.monotonic() > deadline:
                for child in targets:
                    if child in self.children and child.state != "dead":
                        child.exit_reason = "purge"
                        child.state = "dead"
                        if child.pending is not None and not child.pending.done():
                            child.pending.set_exception(WorkerDied("purge", child.current_slot))
                            child.pending.exception()
                        self._kill(child)
                break
            await asyncio.sleep(0.02)
        return len(targets)

    async def drain(self, timeout: float = 10.0) -> None:
        """Stop admission, give in-flight work up to `timeout`, then kill every child."""
        self.draining = True
        deadline = time.monotonic() + timeout
        while self._in_flight and time.monotonic() < deadline:
            await asyncio.sleep(0.02)
        self.stopped = True
        for ticket in list(self._waiting):
            if ticket.future is not None and not ticket.future.done():
                ticket.future.set_exception(NotReady())
                ticket.future.exception()
        for child in list(self.children):
            child.exit_reason = child.exit_reason or "drain"
            try:
                if child.process is not None and child.process.is_alive():
                    child.process.kill()
            except (ValueError, OSError):
                pass
        for child in list(self.children):
            try:
                await asyncio.to_thread(child.process.join, KILL_GRACE_SECONDS)
            except (ValueError, AssertionError, OSError):
                pass
        self.children.clear()
        for task in list(self._background):
            task.cancel()
