"""The converter's two caller callbacks and its indexing reporter (convert-cad-view-before-index; design Decisions 6
and 7; AUTHORING C2).

`convert(..., view_path=None, on_view=None, progress=None)` calls its caller back for two things: once with the path
of the view display, when every part is drawn, and with how far the indexing is. Every call goes through one object
per conversion, `Callbacks`:
  - `view(path)` calls `on_view(path)`; `indexing(done, total, fraction)` calls
    `progress("indexing", done, total, fraction=fraction)`; an absent callback is a no-op. Only a path string, a stage
    string, two integers and a float are passed, and return values are ignored;
  - an `Exception` from either is swallowed, so a failing callback never fails or changes a conversion. The first one
    of a conversion is logged (which callback, the exception's class); later calls still happen;
  - `KeyboardInterrupt` and `SystemExit` are never caught: a request to stop the process stops the conversion.
`IndexingReporter` decides when `progress` is called: first 0 of N at 0.0, when index work starts; then at most once
per INTERVAL_SECONDS and only when a value changed, no value ever decreasing; last N of N at 1.0, once, whatever time
has passed since the call before it.
The converter makes every call on the thread that called `convert()`, between two kernel calls: pool workers only add
to counters that this thread reads (unit_pool.py). No kernel import here, and nothing here reaches an output byte.
"""

import logging
import time

logger = logging.getLogger(__name__)

STAGE = "indexing"  # the one stage `progress` is called with
INTERVAL_SECONDS = 0.5  # at most one progress call in any such interval, the last call of a conversion aside


class Callbacks:
    """One conversion's `on_view` and `progress`, either of which may be None."""

    def __init__(self, on_view=None, progress=None):
        self._on_view = on_view
        self._progress = progress
        self._logged = False

    def view(self, path):
        """The view display is complete at `path`."""
        if self._on_view is not None:
            self._call("on_view", self._on_view, str(path))

    def indexing(self, done, total, fraction):
        """`done` of `total` parts are indexed; `fraction` is the done weight over the total weight."""
        if self._progress is not None:
            self._call("progress", self._progress, STAGE, int(done), int(total), fraction=float(fraction))

    def _call(self, name, callback, *args, **kwargs):
        try:
            callback(*args, **kwargs)
        except Exception as error:  # noqa: BLE001 - an interrupt or an exit is no Exception and propagates
            if not self._logged:
                self._logged = True
                logger.warning("A conversion callback raised and was ignored: callback=%s error=%s", name,
                               type(error).__name__)


class IndexingReporter:
    """When `progress` is called, for one conversion of `parts` parts weighing `weight` in all (design Decision 6).
    `start()` when index work starts, `update(parts, weight)` with what is done so far, as often as the caller likes,
    `finish()` when the last item is in. `clock` is replaced by tests. A conversion without parts reports nothing."""

    def __init__(self, callbacks, parts, weight, clock=time.monotonic):
        self._callbacks = callbacks
        self._parts = parts
        self._weight = weight
        self._clock = clock
        self._done = self._done_weight = 0
        self._called = None  # the clock at the last call; None until start()
        self._finished = False

    def start(self):
        """The first call: 0 of N, fraction 0.0."""
        if self._parts and self._called is None:
            self._report(0, 0, self._clock())

    def update(self, parts, weight):
        """A call with the parts and the weight done, unless one was made within INTERVAL_SECONDS or nothing changed.
        Each value is kept at or above the last one reported and at or below its total; the complete state is
        `finish()`'s to report."""
        if self._called is None or self._finished:
            return
        parts = min(max(parts, self._done), self._parts)
        weight = min(max(weight, self._done_weight), self._weight)
        if parts >= self._parts or (parts, weight) == (self._done, self._done_weight):
            return
        now = self._clock()
        if now - self._called >= INTERVAL_SECONDS:
            self._report(parts, weight, now)

    def finish(self):
        """The last call: N of N, fraction 1.0, once, whatever time has passed since the call before it."""
        if self._called is None or self._finished:
            return
        self._finished = True
        self._report(self._parts, self._weight, self._clock())

    def _report(self, parts, weight, now):
        self._done, self._done_weight, self._called = parts, weight, now
        if self._finished:
            fraction = 1.0
        else:
            fraction = weight / self._weight if self._weight else 0.0
        self._callbacks.indexing(parts, self._parts, fraction)
