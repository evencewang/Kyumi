"""convert-cad-view-before-index: what a view display and a conversion's callback calls must satisfy (design
"Verification"; AUTHORING C2). Shared by tests/test_view_pass.py, the golden suite's worker (its "view" run variants)
and the byte comparison with the one-pass converter (verification/classify-cad-parts-once-per-definition/
byte_identity.py). Standard library only: no kernel and no numpy.

  - `Recorder`: the two callbacks, recording every call (arguments, keywords, time, thread, process; for `on_view`
    the file found at the path at that moment); with `raising`, each call raises after it is recorded.
  - `view_problems(view, final, view_equals_final)`: a view display against its final display, field by field, each
    buffer by its dtype, count and bytes. Only the index fields may differ, and they must be empty in the view: every
    part's geometryClass, capEligible and topologyDigest null, every part's snap data null, `validation` null, and
    `skippedGeometry` the final list without its snapGeometry entries. Any other field that differs, is missing from
    the view or is only in the view is reported, whether or not it existed when this was written.
  - `on_view_problems(calls, view_path, handed_over)`: `on_view` once, with the path, the file complete at that moment.
  - `progress_problems(calls, parts)`: the progress contract of design Decision 6.
  - `conversion_problems(...)`: all of them for one finished conversion.
Each returns a list of sentences, empty when nothing is wrong.
"""

import hashlib
import json
import os
import threading
import time
from pathlib import Path

STAGE = "indexing"
INTERVAL_SECONDS = 0.5  # the least time between two progress calls, the last call of a conversion aside
# The reporter reads its clock just before it calls and a recorder just after, so a recorded gap may fall this short.
INTERVAL_SLACK_SECONDS = 0.05
PART_INDEX_FIELDS = ("geometryClass", "capEligible", "topologyDigest")
JSON_PART_KEYS = ("bundleId", "sourceUnits", "authorSystem")  # what a reader takes from the JSON part alone (C2)
MAGIC = b"KCD1"


class Recorder:
    """A conversion's `on_view` and `progress`, recording every call. `calls` holds JSON values only."""

    def __init__(self, raising=False):
        self.calls = []
        self.raising = raising
        self.thread = threading.get_ident()  # the thread that made the recorder: the one that calls convert()
        self.process = os.getpid()

    def keywords(self, view_path):
        """convert()'s three keywords for this recorder and `view_path`."""
        return {"view_path": str(view_path), "on_view": self.on_view, "progress": self.progress}

    def on_view(self, *args, **kwargs):
        entry = self._record("on_view", args, kwargs)
        try:
            blob = Path(args[0]).read_bytes()
            entry["file"] = {"bytes": len(blob), "sha256": hashlib.sha256(blob).hexdigest()}
        except (OSError, IndexError, TypeError):
            entry["file"] = None
        self._finish()

    def progress(self, *args, **kwargs):
        self._record("progress", args, kwargs)
        self._finish()

    def _record(self, callback, args, kwargs):
        entry = {"callback": callback, "args": [value if isinstance(value, (str, int, float)) else repr(value)
                                                for value in args],
                 "types": [type(value).__name__ for value in args],
                 "kwargs": {key: value if isinstance(value, (str, int, float)) else repr(value)
                            for key, value in kwargs.items()},
                 "time": time.monotonic(), "thread": threading.get_ident(), "process": os.getpid()}
        self.calls.append(entry)
        return entry

    def _finish(self):
        if self.raising:
            raise RuntimeError("a raising callback (convert-cad-view-before-index)")


# -- the view display against the final display ----------------------------------------------------------------------


class _Display:
    """A display file's JSON part and its buffers' raw bytes."""

    def __init__(self, blob):
        blob = bytes(blob)
        if len(blob) < 8 or blob[:4] != MAGIC:
            raise ValueError("not a display file")
        length = int.from_bytes(blob[4:8], "little")
        self.header = json.loads(blob[8:8 + length])
        self.base = 8 + length
        self.blob = blob
        self.payload = self.header["payload"]

    def array(self, reference):
        """(dtype, count, nullable, raw bytes) of the buffer a {"$b": index} reference names."""
        entry = self.header["buffers"][reference["$b"]]
        sizes = {"f32": 4, "f64": 8, "u32": 4, "u16": 2, "u8": 1, "i32": 4}
        start = self.base + entry["offset"]
        return (entry["dtype"], entry["count"], bool(entry.get("nullable")),
                self.blob[start:start + entry["count"] * sizes[entry["dtype"]]])


def json_part(blob):
    """The payload of a display file's JSON part, read without touching any array (as restapi's adapter reads it)."""
    return _Display(blob).payload


def _is_array(value):
    return isinstance(value, dict) and set(value) == {"$b"}


