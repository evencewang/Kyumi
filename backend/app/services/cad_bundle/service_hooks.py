"""The conversion service's worker hooks (run-cad-conversion-service, design Decisions 4 to 6).

`python -m app.workers.cad_conversion` installs one `ConversionTaskHooks` in its `DurableCadBundleWorker`; the API
process installs none, so its worker runs exactly as before. The hooks hold:
- **Scale-in protection** (only when `ECS_AGENT_URI` is set): requested after a claim, before its build
  (`ExpiresInMinutes` = ceil((timeout + 120) / 60), at most 15), and cleared when the build ends. A refusal (a
  `DEPLOYMENT_BLOCKED` rollout or any error) makes the worker release the claim at once and pause claiming for 30 s.
  Three error refusals in a row (never `DEPLOYMENT_BLOCKED`) stop the liveness touch until a request succeeds, so
  a revision whose protection is broken fails its health check and rolls back. `TASK_NOT_VALID` (a standalone task)
  builds unprotected, logged once. A task protected continuously for 15 minutes (back-to-back builds) clears
  protection after its current build and pauses claiming for 30 s, so a pending stop can take effect.
- **Liveness**: `/tmp/cad-worker.alive` is touched after each successful database round trip (a claim attempt, a
  lease heartbeat); the container health check fails when it is older than 90 s.
- **The busy meter**: the seconds in which at least one build is held (monotonic clock), published every 15 s, also
  while idle, as one `BusyFraction` EMF line with the `ClusterName` and `ServiceName` dimensions, which the service
  scales on. Outside an ECS service task nothing is published.
Hooks never raise into the worker.
"""

from __future__ import annotations

import asyncio
import json
import logging
import urllib.request
from collections.abc import Callable
from pathlib import Path
from time import monotonic
from typing import Any
from uuid import UUID

from app.core import ecs_metadata, metrics
from app.core.observability import OperationalLogger
from app.services.cad_bundle.task_protection import Answer, Result, protection_minutes

logger = OperationalLogger(__name__)

LIVENESS_FILE = Path("/tmp/cad-worker.alive")
# How long a refused claim, or the 15-minute break, keeps the task from claiming; a gap between two protected
# builds at least this long also ends a period of continuous protection.
PAUSE_SECONDS = 30.0
BREAK_AFTER_SECONDS = 15 * 60.0
UNHEALTHY_AFTER_FAILURES = 3
BUSY_INTERVAL_SECONDS = 15.0
_METADATA_TIMEOUT_SECONDS = 1.0
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))

# `protect(enabled, minutes)`: one agent request (task_protection.update_protection bound to ECS_AGENT_URI).
Protect = Callable[[bool, int | None], Answer]


