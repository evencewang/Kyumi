"""The definition pool (supervise-cad-build-process-tree, plan S4.3; design Decisions 1-10).

With a CPU budget of 2 or more, `convert()` runs the definition units' two passes (definition_units.run_view_unit and
run_index_unit; convert-cad-view-before-index) in spawned worker processes instead of one after another, and assembles
their unit records in source order exactly as the serial flow does, so the output is the same for any worker count:
  - sizing (Decision 2): W = min(the budget, a finite cgroup CPU quota, the CPU affinity count), logged when reduced,
    never `os.cpu_count()`; below 2, or in a daemonic process (which may not start children; Decision 8), the
    conversion stays serial. With a spare CPU (W of 3 or more) one worker fewer starts, and the largest unit meshes
    on two CPUs with BRepMesh's own threads (the optional item (a) of Decision 12, kept: it took 0.67 s off the
    drone's 4-CPU conversion, measured 2026-10-02);
  - when (measured 2026-10-02, so no file converts slower): workers start only for a STEP source of at least
    MIN_SOURCE_BYTES, whose read hides their start-up, that is an assembly of at least MIN_ASSEMBLY_OCCURRENCES placed
    components (a byte count over the file, a few milliseconds); once the units are known the pool runs them only when
    there are two or more and the largest holds at most LARGEST_SHARE of the weight (one dominant unit converts faster
    in the serial flow, meshed with BRepMesh's own threads); otherwise the workers are stopped and the flow is serial;
  - start-up before the read (Decision 3): `start()` creates a spawn-context executor whose initializer loads the
    kernel and the converter and turns BRepMesh's own threads off (Decision 6), submits W warm-up tasks that wait on a
    W-party barrier, so each lands on its own worker, and checks that W workers exist; it does not wait for them, so
    their start-up overlaps the parent's STEP read. The workers run below the parent's priority (nice 10) and, with no
    spare CPU, load the kernel on one CPU fewer than the pool, so the read keeps its CPU even under a CPU quota. The
    BLAS thread variables are 1 in the workers' environment;
  - the units (Decisions 4 and 5; convert-cad-view-before-index design Decision 1): two tasks per unit, a view task
    and an index task. Every view task is submitted first, by decreasing weight (3 x the first occurrence's BREP bytes
    + the others'), ties by unit index, then every index task in the same order. The executor hands tasks to workers
    in submission order, so no index task starts while a view task waits, and index tasks take the workers that view
    tasks leave: index work overlaps the last view tasks and never delays one. Each worker returns its task's records
    written by unit_record, and the parent reads them back by unit index, as the serial flow reads its own; the pool
    lives until the last task of either kind is in;
  - the parent only waits while tasks are in flight (Decision 7): no kernel call, so the executor's results drain.
    On each wake of its wait loop it collects results, hands over the view once its last record is in (`viewed`) and
    reads the indexing counters (`progressed`, `indexed`), all on the thread that called `run()`;
  - failures (Decision 9; convert-cad-view-before-index design Decision 12): a worker that dies, or never starts,
    ends the conversion with PoolWorkerFailure, a RuntimeError and never a ValueError (a refusal), after every worker
    has stopped. Tasks raise only what the serial flow would raise (refusals are records that assembly raises in
    source order); when several do, the one of the lowest unit index is raised, whatever the completion order, a
    unit's view task before its index task, and a worker death outranks them;
  - indexing progress (convert-cad-view-before-index design Decision 6): the pool makes a raw shared array of two
    integers per worker, and each worker takes one slot of it once, when it starts. An index task adds the parts and
    the weight of each finished work item to its worker's own slot, with no lock; the parent sums the slots in its
    wait loop. The array is inherited at spawn and lives in an unlinked temporary file, so a killed worker leaves
    nothing behind.
"""

import logging
import multiprocessing
import os
import signal
import time
from concurrent.futures import FIRST_COMPLETED, ProcessPoolExecutor, wait
from concurrent.futures.process import BrokenProcessPool
from pathlib import Path

