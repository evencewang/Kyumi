"""convert-cad-view-before-index: the safe-call helper and the indexing reporter (progress.py; design Decisions 6 and
7). No kernel: these tests run without OCC installed."""

import unittest

from kyumi_cad_service import progress


class Recorder:
    """Callbacks that record their arguments and, when asked, raise after recording."""

    def __init__(self, error=None):
        self.calls = []
        self.error = error

    def on_view(self, *args, **kwargs):
        self.calls.append(("on_view", args, kwargs))
        if self.error is not None:
            raise self.error

    def progress(self, *args, **kwargs):
        self.calls.append(("progress", args, kwargs))
        if self.error is not None:
            raise self.error


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


class CallbacksTest(unittest.TestCase):
    def test_each_callback_gets_only_its_plain_arguments_and_an_absent_one_is_a_no_op(self):
        from pathlib import Path

        recorder = Recorder()
        calls = progress.Callbacks(recorder.on_view, recorder.progress)
        calls.view(Path("/work/view/display.bin"))
        calls.indexing(3, 7, 0.25)
        self.assertEqual(recorder.calls, [("on_view", ("/work/view/display.bin",), {}),
                                          ("progress", ("indexing", 3, 7), {"fraction": 0.25})])
        self.assertEqual([type(value) for value in recorder.calls[1][1]], [str, int, int])
        self.assertIs(type(recorder.calls[1][2]["fraction"]), float)
        nothing = progress.Callbacks()
        nothing.view("/work/view/display.bin")
        nothing.indexing(1, 2, 0.5)  # no callback: nothing is called and nothing is raised

    def test_a_raising_callback_is_logged_once_and_later_calls_still_happen(self):
        recorder = Recorder(RuntimeError("the caller's callback failed"))
        calls = progress.Callbacks(recorder.on_view, recorder.progress)
        with self.assertLogs("kyumi_cad_service.progress", "WARNING") as logs:
            calls.indexing(0, 4, 0.0)
            calls.view("/work/view/display.bin")
            calls.indexing(2, 4, 0.5)
            calls.indexing(4, 4, 1.0)
        self.assertEqual([name for name, _, _ in recorder.calls], ["progress", "on_view", "progress", "progress"])
        self.assertEqual(len(logs.records), 1)  # the first failure of the conversion, and only that one
        self.assertIn("callback=progress error=RuntimeError", logs.output[0])
        # Another conversion has its own helper, so its first failure is logged again.
        with self.assertLogs("kyumi_cad_service.progress", "WARNING") as logs:
            progress.Callbacks(recorder.on_view, recorder.progress).view("/work/view/display.bin")
        self.assertIn("callback=on_view error=RuntimeError", logs.output[0])

    def test_an_interrupt_or_exit_propagates(self):
        for error in (KeyboardInterrupt(), SystemExit(1)):
            recorder = Recorder(error)
            calls = progress.Callbacks(recorder.on_view, recorder.progress)
            with self.assertRaises(type(error)):
                calls.view("/work/view/display.bin")
            with self.assertRaises(type(error)):
                calls.indexing(1, 2, 0.5)
            self.assertEqual(len(recorder.calls), 2)


class ReporterTest(unittest.TestCase):
    def reporter(self, parts=4, weight=100, error=None):
        recorder, clock = Recorder(error), Clock()
        return progress.IndexingReporter(progress.Callbacks(progress=recorder.progress), parts, weight, clock=clock), \
            recorder, clock

    def reported(self, recorder):
        return [(args[1], args[2], kwargs["fraction"]) for _, args, kwargs in recorder.calls]

    def test_the_reporter_calls_first_throttled_and_last(self):
        reporter, recorder, clock = self.reporter()
        reporter.update(1, 20)  # before index work starts: nothing
        self.assertEqual(recorder.calls, [])
        reporter.start()
        self.assertEqual(recorder.calls, [("progress", ("indexing", 0, 4), {"fraction": 0.0})])
        clock.now += 0.1
        reporter.update(1, 20)  # within half a second of the first call
        clock.now += 0.39
        reporter.update(1, 30)
        self.assertEqual(len(recorder.calls), 1)
        clock.now += 0.01  # half a second since the first call
        reporter.update(1, 30)
        self.assertEqual(self.reported(recorder)[-1], (1, 4, 0.3))
        clock.now += 5.0
        reporter.update(1, 30)  # several seconds, nothing new: no call
        reporter.update(0, 10)  # a lower reading is kept at the last one reported: no call, nothing decreases
        self.assertEqual(len(recorder.calls), 2)
        reporter.update(2, 25)  # the weight is kept at the last one reported, the parts moved
        self.assertEqual(self.reported(recorder)[-1], (2, 4, 0.3))
        clock.now += 0.2
        reporter.update(3, 80)  # too soon
        self.assertEqual(len(recorder.calls), 3)
        clock.now += 0.3
        reporter.update(9, 900)  # above the totals reads as complete, and the complete state is finish()'s
        reporter.update(4, 100)
        self.assertEqual(len(recorder.calls), 3)
        reporter.finish()
        self.assertEqual(self.reported(recorder), [(0, 4, 0.0), (1, 4, 0.3), (2, 4, 0.3), (4, 4, 1.0)])
        clock.now += 5.0
        reporter.finish()  # once
        reporter.update(4, 100)
        reporter.start()
        self.assertEqual(len(recorder.calls), 4)
        fractions = [fraction for _, _, fraction in self.reported(recorder)]
        self.assertEqual(fractions, sorted(fractions))
        self.assertTrue(all(args[0] == "indexing" for _, args, _ in recorder.calls))

    def test_the_last_call_is_made_whatever_time_has_passed(self):
        reporter, recorder, clock = self.reporter(parts=2, weight=10)
        reporter.start()
        clock.now += 0.01
        reporter.update(1, 5)  # too soon after the first call
        reporter.finish()  # 0.01 s after the first call: still made
        self.assertEqual(self.reported(recorder), [(0, 2, 0.0), (2, 2, 1.0)])

    def test_all_parts_done_is_only_ever_said_by_the_last_call(self):
        # A worker adds its parts before its weight, so a reading may hold every part and less than the whole weight.
        reporter, recorder, clock = self.reporter(parts=2, weight=10)
        reporter.start()
        clock.now += 1.0
        reporter.update(2, 7)
        self.assertEqual(len(recorder.calls), 1)
        reporter.finish()
        self.assertEqual(self.reported(recorder), [(0, 2, 0.0), (2, 2, 1.0)])

    def test_a_conversion_without_parts_or_without_a_callback_reports_nothing(self):
        reporter, recorder, _ = self.reporter(parts=0, weight=0)
        reporter.start()
        reporter.update(0, 0)
        reporter.finish()
        self.assertEqual(recorder.calls, [])
        silent = progress.IndexingReporter(progress.Callbacks(), 3, 30)
        silent.start()
        silent.update(1, 10)
        silent.finish()

    def test_a_raising_callback_changes_no_call(self):
        reporter, recorder, clock = self.reporter(error=RuntimeError("no"))
        with self.assertLogs("kyumi_cad_service.progress", "WARNING") as logs:
            reporter.start()
            clock.now += 0.5
            reporter.update(1, 25)
            clock.now += 0.5
            reporter.update(3, 75)
            reporter.finish()
        self.assertEqual(self.reported(recorder), [(0, 4, 0.0), (1, 4, 0.25), (3, 4, 0.75), (4, 4, 1.0)])
        self.assertEqual(len(logs.records), 1)


if __name__ == "__main__":
    unittest.main()