def _compare(path, view, final, displays, problems):
    """Every difference between two JSON values of the two payloads, arrays compared by dtype, count and bytes."""
    if _is_array(view) or _is_array(final):
        if not (_is_array(view) and _is_array(final)):
            problems.append(f"{path}: an array in one display and a value in the other")
            return
        first, second = displays[0].array(view), displays[1].array(final)
        if first[:3] != second[:3]:
            problems.append(f"{path}: the view's array is {first[0]} x {first[1]}, the final one {second[0]} x {second[1]}")
        elif first[3] != second[3]:
            problems.append(f"{path}: the array's bytes differ")
    elif isinstance(view, dict) and isinstance(final, dict):
        for key in final:
            if key not in view:
                problems.append(f"{path}.{key}: missing from the view display")
        for key in view:
            if key not in final:
                problems.append(f"{path}.{key}: only in the view display")
            else:
                _compare(f"{path}.{key}", view[key], final[key], displays, problems)
    elif isinstance(view, list) and isinstance(final, list):
        if len(view) != len(final):
            problems.append(f"{path}: {len(view)} items in the view display, {len(final)} in the final one")
        for position, (first, second) in enumerate(zip(view, final)):
            _compare(f"{path}[{position}]", first, second, displays, problems)
    elif type(view) is not type(final) or view != final:
        problems.append(f"{path}: {view!r} in the view display, {final!r} in the final one")


def view_problems(view, final, view_equals_final=True):
    """What is wrong with the view display `view` (a file's bytes) against the final display `final` of the same
    conversion, whose result reported `view_equals_final`."""
    problems = []
    if view_equals_final is not True:
        problems.append(f"the conversion reported viewEqualsFinal {view_equals_final!r}")
    try:
        displays = (_Display(view), _Display(final))
    except (ValueError, KeyError, TypeError) as error:
        return problems + [f"a display could not be read: {error}"]
    for key in ("format", "version", "byteOrder"):
        if displays[0].header.get(key) != displays[1].header.get(key):
            problems.append(f"{key}: {displays[0].header.get(key)!r} in the view display, "
                            f"{displays[1].header.get(key)!r} in the final one")
    seen, shown = displays[0].payload, displays[1].payload
    for key in JSON_PART_KEYS:
        if key not in seen:
            problems.append(f"payload.{key}: not in the view display's JSON part")
    if not isinstance(seen.get("bundleId"), str):
        problems.append("payload.bundleId: the view display's JSON part names no bundle")
    # The index fields: empty in the view, and taken out of both payloads before everything else is compared.
    seen, shown = json.loads(json.dumps(seen)), json.loads(json.dumps(shown))
    try:
        view_parts, final_parts = seen["shapes"]["parts"], shown["shapes"]["parts"]
    except (KeyError, TypeError):
        return problems + ["payload.shapes.parts: missing from a display"]
    for position, part in enumerate(view_parts):
        for field in PART_INDEX_FIELDS:
            if field not in part:
                problems.append(f"payload.shapes.parts[{position}].{field}: missing from the view display")
            elif part.pop(field) is not None:
                problems.append(f"payload.shapes.parts[{position}].{field}: not null in the view display")
    for part in final_parts:
        for field in PART_INDEX_FIELDS:
            part.pop(field, None)
    snap, final_snap = seen.pop("snapGeometry", {}), shown.pop("snapGeometry", {})
    if not isinstance(snap, dict) or list(snap) != list(final_snap or {}):
        problems.append("payload.snapGeometry: the view display does not name the final display's parts")
    elif any(value is not None for value in snap.values()):
        problems.append("payload.snapGeometry: not null for every part in the view display")
    if "validation" not in seen:
        problems.append("payload.validation: missing from the view display")
    elif seen.pop("validation") is not None:
        problems.append("payload.validation: not null in the view display")
    shown.pop("validation", None)
    skipped, final_skipped = seen.pop("skippedGeometry", None), shown.pop("skippedGeometry", None) or []
    known = [entry for entry in final_skipped if not (isinstance(entry, dict) and entry.get("kind") == "snapGeometry")]
    if skipped != known:
        problems.append("payload.skippedGeometry: the view display's list is not the final list without its "
                        "snapGeometry entries")
    _compare("payload", seen, shown, displays, problems)
    return problems


# -- the callbacks ---------------------------------------------------------------------------------------------------