class ConversionTaskHooks:
    """The runner's hooks. `protect` is None where task protection does not apply (no `ECS_AGENT_URI`)."""

    def __init__(self, *, timeout_seconds: int, protect: Protect | None, liveness_file: Path = LIVENESS_FILE,
                 clock: Callable[[], float] = monotonic) -> None:
        self._protect = protect
        self._minutes = protection_minutes(timeout_seconds)
        self._liveness_file = liveness_file
        self._clock = clock
        self._failures = 0
        self._pause_until: float | None = None
        self._unprotected_logged = False
        # The builds held, by lease token, and whether each is protected.
        self._builds: dict[UUID, bool] = {}
        self._protected_since: float | None = None
        self._cleared_at: float | None = None
        # The busy meter's window.
        self._window_start = clock()
        self._busy_seconds = 0.0
        self._busy_since: float | None = None

    @property
    def consecutive_failures(self) -> int:
        return self._failures

    # -- the worker's hooks ----------------------------------------------------------------------------------------

    def claim_pause(self) -> float:
        """Seconds left before the worker may claim again (0 when it may)."""
        if self._pause_until is None:
            return 0.0
        return max(0.0, self._pause_until - self._clock())

    def database_ok(self) -> None:
        """A database round trip succeeded: touch the liveness file, unless protection keeps failing."""
        if self._failures >= UNHEALTHY_AFTER_FAILURES:
            return
        try:
            self._liveness_file.touch(exist_ok=True)
        except OSError:
            pass

    async def before_build(self, claim: Any) -> bool:
        """After a claim, before its build: True to build, False to release the claim (protection refused)."""
        if self._protect is None:
            self._hold(claim, protected=False)
            return True
        try:
            answer = await asyncio.to_thread(self._protect, True, self._minutes)
        except Exception as error:  # noqa: BLE001 - never raised by the client; refused all the same
            answer = Answer(Result.ERROR, type(error).__name__)
        now = self._clock()
        if answer.result is Result.GRANTED:
            self._failures = 0
            if self._protected_since is None or (not any(self._builds.values()) and self._cleared_at is not None
                                                 and now - self._cleared_at >= PAUSE_SECONDS):
                self._protected_since = now
            self._hold(claim, protected=True)
            return True
        if answer.result is Result.NOT_SERVICE:
            self._failures = 0
            if not self._unprotected_logged:
                self._unprotected_logged = True
                logger.info("Task protection does not apply: the task is not part of a service.",
                            event="worker.protection_unavailable", reason=answer.reason)
            self._hold(claim, protected=False)
            return True
        if answer.result is not Result.BLOCKED:
            self._failures += 1
        self._pause_until = now + PAUSE_SECONDS
        logger.log(logging.INFO if answer.result is Result.BLOCKED else logging.WARNING,
                   "Task protection refused: the claim is released.",
                   event="worker.protection_refused", result=str(answer.result), reason=answer.reason,
                   consecutive_failures=self._failures, unhealthy=self._failures >= UNHEALTHY_AFTER_FAILURES)
        return False

    async def after_build(self, claim: Any) -> None:
        """The build ended: clear protection when no other protected build runs; after 15 minutes of continuous
        protection, pause claiming."""
        protected = self._release(claim)
        if not protected or any(self._builds.values()) or self._protect is None:
            return
        try:
            answer = await asyncio.to_thread(self._protect, False, None)
        except Exception as error:  # noqa: BLE001
            answer = Answer(Result.ERROR, type(error).__name__)
        now = self._clock()
        self._cleared_at = now
        if answer.result is not Result.GRANTED:
            logger.warning("Task protection could not be cleared; it expires by itself.",
                           event="worker.protection_clear_failed", result=str(answer.result), reason=answer.reason)
        if self._protected_since is not None and now - self._protected_since >= BREAK_AFTER_SECONDS:
            self._protected_since = None
            self._pause_until = now + PAUSE_SECONDS
            logger.info("Protected for 15 minutes: claiming pauses so a pending stop can take effect.",
                        event="worker.protection_break", pause_seconds=PAUSE_SECONDS)

    # -- the busy meter --------------------------------------------------------------------------------------------

    def take_busy_fraction(self) -> float:
        """The fraction of the time since the last call in which at least one build was held; starts a new window."""
        now = self._clock()
        busy = self._busy_seconds + (now - self._busy_since if self._busy_since is not None else 0.0)
        span = now - self._window_start
        self._window_start, self._busy_seconds = now, 0.0
        if self._busy_since is not None:
            self._busy_since = now
        return 0.0 if span <= 0 else min(1.0, busy / span)

    def _hold(self, claim: Any, *, protected: bool) -> None:
        if not self._builds:
            self._busy_since = self._clock()
        self._builds[claim.lease_token] = protected

    def _release(self, claim: Any) -> bool:
        """The build ended: whether it was protected (False for a build these hooks never held)."""
        protected = self._builds.pop(claim.lease_token, None)
        if protected is not None and not self._builds and self._busy_since is not None:
            self._busy_seconds += self._clock() - self._busy_since
            self._busy_since = None
        return bool(protected)


def read_service_dimensions() -> dict[str, str] | None:
    """`ClusterName` (the short name, after the last `/` of the task metadata's `Cluster`) and `ServiceName`, from
    `${ECS_CONTAINER_METADATA_URI_V4}/task`; None outside an ECS service task or on any error."""
    base = ecs_metadata.metadata_uri()
    if base is None:
        return None
    try:
        with _OPENER.open(f"{base.rstrip('/')}/task", timeout=_METADATA_TIMEOUT_SECONDS) as response:
            document = json.loads(response.read())
    except Exception:  # noqa: BLE001 - unknown reads as "not a service task"
        return None
    if not isinstance(document, dict):
        return None
    cluster, service = document.get("Cluster"), document.get("ServiceName")
    if not isinstance(cluster, str) or not cluster or not isinstance(service, str) or not service:
        return None
    return {"ClusterName": cluster.rsplit("/", 1)[-1][:255], "ServiceName": service[:255]}


async def publish_busy_fraction(hooks: ConversionTaskHooks, *, interval: float = BUSY_INTERVAL_SECONDS,
                                read_dimensions: Callable[[], dict[str, str] | None] = read_service_dimensions) -> None:
    """Every `interval`, also while idle, one `BusyFraction` EMF line (unit None) under `[Service]` and
    `[ClusterName, ServiceName]`. Nothing is written until the dimensions can be read (never outside a service
    task). Runs until cancelled."""
    dimensions: dict[str, str] | None = None
    while True:
        await asyncio.sleep(interval)
        fraction = hooks.take_busy_fraction()
        if dimensions is None:
            dimensions = await asyncio.to_thread(read_dimensions)
            if dimensions is None:
                continue
        metrics.emit({"BusyFraction": (round(fraction, 4), "None")}, properties=dimensions,
                     extra_dimension_sets=[["ClusterName", "ServiceName"]])
