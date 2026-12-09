"""The ECS task metadata endpoint (v4), read from inside a task (drain-cad-worker-on-shutdown, design Decision 1).

ECS sets `ECS_CONTAINER_METADATA_URI_V4` in every container it starts; `GET ${…}/task` answers the task's
`DesiredStatus`, `KnownStatus`, `LaunchType`, `AvailabilityZone` and `Limits`. Outside ECS (local runs, tests) the
variable is unset and nothing is read. Every failure answers None: a status that cannot be read must never change
what the worker does. Blocking; callers run it off the event loop (`asyncio.to_thread`).
"""

from __future__ import annotations

import json
import os
import urllib.request
from dataclasses import dataclass
from typing import Any

METADATA_URI_VARIABLE = "ECS_CONTAINER_METADATA_URI_V4"
_TIMEOUT_SECONDS = 1.0
# The endpoint is link-local: never send it through a configured HTTP proxy.
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


@dataclass(frozen=True)
class TaskMetadata:
    desired_status: str | None
    known_status: str | None
    launch_type: str | None
    availability_zone: str | None
    limit_cpu: float | None
    limit_memory_mb: int | None


def metadata_uri() -> str | None:
    """The task metadata base URI, or None outside ECS."""
    return os.environ.get(METADATA_URI_VARIABLE, "").strip() or None


def read_task_metadata() -> TaskMetadata | None:
    """The task's metadata, or None when the variable is unset or on any error (timeout, non-200, non-JSON)."""
    base = metadata_uri()
    if base is None:
        return None
    try:
        with _OPENER.open(f"{base.rstrip('/')}/task", timeout=_TIMEOUT_SECONDS) as response:
            if response.status != 200:
                return None
            document = json.loads(response.read())
    except Exception:  # noqa: BLE001 - an unreadable endpoint reads as "unknown"
        return None
    if not isinstance(document, dict):
        return None
    limits = document.get("Limits") if isinstance(document.get("Limits"), dict) else {}
    return TaskMetadata(
        desired_status=_text(document.get("DesiredStatus")),
        known_status=_text(document.get("KnownStatus")),
        launch_type=_text(document.get("LaunchType")),
        availability_zone=_text(document.get("AvailabilityZone")),
        limit_cpu=_number(limits.get("CPU")),
        limit_memory_mb=int(memory) if (memory := _number(limits.get("Memory"))) is not None else None,
    )


def _text(value: Any) -> str | None:
    return value[:64] if isinstance(value, str) and value else None


def _number(value: Any) -> float | None:
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None