def on_view_problems(calls, view_path, handed_over=True):
    """What is wrong with the `on_view` calls among a Recorder's `calls`: one call, with `view_path` alone, the file
    complete at that moment (it is still the file at the path); none, and no file, when `handed_over` is false (a
    refused file)."""
    problems = []
    views = [call for call in calls if call["callback"] == "on_view"]
    path = Path(view_path)
    if path.with_name(path.name + ".pending").exists():
        problems.append("a pending view file was left behind")
    if not handed_over:
        if views:
            problems.append(f"on_view was called {len(views)} time(s) for a conversion that hands over no view")
        if path.exists():
            problems.append("a view display was written for a conversion that hands over no view")
        return problems
    if len(views) != 1:
        return problems + [f"on_view was called {len(views)} times, not once"]
    call = views[0]
    if call["args"] != [str(view_path)] or call["types"] != ["str"] or call["kwargs"]:
        problems.append(f"on_view was called with {call['args']!r} {call['kwargs']!r}, not with the view path alone")
    if not path.exists():
        problems.append("no view display is at the view path")
    elif call["file"] is None:
        problems.append("the view display was not at the view path when on_view was called")
    elif call["file"]["sha256"] != hashlib.sha256(path.read_bytes()).hexdigest():
        problems.append("the view display changed after on_view was called")
    return problems


def progress_problems(calls, parts=None):
    """What is wrong with the `progress` calls among a Recorder's `calls` (design Decision 6): the call form; first 0
    of N at 0.0 and last N of N at 1.0, that state exactly once; one total (the part count `parts`, when given);
    nothing decreasing; at most one call per INTERVAL_SECONDS, the last call aside."""
    found = [call for call in calls if call["callback"] == "progress"]
    if not found:
        return ["progress was never called"]
    problems = []
    for position, call in enumerate(found):
        if (len(call["args"]) != 3 or call["types"] != ["str", "int", "int"] or call["args"][0] != STAGE
                or list(call["kwargs"]) != ["fraction"] or type(call["kwargs"]["fraction"]) is not float):
            problems.append(f"progress call {position + 1} is not progress('{STAGE}', done, total, fraction=...): "
                            f"{call['args']!r} {call['kwargs']!r}")
    if problems:
        return problems
    states = [(call["args"][1], call["args"][2], call["kwargs"]["fraction"]) for call in found]
    total = states[0][1]
    if parts is not None and total != parts:
        problems.append(f"progress counts {total} parts, the model has {parts}")
    if any(state[1] != total for state in states):
        problems.append("the total changed between progress calls")
    if states[0] != (0, total, 0.0):
        problems.append(f"the first progress call is {states[0]!r}, not 0 of {total} at 0.0")
    if states[-1] != (total, total, 1.0):
        problems.append(f"the last progress call is {states[-1]!r}, not {total} of {total} at 1.0")
    if sum(1 for done, _, fraction in states if done == total or fraction == 1.0) != 1:
        problems.append("the complete state was not reported exactly once")
    for before, after in zip(states, states[1:]):
        if after[0] < before[0] or after[2] < before[2]:
            problems.append(f"progress moved backwards: {before!r} then {after!r}")
        if before == after:
            problems.append(f"a progress call repeated {before!r}")
    if any(not (0 <= done <= total and 0.0 <= fraction <= 1.0) for done, _, fraction in states):
        problems.append("a progress value is outside its range")
    times = [call["time"] for call in found]
    for position in range(1, len(times) - 1):  # the last call is exempt
        if times[position] - times[position - 1] < INTERVAL_SECONDS - INTERVAL_SLACK_SECONDS:
            problems.append(f"progress calls {position} and {position + 1} are "
                            f"{times[position] - times[position - 1]:.3f} s apart")
    return problems


def thread_problems(recorder):
    """Every call was made in the converting process, on the thread that made the recorder (the one that converts)."""
    elsewhere = [call["callback"] for call in recorder.calls
                 if (call["thread"], call["process"]) != (recorder.thread, recorder.process)]
    return [f"{len(elsewhere)} call(s) were made off the converting thread: {sorted(set(elsewhere))}"] if elsewhere else []


def conversion_problems(recorder, view_path, final_path=None, result=None, error=None):
    """Everything wrong with one finished conversion that was given `recorder.keywords(view_path)`. `result` is what
    convert() returned and `final_path` its display file; for a conversion that raised, `error` is the exception and a
    refusal (a ValueError) must have handed over no view."""
    problems = thread_problems(recorder)
    if result is None:
        if isinstance(error, ValueError):
            problems += on_view_problems(recorder.calls, view_path, handed_over=False)
        return problems
    problems += on_view_problems(recorder.calls, view_path)
    problems += progress_problems(recorder.calls, len(result["shapes"]["parts"]))
    view = Path(view_path)
    if view.exists() and final_path is not None:
        problems += view_problems(view.read_bytes(), Path(final_path).read_bytes(), result.get("viewEqualsFinal"))
    return problems