logger = logging.getLogger(__name__)

CGROUP = Path("/sys/fs/cgroup")
BARRIER_SECONDS = 60.0  # a worker that has not loaded the kernel by then is a failed start
WAIT_SECONDS = 0.5  # the parent's wait between unit completions
BLAS_VARIABLES = ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS")
# Verification hook, read only in a pool worker before each task: a signal name (e.g. SIGSEGV) it kills itself with.
# The build child's own hook (restapi's KYUMI_OCC_TEST_SIGNAL) would kill the child first. Never set in production.
TEST_SIGNAL = "KYUMI_CAD_POOL_TEST_SIGNAL"
# When the pool is used (module docstring): a 2 MB STEP reads in about 0.5 s (arm64), longer than the workers' start;
# and an assembly: at least MIN_ASSEMBLY_OCCURRENCES placed components. A single part, even with several bodies, rarely
# spreads its work (brc20lr: three bodies, one with 94% of the weight); in the golden corpus every file of 2 MB or more
# is a single part (no occurrence) except the drone (159), and the small assemblies have 2 to 6.
MIN_SOURCE_BYTES = 2_000_000
MIN_ASSEMBLY_OCCURRENCES = 8
ASSEMBLY_OCCURRENCE = b"NEXT_ASSEMBLY_USAGE_OCCURRENCE"  # one per placed component, in AP203, AP214 and AP242
LARGEST_SHARE = 0.5
LARGEST_UNIT_CPUS = 2
# The workers' niceness, set by each worker first thing: their start-up overlaps the parent's STEP read, and on a tight
# CPU quota it slowed the read (brc20lr 1.73 → 2.05 s at 2 CPUs). 10, not 19: the parent still wins a shared CPU
# (CFS weight 1024 against 110), and the workers never starve behind other busy processes in the container.
WORKER_NICE = 10
# With no spare CPU (W equal to the CPUs it may use), the workers load the kernel on W - 1 CPUs, so they and the
# parent's read stay within a CPU quota (the kernel throttles a cgroup over its quota, the parent included).
PIN_START_UP = True


class PoolWorkerFailure(RuntimeError):
    """A pool worker stopped unexpectedly (it died, or it never finished starting). Never a ValueError: a supervisor
    retries it, where a refusal of the user's file is final."""

    def __init__(self, message="A conversion worker stopped unexpectedly"):
        super().__init__(message)


# -- sizing (Decision 2) ---------------------------------------------------------------------------------------------


def _read(path):
    try:
        return path.read_text(encoding="ascii", errors="replace").strip() or None
    except OSError:
        return None


def quota_cpus(root=None):
    """The cgroup's finite CPU quota in CPUs: v2 `cpu.max` (`<quota> <period>`, `max` for none), else the v1 CFS quota
    and period (-1 for none); None when there is none or it cannot be read."""
    base = CGROUP if root is None else Path(root)
    text = _read(base / "cpu.max")
    if text is None:
        for directory in ("cpu", "cpu,cpuacct"):
            quota, period = _read(base / directory / "cpu.cfs_quota_us"), _read(base / directory / "cpu.cfs_period_us")
            if quota is not None and period is not None:
                text = f"{quota} {period}"
                break
    parts = (text or "").split()
    if len(parts) != 2 or parts[0] == "max":
        return None
    try:
        quota, period = int(parts[0]), int(parts[1])
    except ValueError:
        return None
    return quota / period if quota > 0 and period > 0 else None


def affinity_cpus():
    """How many CPUs this process may run on; None where the platform cannot tell (macOS)."""
    try:
        return len(os.sched_getaffinity(0))
    except (AttributeError, OSError):
        return None


