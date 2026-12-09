"""Shared, import-light operational logging built on the stdlib."""
from __future__ import annotations

import json
import logging
import math
import sys
from time import monotonic
from collections import deque
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import UTC, datetime
from typing import Any, Iterator, Mapping

_MAX_FIELD_LENGTH = 256
_MAX_DIAGNOSTIC_BYTES = 32 * 1024
_RESERVED_FIELDS = {"timestamp", "level", "logger", "message", "pid", "diagnostics"}
_bound_context: ContextVar[Mapping[str, str | int | float | bool]] = ContextVar(
    "operational_logging_context", default={}
)


def _safe_name(value: object) -> str:
    if not isinstance(value, str) or not value.isascii():
        return "unknown"
    cleaned = "".join(
        character
        for character in value[:80]
        if character.isalnum() or character in "_.<>"
    )
    return cleaned or "unknown"


def _safe_fields(values: Mapping[str, object]) -> dict[str, str | int | float | bool]:
    safe: dict[str, str | int | float | bool] = {}
    for key, value in values.items():
        if key in _RESERVED_FIELDS or _safe_name(key) != key or len(key) > 64:
            continue
        if isinstance(value, bool):
            safe[key] = value
        elif isinstance(value, int):
            safe[key] = value
        elif isinstance(value, float) and math.isfinite(value):
            safe[key] = value
        elif (
            isinstance(value, str)
            and len(value) <= _MAX_FIELD_LENGTH
            and all(character >= " " and character != "\x7f" for character in value)
        ):
            safe[key] = value
    return safe


@contextmanager
def operational_context(*, inherit: bool = True, **fields: object) -> Iterator[None]:
    """Bind task-local safe fields for loggers called deeper in an operation."""
    token = _bound_context.set({**(_bound_context.get() if inherit else {}), **_safe_fields(fields)})
    try:
        yield
    finally:
        _bound_context.reset(token)


def current_operational_context() -> dict[str, object]:
    """Snapshot for explicitly allowlisted child-process correlation metadata."""
    return dict(_bound_context.get())


@contextmanager
def observe_persistence(logger: OperationalLogger, *, transition: str) -> Iterator[None]:
    """Observe an escaping persistence error without opening/moving transactions.

    The attempt/task owner retains the original diagnostic when this propagates.
    """
    try:
        yield
    except Exception:
        logger.error("Worker outcome could not be recorded.",
                     event="worker.outcome_unrecorded", transition=transition)
        raise


def observe_task_failure(task: Any, *, logger: OperationalLogger, event: str) -> None:
    """Inspect a finished task; awaiting it still raises the original exception."""
    if task.cancelled():
        return
    error = task.exception()
    context = tuple(logger.extra.get(key) for key in ("worker_id", "job_id", "run_id", "attempt"))
    if error is None or getattr(error, "_operational_task_observed", None) == context:
        return
    logger.error("Background worker task exited unexpectedly.", event=event, error=error)
    # The heartbeat exception can subsequently escape the attempt's finalizer.
    try:
        error._operational_task_observed = context
    except Exception:
        pass


class OutageObservation:
    """Bounded local observation state; does not control retries or scheduling."""

    def __init__(self, logger: OperationalLogger, *, phase: str) -> None:
        self._logger = logger.bind(phase=phase)
        self._condition: tuple[type, object] | None = None
        self._last_summary = 0.0
        self._started = 0.0
        self._suppressed = 0

    def failed(self, error: BaseException) -> None:
        now = monotonic()
        condition = (type(error), getattr(error, "code", None))
        if condition != self._condition:
            self._condition = condition
            self._started = self._last_summary = now
            self._suppressed = 0
            self._logger.error("Worker loop failed.", event="worker.loop_failed", error=error)
            return
        self._suppressed += 1
        if now - self._last_summary >= 60:
            self._logger.warning("Worker loop remains unavailable.", event="worker.loop_summary",
                                 suppressed_count=self._suppressed, duration_seconds=round(now - self._started, 3))
            self._last_summary = now
            self._suppressed = 0

    def recovered(self) -> None:
        if self._condition is not None:
            self._logger.info("Worker loop recovered.", event="worker.loop_recovered",
                              suppressed_count=self._suppressed, duration_seconds=round(monotonic() - self._started, 3))
            self._condition = None
            self._suppressed = 0


