"""supervise-cad-build-process-tree: the definition pool (unit_pool.py; design Decisions 2-10, tasks 1.2-1.6, 2.3-2.5,
2.7). The pool's records equal the serial flow's whatever the completion order; sizing; start-up before the read;
worker settings; worker failures and the reported error; the daemonic fallback; the counters.
convert-cad-view-before-index (design Decisions 1, 6 and 12): two tasks per unit, every view task submitted before any
index task; the indexing counters in the workers' slots; `viewed`, `progressed` and `indexed` on the calling thread;
the lowest unit's error across both task kinds; a worker's death in either kind."""

import logging
import multiprocessing
import os
import signal
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from kyumi_cad_service import unit_pool
from kyumi_cad_service.unit_record import write_unit

FIXTURES = Path(__file__).with_name("fixtures")
BASIS = {"settings": {"linearDeflection": 0.05, "angularDeflection": 0.12}, "converterOutputVersion": "v",
         "kernelPackages": {"occt": "7.9.3"}, "kernelBuilds": {"occt": "b"}, "machine": "m"}


# -- worker functions (module level: the spawned workers import this module) -----------------------------------------


def delayed_unit(task):
    """The real view task, after `task["delay"]` seconds, so the completion order can be forced."""
    time.sleep(task["delay"])
    return unit_pool.run_view_record(task)