def pool_size(cpu_budget, *, quota=None, affinity=None):
    """W from the caller's budget (Decision 2): 0 (serial) when it is absent or below 2; otherwise the budget reduced to
    a finite quota (floored, at least 1) and to the affinity count, logged with all three when reduced, and 0 again when
    that leaves fewer than 2. Never os.cpu_count()."""
    if cpu_budget is None or int(cpu_budget) < 2:
        return 0
    budget = int(cpu_budget)
    workers = budget
    if quota is not None:
        workers = min(workers, max(1, int(quota)))
    if affinity is not None:
        workers = min(workers, affinity)
    if workers < budget:
        logger.warning("Unit pool reduced: cpu_budget=%d cgroup_cpu_quota=%s affinity_cpus=%s workers=%d", budget,
                       quota, affinity, workers)
    return workers if workers >= 2 else 0


# -- the worker side -------------------------------------------------------------------------------------------------

_barrier = None
_slots = None  # the pool's indexing counters (two integers per worker: parts done, weight done)
_slot = 0  # this worker's slot in them, taken once in _initialize


def _initialize(barrier, prepare=None, start=None, nice=WORKER_NICE, slots=None, counter=None):
    """Each worker, before any task: its slot of the indexing counters, taken once under the counter's lock; below
    the parent's CPU priority and, with `start`, on those CPUs while it loads the kernel and the converter (Linux),
    its whole CPU mask back afterwards, BRepMesh's own threads off (Decision 6)."""
    global _barrier, _slots, _slot
    _barrier = barrier
    if slots is not None:
        with counter.get_lock():
            _slot = counter.value
            counter.value += 1
        _slots = slots
    try:
        os.nice(nice)
    except OSError:
        pass
    mask = os.sched_getaffinity(0) if start and hasattr(os, "sched_setaffinity") else None
    if mask is not None:
        try:
            os.sched_setaffinity(0, start)
        except OSError:
            mask = None
    from . import definition_units, unit_record  # noqa: F401 - loads OCC and the converter now

    if mask is not None:
        try:
            os.sched_setaffinity(0, mask)
        except OSError:
            pass

    definition_units.MESH_IN_PARALLEL = False
    if prepare is not None:
        prepare()


def _warm_up():
    """Wait until all W workers have started, so each warm-up task lands on its own worker."""
    _barrier.wait(BARRIER_SECONDS)
    return os.getpid()


def _maybe_inject_test_fault():
    name = os.environ.get(TEST_SIGNAL, "").strip()
    signum = getattr(signal, name, None) if name else None
    if isinstance(signum, signal.Signals):
        os.kill(os.getpid(), signum)


def run_view_record(task):
    """A worker's view task: its seconds, the unit's view definition record and its view records, written by
    unit_record. A task marked `meshInParallel` (the largest unit, with a spare CPU) is meshed with BRepMesh's own
    threads on LARGEST_UNIT_CPUS CPUs: the worker's affinity is narrowed first (Linux), so the kernel's thread pool,
    created at its first parallel call, has that many threads, and restored after the unit. The pair starts at an
    offset from the worker's pid, so two builds on one host (two EC2 tasks, no cpuset) rarely mesh on the same two
    CPUs. The output does not depend on it (definition_units)."""
    from . import definition_units
    from .unit_record import write_unit

    _maybe_inject_test_fault()
    parallel = bool(task.get("meshInParallel"))
    mask = os.sched_getaffinity(0) if parallel and hasattr(os, "sched_setaffinity") else None
    if mask is not None:
        os.sched_setaffinity(0, largest_unit_cpus(mask, os.getpid()))
    definition_units.MESH_IN_PARALLEL = parallel
    started = time.perf_counter()
    try:
        definition, occurrences = definition_units.run_view_unit(task)
    finally:
        definition_units.MESH_IN_PARALLEL = False
        if mask is not None:
            os.sched_setaffinity(0, mask)
    return time.perf_counter() - started, write_unit(definition), [write_unit(record) for record in occurrences]