def _validated_child_summary(value: object) -> dict[str, Any] | None:
    """Accept only our bounded frame schema, never arbitrary serialized fields."""
    if not isinstance(value, str):
        return None
    try:
        if len(value.encode("utf-8")) > _MAX_DIAGNOSTIC_BYTES:
            return None
        result = json.loads(value)
        if not isinstance(result, dict) or set(result) != {"exceptions", "truncated", "cycle"}:
            return None
        if type(result["truncated"]) is not bool or type(result["cycle"]) is not bool:
            return None
        nodes = result["exceptions"]
        if not isinstance(nodes, list) or not 1 <= len(nodes) <= 8:
            return None
        for index, node in enumerate(nodes):
            if not isinstance(node, dict) or set(node) != {"type", "relation", "parent", "frames"}:
                return None
            if _safe_name(node["type"]) != node["type"] or node["relation"] not in {"error", "cause", "context", "member"}:
                return None
            parent = node["parent"]
            if parent is not None and (type(parent) is not int or not 0 <= parent < index):
                return None
            frames = node["frames"]
            if not isinstance(frames, list) or len(frames) > 40:
                return None
            for frame in frames:
                if not isinstance(frame, dict) or set(frame) != {"module", "function", "line"}:
                    return None
                if any(_safe_name(frame[key]) != frame[key] for key in ("module", "function")):
                    return None
                if type(frame["line"]) is not int or not 0 <= frame["line"] <= 2**31:
                    return None
        return result
    except (ValueError, TypeError, KeyError, RecursionError):
        return None


def safe_exception_summary(error: BaseException) -> str:
    """Keep exception types and code locations, never messages, source or locals."""
    pending = deque([(error, "error", None)])
    seen: set[int] = set()
    nodes: list[dict[str, Any]] = []
    truncated = False
    cycle = False

    while pending and len(nodes) < 8:
        current, relation, parent = pending.popleft()
        if id(current) in seen:
            cycle = True
            truncated = True
            continue
        seen.add(id(current))
        child = _validated_child_summary(getattr(current, "_operational_child_diagnostics", None))
        if child is not None:
            offset = len(nodes)
            remaining = 8 - offset
            for child_index, node in enumerate(child["exceptions"][:remaining]):
                nodes.append({**node,
                              "relation": relation if child_index == 0 else node["relation"],
                              "parent": parent if child_index == 0 else offset + node["parent"] if node["parent"] is not None else offset})
            truncated |= child["truncated"] or len(child["exceptions"]) > remaining
            cycle |= child["cycle"]
            continue
        frames = []
        traceback = current.__traceback__
        while traceback is not None and len(frames) < 40:
            frame = traceback.tb_frame
            frames.append({
                "module": _safe_name(frame.f_globals.get("__name__")),
                "function": _safe_name(frame.f_code.co_name),
                "line": traceback.tb_lineno,
            })
            traceback = traceback.tb_next
        truncated |= traceback is not None
        index = len(nodes)
        nodes.append(
            {
                "type": _safe_name(type(current).__name__),
                "relation": relation,
                "parent": parent,
                "frames": frames,
            }
        )
        cause = current.__cause__
        if cause is not None:
            pending.append((cause, "cause", index))
        elif current.__context__ is not None and not current.__suppress_context__:
            pending.append((current.__context__, "context", index))
        if isinstance(current, BaseExceptionGroup):
            pending.extend((member, "member", index) for member in current.exceptions[:8])
            truncated |= len(current.exceptions) > 8

    payload = {"exceptions": nodes, "truncated": truncated or bool(pending), "cycle": cycle}
    encoded = json.dumps(payload, separators=(",", ":"))
    while len(encoded.encode("utf-8")) > _MAX_DIAGNOSTIC_BYTES:
        payload["truncated"] = True
        for node in reversed(nodes):
            if node["frames"]:
                node["frames"].pop(0)
                break
        else:
            break
        encoded = json.dumps(payload, separators=(",", ":"))
    return encoded


