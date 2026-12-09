"""ECS task scale-in protection through the ECS agent (run-cad-conversion-service, design Decision 4).

A conversion task that belongs to an ECS service protects itself while it builds, so a deployment or a scale-in
does not stop it mid-build. It asks the ECS agent, which retries for it: `PUT ${ECS_AGENT_URI}/task-protection/v1/state`
with `{"ProtectionEnabled": true, "ExpiresInMinutes": n}` (or `false` to clear). The agent answers one of three
JSON forms:
- `{"protection": {"ProtectionEnabled": ..., "ExpirationDate": ..., "TaskArn": ...}}`: done;
- `{"failure": {"Arn": ..., "Reason": ..., "Detail": ...}}`: `TASK_NOT_VALID` means the task does not belong to a
  service (a standalone run), so no protection exists;
- `{"error": {"Arn": ..., "Code": ..., "Message": ...}}`: `AccessDeniedException`, `ThrottlingException`,
  `RequestCanceled`, and so on, usually with a 4xx or 5xx status.
`DEPLOYMENT_BLOCKED` (more tasks protected than the service's desired count, normal during a rollout) is its own
answer in whichever form carries it. A timeout, a network error or an unreadable body is an error. `ECS_AGENT_URI`
exists only inside ECS tasks; outside them nothing is requested. Blocking; callers run it off the event loop.
"""

from __future__ import annotations

import json
import math
import os
import urllib.error
import urllib.request
from dataclasses import dataclass
from enum import StrEnum
from typing import Any

AGENT_URI_VARIABLE = "ECS_AGENT_URI"
PATH = "/task-protection/v1/state"
TIMEOUT_SECONDS = 2.0
# A protection period covers the build's timeout plus this margin, and never exceeds MAX_MINUTES (plan S4.1).
MARGIN_SECONDS = 120
MAX_MINUTES = 15
# The agent endpoint is link-local: never send it through a configured HTTP proxy.
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


class Result(StrEnum):
    GRANTED = "granted"            # the requested state holds
    BLOCKED = "blocked"            # DEPLOYMENT_BLOCKED: a normal rollout, never a fault
    NOT_SERVICE = "not_service"    # TASK_NOT_VALID: not a service task, no protection exists
    ERROR = "error"                # anything else


@dataclass(frozen=True)
class Answer:
    result: Result
    reason: str | None = None  # the agent's code or reason, or the local error's name


def agent_uri() -> str | None:
    """The ECS agent's base URI, or None outside ECS."""
    return os.environ.get(AGENT_URI_VARIABLE, "").strip() or None


def protection_minutes(timeout_seconds: int) -> int:
    """`ceil((timeout + 120) / 60)`, between 1 and 15: 12 for the 600 s build timeout."""
    return max(1, min(MAX_MINUTES, math.ceil((timeout_seconds + MARGIN_SECONDS) / 60)))


def read_answer(document: Any, enabled: bool) -> Answer:
    """What one agent response means for a request to set protection to `enabled`."""
    if not isinstance(document, dict):
        return Answer(Result.ERROR, "unreadable")
    for form, key in (("failure", "Reason"), ("error", "Code")):
        body = document.get(form)
        if isinstance(body, dict):
            reason = str(body.get(key) or form)[:64]
            if reason == "DEPLOYMENT_BLOCKED":
                return Answer(Result.BLOCKED, reason)
            if reason == "TASK_NOT_VALID":
                return Answer(Result.NOT_SERVICE, reason)
            return Answer(Result.ERROR, reason)
    protection = document.get("protection")
    if isinstance(protection, dict) and protection.get("ProtectionEnabled") is enabled:
        return Answer(Result.GRANTED)
    return Answer(Result.ERROR, "unexpected")


def update_protection(base: str, enabled: bool, minutes: int | None = None, *,
                      timeout: float = TIMEOUT_SECONDS) -> Answer:
    """Set this task's protection through the agent at `base` (`ECS_AGENT_URI`). Never raises."""
    body: dict[str, Any] = {"ProtectionEnabled": enabled}
    if enabled and minutes is not None:
        body["ExpiresInMinutes"] = minutes
    request = urllib.request.Request(f"{base.rstrip('/')}{PATH}", data=json.dumps(body).encode(), method="PUT",
                                     headers={"Content-Type": "application/json"})
    try:
        with _OPENER.open(request, timeout=timeout) as response:
            return read_answer(_json(response), enabled)
    except urllib.error.HTTPError as error:  # the failure and error forms come with a 4xx or 5xx status
        answer = read_answer(_json(error), enabled)
        if answer.result is Result.GRANTED or answer.reason in ("unreadable", "unexpected"):
            return Answer(Result.ERROR, f"HTTP {error.code}")
        return answer
    except Exception as error:  # noqa: BLE001 - a timeout or a network error
        return Answer(Result.ERROR, type(error).__name__)


def _json(source: Any) -> Any:
    try:
        return json.loads(source.read() if hasattr(source, "read") else source)
    except Exception:  # noqa: BLE001 - an unreadable body reads as None
        return None