def _tick(weight, parts):
    """An index work item is finished: its parts, then its weight, added to this worker's own slot. No lock: no other
    process writes the slot, and the parent only reads it."""
    _slots[2 * _slot] += parts
    _slots[2 * _slot + 1] += weight


def run_index_record(task):
    """A worker's index task: its seconds, the unit's definition record and its occurrence records, written by
    unit_record. It never meshes. Each finished work item is added to the worker's slot of the indexing counters."""
    from . import definition_units
    from .unit_record import write_unit

    _maybe_inject_test_fault()
    started = time.perf_counter()
    definition, occurrences = definition_units.run_index_unit(task, tick=_tick if _slots is not None else None)
    return time.perf_counter() - started, write_unit(definition), [write_unit(record) for record in occurrences]


def largest_unit_cpus(mask, pid, count=LARGEST_UNIT_CPUS):
    """`count` consecutive CPUs of `mask` (sorted, wrapping), starting at `pid` modulo its size."""
    cpus = sorted(mask)
    return {cpus[(pid + offset) % len(cpus)] for offset in range(min(count, len(cpus)))}


# -- the parent side -------------------------------------------------------------------------------------------------


VIEW, INDEX = 0, 1  # the two task kinds, in the order their errors are raised within one unit


class UnitPool:
    """W started workers, warming up (start-up before the read, Decision 3). `run()` runs the units' tasks once;
    `close()` stops every worker and may be called any number of times. With `parallel_largest`, the largest unit is
    meshed with BRepMesh's own threads; with `start_cpus`, the workers load the kernel on that many CPUs (Linux).
    Every worker runs at WORKER_NICE. `work`, `index_work` and `prepare` are test hooks: the worker's function for a
    view task and for an index task, and an extra initializer step, all module-level."""

    def __init__(self, workers, *, parallel_largest=False, start_cpus=0, work=run_view_record,
                 index_work=run_index_record, prepare=None):
        self.workers = workers
        self.parallel_largest = parallel_largest
        self._work = work
        self._index_work = index_work
        self.total_parts = self.total_weight = 0
        self.order = []  # the unit indices in submission order, of each task kind
        self._closed = False
        context = multiprocessing.get_context("spawn")
        self._barrier = context.Barrier(workers)
        # The indexing counters (convert-cad-view-before-index design Decision 6): per worker, the parts and the
        # weight its index tasks have finished. Raw shared memory from the spawn context, inherited through initargs
        # beside the barrier; each worker takes the next slot from the counter, once.
        self._slots = context.RawArray("q", 2 * workers)
        self._slot_counter = context.Value("i", 0)
        before = set(multiprocessing.active_children())
        start = (largest_unit_cpus(os.sched_getaffinity(0), os.getpid(), start_cpus)
                 if start_cpus and hasattr(os, "sched_getaffinity") else None)
        saved = {name: os.environ.get(name) for name in BLAS_VARIABLES}
        os.environ.update({name: "1" for name in BLAS_VARIABLES})  # read by numpy in each worker (Decision 6)
        broken = False
        try:
            self._executor = ProcessPoolExecutor(max_workers=workers, mp_context=context, initializer=_initialize,
                                                 initargs=(self._barrier, prepare, start, WORKER_NICE, self._slots,
                                                           self._slot_counter))
            # A spawn executor starts a worker per submission while none is idle, so W submissions start W workers.
            self._warm = []
            for _ in range(workers):
                self._warm.append(self._executor.submit(_warm_up))
        except BrokenProcessPool:  # a worker died while the others were being started: submit() raises at once
            broken = True
        finally:
            for name, value in saved.items():
                if value is None:
                    os.environ.pop(name, None)
                else:
                    os.environ[name] = value
        self._processes = [process for process in multiprocessing.active_children() if process not in before]
        if broken or len(self._processes) < workers:
            self.close(kill=True)
            raise PoolWorkerFailure() if broken else PoolWorkerFailure(
                f"The unit pool started {len(self._processes)} of {workers} workers")

    def use_for(self, weights):
        """Whether the pool runs units of these weights: two or more (W is never more than the units; a pool of one is
        the serial flow), the largest holding at most LARGEST_SHARE of the weight. Otherwise the serial flow is faster:
        it meshes each unit with BRepMesh's own threads on every CPU (measured: the brc20lr model, one unit with 94%
        of the weight, took 6.6 s serially and 7.0-8.4 s in the pool)."""
        return len(weights) >= 2 and max(weights) <= LARGEST_SHARE * sum(weights)

    def counters(self):
        """(indexed parts, all parts, indexed weight, all weight): the sums of the workers' slots, which the index
        tasks add to at each finished work item, and the totals of the units given to `run()`."""
        slots = self._slots[:]
        return sum(slots[0::2]), self.total_parts, sum(slots[1::2]), self.total_weight

    def _check_started(self):
        """Every worker reached the barrier (it loaded the kernel), or the conversion fails as a worker failure."""
        done, pending = wait(self._warm, timeout=BARRIER_SECONDS + 5)
        if pending or any(future.exception() is not None for future in done):
            raise PoolWorkerFailure()

    def run(self, tasks, weights, parts, viewed=None, progressed=None, indexed=None):
        """Run every unit's view task and its index task in the pool: (view results, index results), each
        (definition records in unit order, occurrence records by part index, seconds per unit), read back by
        unit_record as the serial flow reads its own. `weights` and `parts` are each unit's weight and occurrence
        count. Every view task is submitted first, largest first, then every index task in the same order.
        On each wake of the wait loop (a completion, or WAIT_SECONDS at the latest), on the calling thread and with
        no kernel call, while no task has failed:
          - `viewed(view definitions, view records)` is called once, when the last view result is in;
          - `progressed(parts, weight)` is called with what the index tasks have finished so far (`counters()`);
          - `indexed()` is called once, when the last index result is in, whether or not a view task still runs.
        When tasks fail, the error of the lowest unit is raised, its view task's before its index task's, whatever
        the completion order (design Decision 12): a task above the lowest failure is cancelled when it has not
        started, and every other task is waited for, as before. A worker's death in either kind of task raises
        PoolWorkerFailure, whatever else failed."""
        from .unit_record import read_unit

        count = len(tasks)
        try:
            self._check_started()
            self.order = sorted(range(count), key=lambda number: (-weights[number], number))
            self.total_parts, self.total_weight = sum(parts), sum(weights)
            futures = {}
            for kind, work in ((VIEW, self._work), (INDEX, self._index_work)):
                for number in self.order:
                    task = tasks[number]
                    if kind == VIEW and self.parallel_largest and number == self.order[0]:
                        task = dict(task, meshInParallel=True)
                    futures[self._executor.submit(work, task)] = (number, kind)
            view_definitions, view_records, view_seconds = [None] * count, {}, [None] * count
            index_results, left = {}, {VIEW: count, INDEX: count}
            handed_over = finished = False
            errors, broken, pending = {}, False, set(futures)
            while pending:
                done, pending = wait(pending, timeout=WAIT_SECONDS, return_when=FIRST_COMPLETED)
                for future in done:
                    number, kind = futures.pop(future)
                    if future.cancelled():
                        continue
                    error = future.exception()
                    if isinstance(error, BrokenProcessPool):
                        broken = True
                    elif error is not None:
                        errors[(number, kind)] = error
                    elif kind == VIEW:
                        # A view result is read as it arrives and its bytes are dropped: the hand-over needs every
                        # view record, and the parent holds them until assembly (design Decision 11).
                        view_seconds[number], definition, occurrences = future.result()
                        view_definitions[number] = read_unit(definition)
                        for blob in occurrences:
                            record = read_unit(blob)
                            view_records[record["index"]] = record
                        left[VIEW] -= 1
                    else:
                        index_results[number] = future.result()  # kept as bytes until every task is in
                        left[INDEX] -= 1
                if broken:
                    break
                if errors:
                    lowest = min(errors)  # a task above it can no longer change what is raised: skip it if not started
                    for future in pending:
                        if futures[future] > lowest:
                            future.cancel()
                    continue
                if not handed_over and not left[VIEW]:
                    handed_over = True
                    if viewed is not None:
                        viewed(view_definitions, view_records)
                if not finished:
                    if progressed is not None:
                        done_parts, _, done_weight, _ = self.counters()
                        progressed(done_parts, done_weight)
                    if not left[INDEX]:
                        finished = True
                        if indexed is not None:
                            indexed()
            if broken:
                raise PoolWorkerFailure()
            if errors:
                raise errors[min(errors)]
        except BrokenProcessPool:  # raised by submit() itself when a worker died while tasks were being submitted
            self.close(kill=True)
            raise PoolWorkerFailure() from None
        except BaseException:
            self.close(kill=True)
            raise
        definitions, records, seconds = [], {}, []
        for number in range(count):
            unit_seconds, definition, occurrences = index_results.pop(number)
            definitions.append(read_unit(definition))
            for blob in occurrences:
                record = read_unit(blob)
                records[record["index"]] = record
            seconds.append(unit_seconds)
        return (view_definitions, view_records, view_seconds), (definitions, records, seconds)

    def close(self, kill=False):
        """Stop every worker and wait for them; no worker outlives it. A warming worker is released from the barrier;
        with `kill` (a failure, or a pool not used) every worker is killed first, so nothing waits for a worker still
        loading the kernel; without it the idle workers exit. Any worker still running after the executor's shutdown
        (a broken pool) is killed. Safe to call again."""
        if self._closed:
            return
        self._closed = True
        try:
            self._barrier.abort()
        except Exception:  # noqa: BLE001 - a broken barrier is already released
            pass
        processes = getattr(self, "_processes", ())
        if kill:
            for process in processes:
                if process.is_alive():
                    process.kill()
        for future in getattr(self, "_warm", ()):
            future.cancel()
        executor = getattr(self, "_executor", None)
        if executor is not None:
            executor.shutdown(wait=True, cancel_futures=True)
        for process in processes:
            if process.is_alive():
                process.kill()
            process.join(5)