def _guard_handler_errors(handler: logging.Handler) -> None:
    """Suppress stdlib's unsafe error dump only for opted-in records."""
    original = handler.handleError
    if getattr(original, "_operational_safe", False):
        return

    def handle_error(record: logging.LogRecord) -> None:
        if not isinstance(getattr(record, "operational", None), dict):
            original(record)

    handle_error._operational_safe = True
    handler.handleError = handle_error


class OperationalFormatter(logging.Formatter):
    """Optional text/JSON rendering for opted-in OperationalLogger records."""

    def __init__(self, output_format: str = "text") -> None:
        if output_format not in {"text", "json"}:
            raise ValueError("Operational log format must be text or json.")
        super().__init__()
        self._output_format = output_format

    def format(self, record: logging.LogRecord) -> str:
        payload = getattr(record, "operational", None)
        if not isinstance(payload, dict):
            return super().format(record)
        rendered = {
            "timestamp": payload["timestamp"],
            "level": record.levelname,
            "logger": record.name,
            "event": payload["event"],
            "message": payload["message"],
            "pid": record.process,
            **payload["fields"],
        }
        if payload.get("diagnostics") is not None:
            rendered["diagnostics"] = payload["diagnostics"]
        if self._output_format == "json":
            return json.dumps(rendered, separators=(",", ":"), sort_keys=True)
        return " ".join(
            f"{key}={json.dumps(value, separators=(',', ':'))}"
            for key, value in rendered.items()
        )


class OperationalLogger(logging.LoggerAdapter):
    """One logging API for every module, with immutable bound context.

    Use static messages and trusted scalar IDs/codes, not customer/request text.
    `error=exc` and `.exception()` retain safe frames without exception prose.
    """

    def __init__(self, name: str, **context: object) -> None:
        super().__init__(logging.getLogger(name), _safe_fields(context))

    def bind(self, **context: object) -> OperationalLogger:
        return OperationalLogger(
            self.logger.name,
            **{**self.extra, **_safe_fields(context)},
        )

    def log(
        self,
        level: int,
        msg: str,
        *args: object,
        error: BaseException | None = None,
        exc_info: object = None,
        stacklevel: int = 1,
        **fields: object,
    ) -> None:
        if not self.isEnabledFor(level):
            return
        try:
            if error is None and exc_info:
                if isinstance(exc_info, BaseException):
                    error = exc_info
                elif (
                    isinstance(exc_info, tuple)
                    and len(exc_info) > 1
                    and isinstance(exc_info[1], BaseException)
                ):
                    error = exc_info[1]
                else:
                    error = sys.exception()
            message = logging.LogRecord(
                self.logger.name, level, "", 0, msg, args, None
            ).getMessage()
            safe = _safe_fields({**_bound_context.get(), **self.extra, **fields})
            event = safe.pop("event", "operational.event")
            if not isinstance(event, str):
                event = "operational.event"
            payload: dict[str, Any] = {
                "timestamp": datetime.now(UTC).isoformat(timespec="milliseconds"),
                "event": event,
                "message": message,
                "fields": safe,
            }
            if error is not None:
                payload["diagnostics"] = json.loads(safe_exception_summary(error))
            detail = " ".join(
                f"{key}={json.dumps(value, separators=(',', ':'))}"
                for key, value in {"event": event, **safe}.items()
            )
            if error is not None:
                detail += " diagnostics=" + json.dumps(
                    payload["diagnostics"], separators=(",", ":")
                )
            # The underlying record has no original args or exc_info for stdlib
            # error reporting to reflect if a configured sink fails.
            # StreamHandler.handleError can still print the caller's active
            # exception chain; guard that path without muting legacy records.
            current = self.logger
            while current is not None:
                for handler in current.handlers:
                    _guard_handler_errors(handler)
                if not current.propagate:
                    break
                current = current.parent
            if logging.lastResort is not None:
                _guard_handler_errors(logging.lastResort)
            self.logger.log(
                level,
                f"{message} {detail}".rstrip(),
                extra={"operational": payload},
                stacklevel=stacklevel + 1,
            )
        except Exception:
            # Logging is best effort and must not replace a response/job outcome.
            pass