def worker_settings(task):
    """What a worker sees: its BLAS variables, BRepMesh's threads switch, whether the kernel was loaded before it."""
    import sys

    from kyumi_cad_service import definition_units

    seen = {"blas": {name: os.environ.get(name) for name in unit_pool.BLAS_VARIABLES},
            "meshInParallel": definition_units.MESH_IN_PARALLEL, "kernelLoaded": "OCC.Core.BRepMesh" in sys.modules,
            "pid": os.getpid(), "nice": os.getpriority(os.PRIO_PROCESS, 0),
            "affinity": sorted(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else None}
    return 0.0, write_unit({"kind": "definition", "seen": seen}), [write_unit({"kind": "occurrence", "index": task["n"]})]


def _scripted(task, script, kind):
    started = time.monotonic()  # one clock for every process of this machine
    time.sleep(script.get("delay", 0))
    if script.get("then") == "raise":
        raise ValueError(f"unit {task['n']} refused" + (" while indexing" if kind == "index" else ""))
    if script.get("then") == "die":
        os.kill(os.getpid(), signal.SIGKILL)
    definition = {"kind": "definition", "n": task["n"], "task": kind, "started": started, "pid": os.getpid(),
                  "slot": unit_pool._slot}
    return 0.0, write_unit(definition), [write_unit({"kind": "occurrence", "index": task["n"]})]


def scripted(task):
    """A fake view task: sleeps `delay`, then `then`: `ok`, `raise` (a ValueError naming the unit) or `die` (SIGKILL)."""
    return _scripted(task, task, "view")


def scripted_index(task):
    """A fake index task, scripted by `task["index"]` as `scripted` is by the task; before it answers it adds the
    task's `weight` and `parts` to its worker's slot, as an index task adds its finished work items."""
    script = task.get("index", {})
    if script.get("then") is None:
        unit_pool._tick(task.get("weight", 0), task.get("parts", 0))
    return _scripted(task, script, "index")


def flag_probe(task):
    """The real run_view_record around a stand-in view unit that reports BRepMesh's threads switch and the CPU count."""
    from kyumi_cad_service import definition_units

    def stand_in(received):
        affinity = len(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else None
        return ({"kind": "definition", "n": received["n"], "meshInParallel": definition_units.MESH_IN_PARALLEL,
                 "affinity": affinity}, [{"kind": "occurrence", "index": received["n"]}])

    original, definition_units.run_view_unit = definition_units.run_view_unit, stand_in
    try:
        return unit_pool.run_view_record(task)
    finally:
        definition_units.run_view_unit = original


def cannot_start():
    raise RuntimeError("this worker cannot start")


def _bundle_digests(out):
    """Every bundle member's sha256 and the deviation sidecar's, after a conversion into `out`."""
    import hashlib

    bundle = next((Path(out) / "bundles").iterdir())
    members = {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in sorted(bundle.iterdir())}
    members["deviation.json"] = hashlib.sha256((Path(out) / "deviation.json").read_bytes()).hexdigest()
    return members


def _convert(source, out, budget):
    from kyumi_cad_service.convert import convert

    Path(out).mkdir(parents=True)
    convert(str(source), Path(out) / "display.bin", deviation_path=str(Path(out) / "deviation.json"), cpu_budget=budget)
    return _bundle_digests(out)


def _daemonic_convert(source, out, queue):
    """In a daemonic process: convert() with a budget of 4 and the pool allowed everywhere; its output and its log."""
    records = []
    handler = logging.Handler()
    handler.emit = lambda record: records.append(record.getMessage())
    logging.getLogger("kyumi_cad_service.unit_pool").addHandler(handler)
    unit_pool.MIN_SOURCE_BYTES, unit_pool.MIN_ASSEMBLY_OCCURRENCES, unit_pool.LARGEST_SHARE = 0, 0, 1.0
    with mock.patch.object(unit_pool, "affinity_cpus", lambda: 8), mock.patch.object(unit_pool, "quota_cpus",
                                                                                       lambda: None):
        queue.put((_convert(source, out, 4), records))


def _daemonic_start(queue):
    """In a daemonic process: what start() answers and what it logs."""
    records = []
    handler = logging.Handler()
    handler.emit = lambda record: records.append(record.getMessage())
    logging.getLogger("kyumi_cad_service.unit_pool").addHandler(handler)
    with mock.patch.object(unit_pool, "affinity_cpus", lambda: 8), mock.patch.object(unit_pool, "quota_cpus",
                                                                                       lambda: None):
        queue.put((unit_pool.start(4) is None, records, len(multiprocessing.active_children())))


# -- helpers ----------------------------------------------------------------------------------------------------------


def prepared(step, work):
    """convert()'s prepare for `step`: every occurrence's BREP written, the units, their tasks, weights and part counts."""
    from OCC.Core.BRepTools import breptools

    from kyumi_cad_service import convert as converter
    from kyumi_cad_service.basis import ANGULAR_DEFLECTION
    from kyumi_cad_service.xcaf_import import read_step

    _shape, groups, _tree, _units, _author = read_step(str(step))
    paths, sizes = [], []
    for index, group in enumerate(groups):
        path = Path(work) / f"part-{index + 1}.brep"
        breptools.Write(group["shape"], str(path))
        paths.append(path)
        sizes.append(path.stat().st_size)
    units = converter.definition_units(groups)
    tasks = [{"paths": [[index, str(paths[index])] for index in unit], "sizes": [sizes[index] for index in unit],
              "linear": 0.05, "angular": ANGULAR_DEFLECTION, "basis": BASIS} for unit in units]
    weights = [3 * sizes[unit[0]] + sum(sizes[index] for index in unit[1:]) for unit in units]
    return tasks, weights, [len(unit) for unit in units]


def serial_bytes(tasks):
    """The serial flow's records as bytes, of the view pass and of the index pass: each every definition record, then
    every occurrence record by part index."""
    from kyumi_cad_service.definition_units import run_index_unit, run_view_unit

    found = []
    for run_unit in (run_view_unit, run_index_unit):
        definitions, records = [], {}
        for task in tasks:
            definition, occurrences = run_unit(task)
            definitions.append(write_unit(definition))
            for record in occurrences:
                records[record["index"]] = write_unit(record)
        found.append((definitions, records))
    return found


def pool_bytes(results):
    """What UnitPool.run returned, as serial_bytes() gives the serial flow's."""
    return [([write_unit(item) for item in definitions], {index: write_unit(record) for index, record in records.items()})
            for definitions, records, _seconds in results]


def assemblies(directory):
    """Three small multi-unit models: interleaved (bar, box, bar), a repeat assembly (three bars and a part), the
    mirror pair (two definitions)."""
    from kyumi_cad_service.tests.test_definition_units import write_interleaved_assembly
    from kyumi_cad_service.tests.test_display_format import write_repeat_assembly

    return [write_interleaved_assembly(Path(directory) / "interleaved.step"),
            write_repeat_assembly(Path(directory) / "repeat.step"), FIXTURES / "mirror-pair.step"]


def alive(pool):
    return [process.pid for process in pool._processes if process.is_alive()]


class SizingTest(unittest.TestCase):
    """1.2: serial below 2; otherwise the budget reduced to a finite cgroup v2 or v1 quota and the affinity count,
    logged when reduced; never os.cpu_count()."""

    def step(self, size, occurrences):
        """A stand-in STEP file of `size` bytes holding `occurrences` assembly occurrences."""
        path = Path(tempfile.mkdtemp()) / "source.step"
        body = b"#1=NEXT_ASSEMBLY_USAGE_OCCURRENCE('1','','',#2,#3,$);\n" * occurrences
        path.write_bytes(body + b" " * max(0, size - len(body)))
        return path

    def test_only_a_large_enough_assembly_is_worth_a_pool(self):
        """Deviation 14's pre-gate: at least MIN_SOURCE_BYTES and MIN_ASSEMBLY_OCCURRENCES assembly occurrences."""
        least, count = unit_pool.MIN_SOURCE_BYTES, unit_pool.MIN_ASSEMBLY_OCCURRENCES
        self.assertTrue(unit_pool.worth_a_pool(self.step(least, count)))
        self.assertFalse(unit_pool.worth_a_pool(self.step(least, count - 1)))  # a single part, or few components
        self.assertFalse(unit_pool.worth_a_pool(self.step(least - 1, 500)))  # a small file
        self.assertFalse(unit_pool.worth_a_pool("demo"))
        self.assertFalse(unit_pool.worth_a_pool("/no/such/file.step"))
        before = len(multiprocessing.active_children())
        with mock.patch.object(unit_pool, "affinity_cpus", lambda: 8), mock.patch.object(unit_pool, "quota_cpus",
                                                                                           lambda: None):
            self.assertIsNone(unit_pool.start(4, self.step(least, count - 1)))
        self.assertEqual(len(multiprocessing.active_children()), before)

    def cgroup(self, cpu_max=None, v1=None):
        root = Path(tempfile.mkdtemp())
        if cpu_max is not None:
            (root / "cpu.max").write_text(cpu_max + "\n")
        if v1 is not None:
            (root / "cpu").mkdir()
            (root / "cpu" / "cpu.cfs_quota_us").write_text(f"{v1[0]}\n")
            (root / "cpu" / "cpu.cfs_period_us").write_text(f"{v1[1]}\n")
        return root

    def test_quotas_read_from_cgroup_v2_and_v1(self):
        self.assertIsNone(unit_pool.quota_cpus(self.cgroup("max 100000")))
        self.assertEqual(unit_pool.quota_cpus(self.cgroup("200000 100000")), 2.0)
        self.assertIsNone(unit_pool.quota_cpus(self.cgroup(v1=(-1, 100000))))
        self.assertEqual(unit_pool.quota_cpus(self.cgroup(v1=(400000, 100000))), 4.0)
        self.assertIsNone(unit_pool.quota_cpus(self.cgroup()))

    def test_pool_sizes(self):
        with mock.patch("os.cpu_count", side_effect=AssertionError("never os.cpu_count()")):
            self.assertEqual(unit_pool.pool_size(None), 0)
            self.assertEqual(unit_pool.pool_size(1, quota=None, affinity=8), 0)
            self.assertEqual(unit_pool.pool_size(4, quota=None, affinity=8), 4)  # a host reporting 8 CPUs
            self.assertEqual(unit_pool.pool_size(4, quota=None, affinity=None), 4)  # macOS: no affinity
            with self.assertLogs("kyumi_cad_service.unit_pool", "WARNING") as logs:
                self.assertEqual(unit_pool.pool_size(4, quota=2.0, affinity=8), 2)
            self.assertIn("cpu_budget=4 cgroup_cpu_quota=2.0 affinity_cpus=8 workers=2", logs.output[0])
            with self.assertLogs("kyumi_cad_service.unit_pool", "WARNING"):
                self.assertEqual(unit_pool.pool_size(4, quota=None, affinity=3), 3)
            with self.assertLogs("kyumi_cad_service.unit_pool", "WARNING"):
                self.assertEqual(unit_pool.pool_size(4, quota=1.5, affinity=8), 0)  # floored to 1: serial

    def test_no_budget_or_a_budget_of_1_starts_no_worker(self):
        before = len(multiprocessing.active_children())
        self.assertIsNone(unit_pool.start(None))
        self.assertIsNone(unit_pool.start(1))
        self.assertEqual(len(multiprocessing.active_children()), before)

    def test_the_pool_runs_two_or_more_units_without_a_dominant_one(self):
        pool = unit_pool.UnitPool.__new__(unit_pool.UnitPool)
        self.assertFalse(pool.use_for([5]))  # one unit: the serial flow, with BRepMesh's own threads
        self.assertTrue(pool.use_for([1, 1]))
        self.assertTrue(pool.use_for([50, 30, 20]))  # exactly half
        self.assertFalse(pool.use_for([51, 30, 19]))
        self.assertFalse(pool.use_for([94, 3, 3]))  # the brc20lr shape: one unit with 94% of the weight

    def test_a_small_source_starts_no_worker(self):
        before = len(multiprocessing.active_children())
        with mock.patch.object(unit_pool, "affinity_cpus", lambda: 8), mock.patch.object(unit_pool, "quota_cpus",
                                                                                           lambda: None):
            self.assertIsNone(unit_pool.start(4, self.step(unit_pool.MIN_SOURCE_BYTES - 1, 50)))
        self.assertEqual(len(multiprocessing.active_children()), before)

    def test_a_spare_cpu_gives_one_worker_fewer_and_the_largest_unit_two_cpus(self):
        with mock.patch.object(unit_pool, "affinity_cpus", lambda: 8), mock.patch.object(unit_pool, "quota_cpus",
                                                                                           lambda: None):
            for budget, workers, parallel in ((2, 2, False), (3, 2, True), (4, 3, True)):
                pool = unit_pool.start(budget)
                try:
                    self.assertEqual((pool.workers, pool.parallel_largest, len(pool._processes)),
                                     (workers, parallel, workers))
                finally:
                    pool.close(kill=True)


class PoolRecordsTest(unittest.TestCase):
    """1.3, 1.4, 2.7: the pool's records equal the serial flow's, byte for byte, in any completion order; units are
    submitted largest first, ties by unit index; the counters end at every part and the whole weight.
    convert-cad-view-before-index 3.2: both task kinds' records; every view task before any index task; `viewed` once."""

    def test_records_of_both_kinds_equal_the_serial_flows_for_2_3_and_4_workers(self):
        with tempfile.TemporaryDirectory() as directory:
            for step in assemblies(directory):
                work = Path(directory) / step.stem
                work.mkdir()
                tasks, weights, parts = prepared(step, work)
                expected = serial_bytes(tasks)
                for workers, parallel_largest in ((2, False), (3, True), (4, False)):
                    pool = unit_pool.UnitPool(workers, parallel_largest=parallel_largest)
                    handed, sums, finished = [], [], []
                    try:
                        results = pool.run(tasks, weights, parts,
                                           viewed=lambda definitions, records: handed.append((list(definitions),
                                                                                              dict(records))),
                                           progressed=lambda *done: sums.append(done),
                                           indexed=lambda: finished.append(pool.counters()))
                    finally:
                        pool.close()
                    self.assertEqual(pool_bytes(results), expected, (step.name, workers))
                    (_, view_records, view_seconds), (_, records, seconds) = results
                    self.assertEqual((sorted(view_records), sorted(records)), (sorted(expected[1][1]),) * 2)
                    self.assertEqual((len(view_seconds), len(seconds)), (len(tasks),) * 2)
                    self.assertEqual(pool.order, sorted(range(len(tasks)), key=lambda n: (-weights[n], n)))
                    # The counters are the workers' slots: every part and the whole weight once the index tasks end.
                    totals = (sum(parts), sum(parts), sum(weights), sum(weights))
                    self.assertEqual(pool.counters(), totals)
                    self.assertEqual(finished, [totals])  # `indexed` ran once, when every index item was in
                    self.assertTrue(all(0 <= done <= sum(parts) and 0 <= weight <= sum(weights) for done, weight in sums))
                    self.assertTrue(all(a[0] <= b[0] and a[1] <= b[1] for a, b in zip(sums, sums[1:])))  # never back
                    # `viewed` ran once, with every view record in.
                    self.assertEqual(len(handed), 1)
                    self.assertEqual(pool_bytes([(*handed[0], None)]), expected[:1])
                    self.assertEqual(alive(pool), [])

    def test_small_units_completing_last_change_nothing(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory) / "work"
            work.mkdir()
            tasks, weights, parts = prepared(assemblies(directory)[0], work)
            expected = serial_bytes(tasks)
            ranks = sorted(range(len(tasks)), key=lambda n: (-weights[n], n))
            # The largest unit is submitted first and finishes first; each smaller one waits longer.
            delayed = [dict(task, delay=0.6 * ranks.index(number)) for number, task in enumerate(tasks)]
            pool = unit_pool.UnitPool(2, work=delayed_unit)
            try:
                results = pool.run(delayed, weights, parts)
            finally:
                pool.close()
            self.assertEqual(pool_bytes(results), expected)

    def test_ties_are_submitted_in_unit_index_order(self):
        weights, parts = [5, 9, 5, 9, 1], [1, 2, 1, 1, 3]
        tasks = [{"n": n, "weight": weights[n], "parts": parts[n]} for n in range(5)]
        pool = unit_pool.UnitPool(2, work=scripted, index_work=scripted_index)
        submitted, submit = [], pool._executor.submit

        def recording(work, task):
            submitted.append((work.__name__, task["n"]))
            return submit(work, task)

        pool._executor.submit = recording
        try:
            (definitions, records, _), (index_definitions, index_records, _) = pool.run(tasks, weights, parts)
        finally:
            pool.close()
        self.assertEqual(pool.order, [1, 3, 0, 2, 4])
        # Every view task, largest first, then every index task in the same order.
        self.assertEqual(submitted, [("scripted", n) for n in pool.order] + [("scripted_index", n) for n in pool.order])
        self.assertEqual([item["n"] for item in definitions], [0, 1, 2, 3, 4])  # read back in unit order
        self.assertEqual([(item["n"], item["task"]) for item in index_definitions], [(n, "index") for n in range(5)])
        self.assertEqual((sorted(records), list(index_records)), ([0, 1, 2, 3, 4],) * 2)
        self.assertEqual(pool.counters(), (8, 8, 29, 29))

    def test_no_index_task_starts_before_every_view_task_has_started(self):
        for workers in (2, 3):
            count = 2 * workers  # two rounds of view tasks, so no index task can tie with the last view task
            tasks = [{"n": n, "delay": 0.3} for n in range(count)]
            pool = unit_pool.UnitPool(workers, work=scripted, index_work=scripted_index)
            try:
                (views, _, _), (indexes, _, _) = pool.run(tasks, list(range(count, 0, -1)), [1] * count)
            finally:
                pool.close()
            self.assertEqual({item["task"] for item in views}, {"view"})
            last_view = max(item["started"] for item in views)
            first_index = min(item["started"] for item in indexes)
            # An index task that started while a view task still waited would be 0.3 s ahead of that view task. The
            # 0.05 s only allows for two workers taking the last view task and the first index task at one moment.
            self.assertGreater(first_index, last_view - 0.05, workers)
            # The index tasks took the workers the view tasks left: they started once the first views were in.
            self.assertGreaterEqual(first_index - min(item["started"] for item in views), 0.3, workers)

    def test_each_worker_takes_its_own_slot_of_the_counters(self):
        pool = unit_pool.UnitPool(3, work=scripted, index_work=scripted_index)
        tasks = [{"n": n, "delay": 0.2, "weight": 10, "parts": 1} for n in range(6)]
        try:
            (views, _, _), (indexes, _, _) = pool.run(tasks, [10] * 6, [1] * 6)
            slots = pool._slots[:]
        finally:
            pool.close()
        slot_of = {}
        for item in views + indexes:
            slot_of.setdefault(item["pid"], set()).add(item["slot"])
        self.assertEqual(len(slot_of), 3)  # every worker ran a task
        self.assertTrue(all(len(taken) == 1 for taken in slot_of.values()))  # one slot per worker, taken once
        self.assertEqual(sorted(slot for taken in slot_of.values() for slot in taken), [0, 1, 2])  # three distinct slots
        self.assertEqual(len(slots), 6)
        self.assertEqual((sum(slots[0::2]), sum(slots[1::2])), (6, 60))
        self.assertEqual(pool.counters(), (6, 6, 60, 60))

    def test_the_hooks_run_on_the_calling_thread(self):
        import threading

        threads = []
        tasks = [{"n": n, "delay": 0.2, "weight": 1, "parts": 1} for n in range(4)]
        pool = unit_pool.UnitPool(2, work=scripted, index_work=scripted_index)
        try:
            pool.run(tasks, [1] * 4, [1] * 4, viewed=lambda *args: threads.append(("viewed", threading.get_ident())),
                     progressed=lambda *args: threads.append(("progressed", threading.get_ident())),
                     indexed=lambda: threads.append(("indexed", threading.get_ident())))
        finally:
            pool.close()
        self.assertEqual({thread for _, thread in threads}, {threading.get_ident()})
        names = [name for name, _ in threads]
        self.assertEqual((names.count("viewed"), names.count("indexed")), (1, 1))
        self.assertIn("progressed", names)
        self.assertNotIn("progressed", names[names.index("indexed"):])  # nothing is reported after the last item


class StartTest(unittest.TestCase):
    """1.5, 1.6: W workers exist as soon as the pool is started (before the read), each loaded the kernel before any
    unit, meshes without BRepMesh's threads and has the BLAS variables at 1; the parent's environment is unchanged;
    a worker that cannot start is a worker failure."""

    def test_workers_exist_at_once_and_are_set_up_before_any_unit(self):
        before = dict(os.environ)
        pool = unit_pool.UnitPool(3, work=worker_settings, index_work=worker_settings)
        try:
            self.assertEqual(len(pool._processes), 3)
            self.assertEqual(len(alive(pool)), 3)
            self.assertEqual(dict(os.environ), before)
            (definitions, _, _), (index_definitions, _, _) = pool.run([{"n": n} for n in range(6)], [1] * 6, [1] * 6)
        finally:
            pool.close()
        seen = [item["seen"] for item in definitions + index_definitions]  # tasks of both kinds
        self.assertTrue(all(item["blas"] == {name: "1" for name in unit_pool.BLAS_VARIABLES} for item in seen))
        self.assertTrue(all(item["meshInParallel"] is False and item["kernelLoaded"] for item in seen))
        # Below the parent's priority, set by the parent right after the spawn (round-2 delta).
        self.assertTrue(all(item["nice"] == unit_pool.WORKER_NICE for item in seen), seen)
        self.assertTrue({item["pid"] for item in seen} <= {process.pid for process in pool._processes})
        self.assertEqual(alive(pool), [])

    def test_only_the_largest_unit_meshes_in_parallel_on_two_cpus(self):
        received = []
        pool = unit_pool.UnitPool(2, parallel_largest=True, work=flag_probe, index_work=scripted_index)
        submit = pool._executor.submit
        pool._executor.submit = lambda work, task: received.append((work.__name__, task)) or submit(work, task)
        try:
            (definitions, _, _), _ = pool.run([{"n": n} for n in range(4)], [1, 7, 7, 2], [1] * 4)
        finally:
            pool.close()
        self.assertEqual([item["meshInParallel"] for item in definitions], [False, True, False, False])
        # Only the largest unit's view task is marked: an index task never meshes.
        self.assertEqual([(name, task["n"]) for name, task in received if task.get("meshInParallel")], [("flag_probe", 1)])
        if hasattr(os, "sched_getaffinity"):
            self.assertEqual(definitions[1]["affinity"], unit_pool.LARGEST_UNIT_CPUS)

    def test_the_largest_units_cpu_pair_starts_at_the_pid_offset_and_wraps(self):
        self.assertEqual(unit_pool.largest_unit_cpus({0, 1, 2, 3}, 8), {0, 1})
        self.assertEqual(unit_pool.largest_unit_cpus({0, 1, 2, 3}, 9), {1, 2})
        self.assertEqual(unit_pool.largest_unit_cpus({0, 1, 2, 3, 4, 5, 6, 7}, 7), {7, 0})
        self.assertEqual(unit_pool.largest_unit_cpus({4, 6, 9}, 5), {9, 4})
        self.assertEqual(unit_pool.largest_unit_cpus({3}, 5), {3})

    @unittest.skipUnless(hasattr(os, "sched_setaffinity"), "CPU affinity is Linux's")
    def test_the_largest_unit_narrows_the_mask_for_its_unit_only(self):
        """In process: during the unit the mask is the pid's pair; afterwards the worker has its whole mask back."""
        from kyumi_cad_service import definition_units

        whole = os.sched_getaffinity(0)
        if len(whole) < 3:
            self.skipTest("needs three CPUs")
        seen = {}

        def stand_in(task):
            seen["mask"], seen["parallel"] = os.sched_getaffinity(0), definition_units.MESH_IN_PARALLEL
            return {"kind": "definition"}, [{"kind": "occurrence", "index": 0}]

        with mock.patch.object(definition_units, "run_view_unit", stand_in):
            unit_pool.run_view_record({"meshInParallel": True})
        self.assertEqual(seen, {"mask": unit_pool.largest_unit_cpus(whole, os.getpid()), "parallel": True})
        self.assertEqual(os.sched_getaffinity(0), whole)
        self.assertFalse(definition_units.MESH_IN_PARALLEL)

    @unittest.skipUnless(hasattr(os, "sched_setaffinity"), "CPU affinity is Linux's")
    def test_workers_started_on_fewer_cpus_get_their_whole_mask_back_for_units(self):
        """With no spare CPU the workers load the kernel on W - 1 CPUs; by their first unit the mask is whole again."""
        whole = sorted(os.sched_getaffinity(0))
        pool = unit_pool.UnitPool(2, start_cpus=1, work=worker_settings, index_work=worker_settings)
        try:
            (definitions, _, _), (index_definitions, _, _) = pool.run([{"n": n} for n in range(4)], [1] * 4, [1] * 4)
        finally:
            pool.close(kill=True)
        self.assertTrue(all(item["seen"]["affinity"] == whole for item in definitions + index_definitions))

    def test_with_no_spare_cpu_the_workers_start_on_one_cpu_fewer(self):
        with mock.patch.object(unit_pool, "affinity_cpus", lambda: 8), mock.patch.object(unit_pool, "quota_cpus",
                                                                                           lambda: None), \
                mock.patch.object(unit_pool, "UnitPool") as pool:
            unit_pool.start(2)
            unit_pool.start(4)
        self.assertEqual(pool.call_args_list, [mock.call(2, start_cpus=1), mock.call(3, parallel_largest=True)])

    def test_the_warm_up_lands_one_task_on_each_worker(self):
        pool = unit_pool.UnitPool(3, work=scripted)
        try:
            pool._check_started()
            self.assertEqual(sorted(future.result() for future in pool._warm),
                             sorted(process.pid for process in pool._processes))
        finally:
            pool.close()

    def test_a_worker_that_cannot_start_is_a_worker_failure(self):
        """Whether the failed start is seen while the workers are being started or at the run, it is a worker
        failure and no worker is left."""
        before = len(multiprocessing.active_children())
        with self.assertRaises(unit_pool.PoolWorkerFailure) as raised:
            pool = unit_pool.UnitPool(2, work=scripted, prepare=cannot_start)
            pool.run([{"n": 0}, {"n": 1}], [1, 1], [1, 1])
        self.assertNotIsInstance(raised.exception, ValueError)
        self.assertEqual(len(multiprocessing.active_children()), before)

    def test_a_pool_that_breaks_while_units_are_submitted_is_a_worker_failure(self):
        """submit() itself raises BrokenProcessPool once a worker has died: still PoolWorkerFailure, nothing left."""
        from concurrent.futures.process import BrokenProcessPool

        pool = unit_pool.UnitPool(2, work=scripted)
        submit, calls = pool._executor.submit, []

        def breaking(*args, **kwargs):
            calls.append(1)
            if len(calls) > 1:
                raise BrokenProcessPool("A child process terminated abruptly")
            return submit(*args, **kwargs)

        pool._executor.submit = breaking
        with self.assertRaises(unit_pool.PoolWorkerFailure):
            pool.run([{"n": n} for n in range(4)], [1] * 4, [1] * 4)
        self.assertEqual(alive(pool), [])

    def test_a_pool_that_breaks_while_workers_are_started_is_a_worker_failure(self):
        from concurrent.futures.process import BrokenProcessPool

        class Breaking(unit_pool.ProcessPoolExecutor):
            def submit(self, *args, **kwargs):
                if getattr(self, "_submitted", 0):
                    raise BrokenProcessPool("A child process terminated abruptly")
                self._submitted = 1
                return super().submit(*args, **kwargs)

        before = len(multiprocessing.active_children())
        with mock.patch.object(unit_pool, "ProcessPoolExecutor", Breaking):
            with self.assertRaises(unit_pool.PoolWorkerFailure):
                unit_pool.UnitPool(2, work=scripted)
        self.assertEqual(len(multiprocessing.active_children()), before)

    def test_closing_a_pool_still_starting_kills_it_at_once(self):
        pool = unit_pool.UnitPool(2, work=scripted)
        started = time.monotonic()
        pool.close(kill=True)
        pool.close()  # again: nothing to do
        self.assertLess(time.monotonic() - started, 5)
        self.assertEqual(alive(pool), [])


class FailureTest(unittest.TestCase):
    """2.4, 2.5: a dead worker fails the conversion with PoolWorkerFailure (a RuntimeError, never a ValueError) and
    leaves no worker; of several unit errors the lowest unit index's is raised whatever the completion order; a dead
    worker outranks them. convert-cad-view-before-index 3.2 (design Decision 12): the same across both task kinds, a
    unit's view task before its index task."""

    def pool(self, workers=2):
        return unit_pool.UnitPool(workers, work=scripted, index_work=scripted_index)

    def test_a_killed_worker_is_a_worker_failure_and_no_worker_survives(self):
        pool = self.pool()
        tasks = [{"n": 0, "delay": 2}, {"n": 1, "then": "die", "delay": 0.2}, {"n": 2}, {"n": 3}]
        with self.assertRaises(unit_pool.PoolWorkerFailure) as raised:
            pool.run(tasks, [4, 3, 2, 1], [1] * 4)
        self.assertIsInstance(raised.exception, RuntimeError)
        self.assertNotIsInstance(raised.exception, ValueError)
        self.assertEqual(str(raised.exception), "A conversion worker stopped unexpectedly")
        self.assertEqual(alive(pool), [])

    def test_a_worker_killed_in_an_index_task_is_a_worker_failure_also_after_the_view_was_handed_over(self):
        pool, handed = self.pool(), []
        tasks = [{"n": 0}, {"n": 1, "index": {"then": "die", "delay": 0.3}}, {"n": 2}, {"n": 3}]
        with self.assertRaises(unit_pool.PoolWorkerFailure) as raised:
            pool.run(tasks, [4, 3, 2, 1], [1] * 4, viewed=lambda *results: handed.append(results))
        self.assertNotIsInstance(raised.exception, ValueError)
        self.assertEqual(len(handed), 1)  # every view task was in before the worker died while indexing
        self.assertEqual(alive(pool), [])

    def test_the_test_signal_kills_a_worker_before_its_task_of_either_kind(self):
        with mock.patch.dict(os.environ, {unit_pool.TEST_SIGNAL: "SIGSEGV"}):
            pool = unit_pool.UnitPool(2)
        with self.assertRaises(unit_pool.PoolWorkerFailure):
            pool.run([{"paths": []}, {"paths": []}], [1, 1], [1, 1])
        self.assertEqual(alive(pool), [])
        # The view tasks are stand-ins that survive: the real index task reads the signal before its work.
        with mock.patch.dict(os.environ, {unit_pool.TEST_SIGNAL: "SIGSEGV"}):
            pool = unit_pool.UnitPool(2, work=scripted)
        handed = []
        with self.assertRaises(unit_pool.PoolWorkerFailure):
            pool.run([{"n": 0, "paths": []}, {"n": 1, "paths": []}], [1, 1], [1, 1],
                     viewed=lambda *results: handed.append(results))
        self.assertEqual(alive(pool), [])

    def test_two_errors_in_reverse_order_raise_the_lower_units(self):
        pool = self.pool()
        tasks = [{"n": 0}, {"n": 1, "then": "raise", "delay": 1.0}, {"n": 2}, {"n": 3, "then": "raise"}, {"n": 4}]
        with self.assertRaises(ValueError) as raised:
            pool.run(tasks, [5, 4, 3, 2, 1], [1] * 5)
        self.assertEqual(str(raised.exception), "unit 1 refused")
        self.assertEqual(alive(pool), [])

    def test_of_two_units_that_fail_in_different_kinds_the_lower_ones_error_is_raised(self):
        # Unit 3's view task fails first in time; unit 1's index task fails later: the lower unit's error is raised.
        pool, handed = self.pool(), []
        tasks = [{"n": 0}, {"n": 1, "index": {"then": "raise", "delay": 0.5}}, {"n": 2}, {"n": 3, "then": "raise"},
                 {"n": 4}]
        with self.assertRaises(ValueError) as raised:
            pool.run(tasks, [5, 4, 3, 2, 1], [1] * 5, viewed=lambda *results: handed.append(results))
        self.assertEqual(str(raised.exception), "unit 1 refused while indexing")
        self.assertEqual(handed, [])  # a view task failed: nothing is handed over
        self.assertEqual(alive(pool), [])
        # The other way round: unit 3's index task fails first in time, unit 1's view task later.
        pool = self.pool()
        tasks = [{"n": 0}, {"n": 1, "then": "raise", "delay": 1.0}, {"n": 2}, {"n": 3, "index": {"then": "raise"}},
                 {"n": 4}]
        with self.assertRaises(ValueError) as raised:
            pool.run(tasks, [1, 2, 3, 5, 4], [1] * 5)
        self.assertEqual(str(raised.exception), "unit 1 refused")
        self.assertEqual(alive(pool), [])

    def test_within_one_unit_the_view_tasks_error_comes_first(self):
        pool = self.pool()
        tasks = [{"n": 0}, {"n": 1, "then": "raise", "delay": 0.8, "index": {"then": "raise"}}, {"n": 2}]
        with self.assertRaises(ValueError) as raised:
            pool.run(tasks, [3, 2, 1], [1] * 3)
        self.assertEqual(str(raised.exception), "unit 1 refused")
        self.assertEqual(alive(pool), [])

    def test_an_error_and_a_dead_worker_is_a_worker_failure(self):
        pool = self.pool()
        tasks = [{"n": 0, "then": "raise"}, {"n": 1, "then": "die", "delay": 0.5}, {"n": 2, "delay": 1.0}]
        with self.assertRaises(unit_pool.PoolWorkerFailure):
            pool.run(tasks, [3, 2, 1], [1] * 3)
        self.assertEqual(alive(pool), [])


class DaemonicParentTest(unittest.TestCase):
    """2.3 (the pool half): in a daemonic process start() answers None, so the conversion is serial, and logs why."""

    def test_a_daemonic_parent_does_not_pool(self):
        context = multiprocessing.get_context("spawn")
        queue = context.Queue()
        process = context.Process(target=_daemonic_start, args=(queue,), daemon=True)
        process.start()
        serial, records, children = queue.get(timeout=60)
        process.join(30)
        self.assertTrue(serial)
        self.assertEqual(children, 0)
        self.assertTrue(any('reason="daemonic-parent" cpu_budget=4' in record for record in records), records)


class ConvertTest(unittest.TestCase):
    """1.2, 2.3 through convert(): no budget, a budget of 1 and a pooled budget give the same bundle and deviation
    sidecar; a budget of 1 starts no worker; a daemonic parent converts serially with the same output and says why."""

    def test_budgets_give_the_same_bundle_and_sidecar_and_1_starts_no_worker(self):
        with tempfile.TemporaryDirectory() as directory:
            source = assemblies(directory)[0]
            serial = _convert(source, Path(directory) / "none", None)
            before = len(multiprocessing.active_children())
            with mock.patch.object(unit_pool, "UnitPool", side_effect=AssertionError("no pool for a budget of 1")):
                self.assertEqual(_convert(source, Path(directory) / "one", 1), serial)
            self.assertEqual(len(multiprocessing.active_children()), before)
            runs = []
            original = unit_pool.UnitPool.run

            def spy(pool, *args, **kwargs):
                runs.append(pool.workers)
                return original(pool, *args, **kwargs)

            with mock.patch.object(unit_pool, "MIN_SOURCE_BYTES", 0), mock.patch.object(unit_pool, "LARGEST_SHARE", 1.0), \
                    mock.patch.object(unit_pool, "MIN_ASSEMBLY_OCCURRENCES", 0), \
                    mock.patch.object(unit_pool, "affinity_cpus", lambda: 8), \
                    mock.patch.object(unit_pool, "quota_cpus", lambda: None), \
                    mock.patch.object(unit_pool.UnitPool, "run", spy):
                self.assertEqual(_convert(source, Path(directory) / "two", 2), serial)
                self.assertEqual(_convert(source, Path(directory) / "four", 4), serial)
            self.assertEqual(runs, [2, 3])  # the pool ran: 2 workers, then 3 with the largest unit on two CPUs
            self.assertEqual(len(multiprocessing.active_children()), before)

    def test_a_daemonic_parent_converts_serially_with_the_same_output(self):
        with tempfile.TemporaryDirectory() as directory:
            source = assemblies(directory)[0]
            serial = _convert(source, Path(directory) / "serial", None)
            context = multiprocessing.get_context("spawn")
            queue = context.Queue()
            process = context.Process(target=_daemonic_convert, args=(source, Path(directory) / "daemonic", queue),
                                      daemon=True)
            process.start()
            digests, records = queue.get(timeout=120)
            process.join(30)
        self.assertEqual(digests, serial)
        self.assertTrue(any('reason="daemonic-parent" cpu_budget=4' in record for record in records), records)


if __name__ == "__main__":
    unittest.main()