def worth_a_pool(source):
    """Before the read, from the STEP file alone: at least MIN_SOURCE_BYTES and at least MIN_ASSEMBLY_OCCURRENCES
    assembly occurrences. False for anything that is not a readable file (the built-in demo)."""
    try:
        if os.path.getsize(source) < MIN_SOURCE_BYTES:
            return False
        with open(source, "rb") as handle:
            return handle.read().count(ASSEMBLY_OCCURRENCE) >= MIN_ASSEMBLY_OCCURRENCES
    except (OSError, TypeError, ValueError):
        return False


def start(cpu_budget, source=None):
    """Before the STEP read: a warming UnitPool, or None for a serial conversion: no budget or below 2, a quota or an
    affinity that leaves fewer than 2, a STEP `source` the pool would not pay for (`worth_a_pool`; None skips that
    check), or a daemonic process, which may not start children (logged, Decision 8). With a spare CPU, one worker
    fewer and the largest unit on two CPUs."""
    workers = pool_size(cpu_budget, quota=quota_cpus(), affinity=affinity_cpus())
    if workers < 2 or (source is not None and not worth_a_pool(source)):
        return None
    if multiprocessing.current_process().daemon:
        logger.warning('Unit pool off: reason="daemonic-parent" cpu_budget=%s', cpu_budget)
        return None
    if workers > LARGEST_UNIT_CPUS:
        return UnitPool(workers - 1, parallel_largest=True)
    return UnitPool(workers, start_cpus=workers - 1 if PIN_START_UP else 0)
