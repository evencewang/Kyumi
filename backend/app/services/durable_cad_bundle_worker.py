"""The durable CAD bundle worker (add-cad-bundle-foundation).

Labelled import of Evence Wang's durable_cad_bundle_worker.py (cad-port/implementation), cad-lab-port-v2 card
3.2a: the frame work kind and the legacy frame are cut (EK8A); the completion writes the lab bundle's columns
(CC18). Mirrors the model-structure worker: claim through `private.claim_cad_bundle_job` (the one approved
database-boundary exception), heartbeat, run the effects outside any transaction, then complete, requeue or
fail under the lease fence in the SQL `WHERE` clauses, bumping `revision` itself. It connects as
`assembly_worker` with its own engine. Since cad-lab-port-v2 card 3.5 there is no deferral behind flat
processing: the flat STEP job is gone, and `CAD_BUNDLE_MAX_DEFER_SECONDS` (default 0) only rides along in the
claim's call shape.

Deploys (drain-cad-worker-on-shutdown): inside ECS a watcher stops claiming once the task's desired status is no
longer RUNNING; `stop()` lets the claim loop finish its pass, drains, then interrupts every build still running
(its OCC child is killed, or it stops between steps) and requeues it at once with its attempt refunded, at most
`CAD_BUNDLE_MAX_INTERRUPT_REFUNDS` times per queued build, all before the worker's database closes. Heartbeats
retry through database errors and stop only on a lost lease. Claim waits and build measures go out as EMF lines.

Two-step completion (move-cad-bundle-tail-off-critical-path, plan S2.2): a fresh build is marked ready without
its thumbnail and keeps its lease (extended once); its thumbnail then renders in its own process, in a post-ready
task outside the claim slots, and is attached under the ready fence, which releases the lease. Missing
thumbnails are counted (`cad_bundle.thumbnail_skipped`), and a ready row is never requeued. Thumbnails share the
drain window with builds, so a deploy lets them finish (plan §13, D63).

The conversion runner installs hooks (run-cad-conversion-service, `WorkerHooks`): scale-in protection around each
build (a refused claim is released at once, uncharged), a liveness touch after each database round trip, and the busy
meter. Without hooks (the API process) nothing here changes.

View first, index after (publish-cad-view-before-index): the first build of a file version publishes its view display
while it still indexes. The claim's one lease keeper (`_lease_keeper`, in place of the heartbeat loop) issues one
statement at a time: a renewal when due, else the project-import finish once, else a live write (`_LIVE_WRITE`) of what
the claim's `LiveBox` has due, into `terminal_receipt.live` with a `revision` bump and never a lease column. Nothing is
published for a row that already serves a bundle, for a claim whose post-claim read failed, for a copy, or with
`CAD_BUNDLE_VIEW_FIRST_ENABLED=false`; then a build runs exactly as before.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import threading
from dataclasses import dataclass, replace
from functools import partial
from time import monotonic
from typing import Any, Callable, Mapping, Protocol
from uuid import UUID, uuid4

from sqlalchemy import text

from app.core import ecs_metadata, host_identity, metrics
from app.core.config import Settings
from app.core.constants import CadBundleStatus, ErrorCode
from app.core.observability import (
    OperationalLogger, OutageObservation, observe_persistence,
    observe_task_failure, operational_context,
)
from app.core.product_analytics import (
    CadImportFinished, error_code_label, file_type_label, get_product_analytics,
)
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.worker_context import WorkerLeaseContext, apply_worker_lease_context
from app.services.cad_bundle import cpu_budget, identity
from app.services.cad_bundle.execution import (
    DISPLAY_OBJECT,
    RETAINED_OBJECT,
    STORAGE_RETRYABLE_CODES,
    THUMBNAIL_OBJECT,
    CadBundleClaim,
    CadBundleExecutionService,
    CadBundleOutcome,
    ThumbnailSkipped,
    generation_of,
    ready_lease_seconds,
    receipt as build_receipt,
)
from app.services.cad_bundle.lab_converter import converter_environment, converter_provenance
from app.services.cad_bundle.live import LiveBox, encode as encode_live

logger = OperationalLogger(__name__)

# How long stop() lets the claim loop finish its pass, so a claim the database committed becomes an active
# build instead of an orphan waiting for its lease (design Decision 2).
_LOOP_STOP_SECONDS = 5.0
# After the drain, how long an interrupted build has to stop and requeue itself before it is cancelled.
_INTERRUPT_GRACE_SECONDS = 20.0
# How often the task status is read inside ECS (design Decision 1).
_TASK_STATUS_POLL_SECONDS = 2.0
# notify() comes from the request that queued a build, before that request's transaction commits, so the claim it
# wakes usually finds nothing yet. After a notify the loop therefore claims again this soon, at most this many times,
# before it goes back to the poll interval. Without it a build queued by this process waited a whole interval
# (0.58 to 0.63 s in 53 measured in-process builds, 2026-10-03).
_NOTIFY_RETRY_SECONDS = 0.05
_NOTIFY_RETRIES = 10
# Storage not answering is usually Storage being out for minutes: on 2026-10-19 it could not reach its database for
# about four minutes after a cutover, which the two attempts' 5 s backoff could never ride out. A build Storage failed
# (`STORAGE_RETRYABLE_CODES`) waits 120 s before its next claim, doubling per counted attempt up to five minutes, and
# its attempt is refunded while its first claim is under ten minutes old, so an outage spends no conversion attempt.
_STORAGE_BACKOFF_SECONDS = 120
_STORAGE_REFUND_WINDOW_SECONDS = 600
# The lease keeper of a claim that may publish wakes this often, or every heartbeat interval if that is shorter, and
# issues at most one statement per wake (publish-cad-view-before-index, design Decision 4). A claim that publishes
# nothing sleeps the whole heartbeat interval, as the heartbeat loop did.
_KEEPER_TICK_SECONDS = 0.25

_CLAIM = text(
    """
    select *
    from private.claim_cad_bundle_job(
      :worker_id,
      cast(:lease_token as uuid),
      cast(:generation as uuid),
      :lease_seconds,
      :max_defer_seconds
    )
    """
)
_FENCE = """
    where id = cast(:job_id as uuid)
      and file_version_id = cast(:file_version_id as uuid)
      and status = 'running'
      and lease_owner = :worker_id
      and lease_token = cast(:lease_token as uuid)
      and lease_expires_at > clock_timestamp()
"""
_HEARTBEAT = text(
    """
    update public.cad_bundles
    set heartbeat_at = clock_timestamp(),
        lease_expires_at = clock_timestamp() + make_interval(secs => :lease_seconds)
    """ + _FENCE
)
# publish-cad-view-before-index (design Decision 5; AUTHORING C3): the live write. It rebuilds the receipt from the one
# key the next claim reads back (`interruptedRequeues`) and the live record, rewritten whole, so the receipt stays
# under 1 KiB whatever an earlier attempt left in it; nulls are stripped, and the read treats an absent key as null.
# It bumps `revision`, which ends every waiting bundle read, and names neither `lease_expires_at` nor `heartbeat_at`:
# a live write never renews the lease.
_LIVE_WRITE = text(
    """
    update public.cad_bundles
    set terminal_receipt = jsonb_strip_nulls(jsonb_build_object(
          'interruptedRequeues', terminal_receipt->'interruptedRequeues',
          'live', cast(:live as jsonb))),
        revision = revision + 1
    """ + _FENCE
)
_RELEASE = """
        lease_owner = null,
        lease_token = null,
        lease_expires_at = null,
        heartbeat_at = null,
        revision = revision + 1
"""
_COMPLETE_BUILD = text(
    """
    update public.cad_bundles
    set status = 'ready',
        bundle_digest = :bundle_digest,
        digest_inputs = cast(:digest_inputs as jsonb),
        generation = cast(:generation as uuid),
        display_path = :display_path,
        display_bytes = :display_bytes,
        retained_path = :retained_path,
        retained_bytes = :retained_bytes,
        thumbnail_path = :thumbnail_path,
        thumbnail_bytes = :thumbnail_bytes,
        source_units = :source_units,
        author_system = :author_system,
        converter_version = :converter_version,
        counts = cast(:counts as jsonb),
        kernel = cast(:kernel as jsonb),
        error_code = null,
        error_message = null,
        completed_at = clock_timestamp(),
        terminal_receipt = cast(:terminal_receipt as jsonb),
    """ + _RELEASE + _FENCE
)
# move-cad-bundle-tail-off-critical-path (design Decision 4). A fresh build completes in two steps. Step 1: ready
# with the bundle's columns and no thumbnail, under the running fence, so a waiting read answers ready now
# (`revision` moves); the lease stays and is extended once, for the thumbnail, and no heartbeat follows.
_COMPLETE_READY = text(
    """
    update public.cad_bundles
    set status = 'ready',
        bundle_digest = :bundle_digest,
        digest_inputs = cast(:digest_inputs as jsonb),
        generation = cast(:generation as uuid),
        display_path = :display_path,
        display_bytes = :display_bytes,
        retained_path = :retained_path,
        retained_bytes = :retained_bytes,
        thumbnail_path = null,
        thumbnail_bytes = null,
        source_units = :source_units,
        author_system = :author_system,
        converter_version = :converter_version,
        counts = cast(:counts as jsonb),
        kernel = cast(:kernel as jsonb),
        error_code = null,
        error_message = null,
        completed_at = clock_timestamp(),
        terminal_receipt = cast(:terminal_receipt as jsonb),
        lease_expires_at = clock_timestamp() + make_interval(secs => :ready_lease_seconds),
        revision = revision + 1
    """ + _FENCE
)
# The ready phase's fence: still the ready bundle this worker completed, under its live lease. A rebuild queued
# meanwhile (the read's upsert), a deleted row or an expired lease matches nothing.
_READY_FENCE = """
    where id = cast(:job_id as uuid)
      and file_version_id = cast(:file_version_id as uuid)
      and status = 'ready'
      and lease_owner = :worker_id
      and lease_token = cast(:lease_token as uuid)
      and lease_expires_at > clock_timestamp()
"""
# Step 3: the thumbnail attached, the lease released, `revision` moving again. Neither sets `status`.
_ATTACH_THUMBNAIL = text(
    """
    update public.cad_bundles
    set thumbnail_path = :thumbnail_path,
        thumbnail_bytes = :thumbnail_bytes,
    """ + _RELEASE + _READY_FENCE
)
# The ready phase ending without a thumbnail (a failure, its deadline, a shutdown): the lease released.
_RELEASE_READY = text(
    """
    update public.cad_bundles
    set
    """ + _RELEASE + _READY_FENCE
)
# A project created by "Upload the assembly" leaves `creating` once its master's model is
# processed (R245, R286, R292). For a STEP that is its lab bundle (card 3.5, CC50): the call the
# flat worker makes for other files, made here by assembly_worker (app migration 20260930140000).
_FINISH_PROJECT_IMPORT = text(
    "select private.finish_project_import(cast(:file_version_id as uuid))"
)
_FAIL = text(
    """
    update public.cad_bundles
    set status = :status,
        error_code = :error_code,
        error_message = :error_message,
        completed_at = clock_timestamp(),
        terminal_receipt = cast(:terminal_receipt as jsonb),
    """ + _RELEASE + _FENCE
)
_REQUEUE = text(
    """
    update public.cad_bundles
    set status = 'pending',
        available_at = clock_timestamp() + make_interval(secs => :backoff_seconds),
        attempt_count = case when cast(:refund as boolean) then greatest(attempt_count - 1, 0)
                             else attempt_count end,
        error_code = :error_code,
        error_message = :error_message,
    """ + _RELEASE + _FENCE
)
# The post-claim read (design Decision 3): the claim stamps heartbeat_at with the claim time and the first
# heartbeat comes later, so both ends of the wait are on the database clock. The refund counter lives in the
# receipt of the queued build: FastAPI's re-enqueue nulls it, an ordinary retry leaves it alone. The bundle the
# row serves feeds the no-op guard and the claim's `JobKind` (guard-cad-bundle-rekey-rollouts, Decisions 1, 4). Who
# asked for the build is the `cad_import_finished` actor (refine-product-analytics D11; a plain column, no migration).
# The first claim's age bounds the storage refund: the claim stamps `started_at` once per queued build, and FastAPI's
# re-enqueue nulls it.
_CLAIM_CONTEXT = text(
    """
    select greatest(0, extract(epoch from heartbeat_at - available_at))::float8 as claim_wait_seconds,
           extract(epoch from clock_timestamp() - started_at)::float8 as first_claim_age_seconds,
           coalesce((terminal_receipt->>'interruptedRequeues')::integer, 0) as interrupted_requeues,
           bundle_digest, digest_inputs, display_path, retained_path, thumbnail_path, requested_by_user_id
    from public.cad_bundles
    """ + _FENCE
)
# A build a shutdown interrupted: claimable at once, its attempt refunded while the counter allows, the counter
# kept in an interim receipt (only columns assembly_worker already updates; no database object).
_REQUEUE_INTERRUPTED = text(
    """
    update public.cad_bundles
    set status = 'pending',
        available_at = clock_timestamp(),
        attempt_count = case when cast(:refund as boolean) then greatest(attempt_count - 1, 0)
                             else attempt_count end,
        error_code = :error_code,
        error_message = :error_message,
        terminal_receipt = cast(:terminal_receipt as jsonb),
    """ + _RELEASE + _FENCE
)
# A claim whose row already serves this worker's output (guard-cad-bundle-rekey-rollouts, design Decision 1): ready
# again with the served bundle's columns untouched and its generation put back (the claim overwrote it).
_COMPLETE_NOOP = text(
    """
    update public.cad_bundles
    set status = 'ready',
        generation = cast(:generation as uuid),
        error_code = null,
        error_message = null,
        completed_at = clock_timestamp(),
        terminal_receipt = cast(:terminal_receipt as jsonb),
    """ + _RELEASE + _FENCE
)
# How often a running claim loop publishes `WorkerAlive` (guard-cad-bundle-rekey-rollouts, design Decision 4).
_ALIVE_SECONDS = 60.0


class WorkerHooks(Protocol):
    """What the conversion runner adds around builds (run-cad-conversion-service; `app/services/cad_bundle/
    service_hooks.py`): scale-in protection, liveness and the busy meter. The API process installs none, and then
    the worker runs exactly as without them. Hooks never raise."""

    def claim_pause(self) -> float:
        """Seconds left before the next claim (0 when the worker may claim)."""

    def database_ok(self) -> None:
        """A database round trip succeeded: a claim attempt, with or without a job, or a lease heartbeat."""

    async def before_build(self, claim: CadBundleClaim) -> bool:
        """After the claim, before its build: False releases the claim at once (protection refused)."""

    async def after_build(self, claim: CadBundleClaim) -> None:
        """The claim's build ended (only after a True `before_build`)."""


@dataclass(frozen=True)
class ClaimContext:
    """What the post-claim read found. A None counter is unknown (the read failed): no refund then. `served`
    holds the row's bundle columns (digest, contract, display, retained and thumbnail paths); None when the read
    failed. `requested_by_user_id` is who asked for the build; None when unknown. `first_claim_age_seconds` is how
    long ago this queued build was first claimed, at this claim's read; None when unknown (no storage refund)."""

    claim_wait_seconds: float | None = None
    interrupted_requeues: int | None = None
    served: Mapping[str, Any] | None = None
    requested_by_user_id: UUID | None = None
    first_claim_age_seconds: float | None = None


def refund_allowed(count: int, limit: int) -> bool:
    """Whether an interrupted attempt is refunded: while fewer than `limit` refunds were given to this queued
    build (`CAD_BUNDLE_MAX_INTERRUPT_REFUNDS`)."""
    return count < max(0, limit)


def storage_refund_allowed(error_code: str | None, first_claim_age_seconds: float | None, duration_ms: int) -> bool:
    """Whether a build Storage failed goes back to the queue with its attempt refunded: while the queued build's first
    claim, at this attempt's end, is under `_STORAGE_REFUND_WINDOW_SECONDS` old. The window bounds the refunds (one
    per backoff at most) without a counter; an unknown age refunds nothing. Past it, the failure counts against
    `CAD_BUNDLE_MAX_ATTEMPTS` like any other."""
    return (error_code in STORAGE_RETRYABLE_CODES and first_claim_age_seconds is not None
            and first_claim_age_seconds + duration_ms / 1000 < _STORAGE_REFUND_WINDOW_SECONDS)


def retry_backoff_seconds(error_code: str | None, attempt: int) -> int:
    """Seconds before a requeued build is claimable again: for a Storage failure 120 s, doubling per counted attempt
    up to five minutes (a refunded attempt does not count); otherwise 5 s, doubling up to a minute."""
    if error_code in STORAGE_RETRYABLE_CODES:
        return min(300, _STORAGE_BACKOFF_SECONDS * (2 ** max(0, attempt - 1)))
    return min(60, 5 * (2 ** max(0, attempt - 1)))


def already_current(claim: CadBundleClaim, served: Mapping[str, Any] | None, basis: Mapping[str, Any]) -> bool:
    """The no-op guard (guard-cad-bundle-rekey-rollouts, design Decision 1): the claimed row already serves a bundle
    of the current schema whose contract matches this worker's own basis on every staleness key, so a build would
    make the same bundle again. A user's Retry (`explicitRetry` in the job's manifest), an unknown basis and a row
    that serves nothing always build. So does a served bundle without its thumbnail, which a build brings back: a
    fresh build attaches it after ready (move-cad-bundle-tail-off-critical-path), and a read that queues the row
    before then leaves it without one."""
    if claim.input_manifest.get("explicitRetry") is True or not basis or served is None:
        return False
    return (_serves_bundle(served, basis) and not identity.is_stale(_served_inputs(served), basis)
            and bool(served.get("thumbnail_path")) and generation_of(served.get("retained_path")) is not None)


def job_kind(served: Mapping[str, Any] | None, basis: Mapping[str, Any]) -> str:
    """The `JobKind` of a claim's metrics: `rebuild` when the row served a bundle of the current schema at the
    claim (its old bundle keeps serving while it waits), else `first`."""
    return "rebuild" if _serves_bundle(served, basis) else "first"


def _serves_bundle(served: Mapping[str, Any] | None, basis: Mapping[str, Any]) -> bool:
    """The read's rule for a served bundle (`cad_bundle_runtime.decide`): a digest, a display path and a contract
    of the current schema."""
    return bool(served and served.get("bundle_digest") and served.get("display_path")
                and identity.contract_current(_served_inputs(served), basis))


def _served_inputs(served: Mapping[str, Any]) -> Any:
    """The served bundle's contract (`digest_inputs`), which the database driver may hand back as JSON text."""
    value = served.get("digest_inputs")
    if isinstance(value, str):
        try:
            return json.loads(value)
        except ValueError:
            return None
    return value


class DurableCadBundleWorker:
    def __init__(
        self,
        database: RuntimeDatabase,
        settings: Settings,
        execution: CadBundleExecutionService,
        *,
        clock: Callable[[], float] = monotonic,
        basis_provider: Callable[[], Mapping[str, Any]] = identity.current_basis,
    ) -> None:
        self._database = database
        self._settings = settings
        self._execution = execution
        self._clock = clock
        # This process's converter basis, for the no-op guard (guard-cad-bundle-rekey-rollouts); empty is unknown.
        self._basis_provider = basis_provider
        # `WorkerAlive`: when the claim loop last published it, and whether its last claim attempt failed.
        self._alive_at: float | None = None
        self._claims_failing = False
        self._worker_id = f"cad-bundle-worker:{uuid4()}"
        self._logger = logger.bind(worker_id=self._worker_id, worker_kind="cad_bundle")
        self._claim_outage = OutageObservation(self._logger, phase="claim")
        self._stop = asyncio.Event()
        self._wake = asyncio.Event()
        self._notify_retries = 0  # quick claims left after a notify() (see _NOTIFY_RETRIES)
        self._loop_task: asyncio.Task[None] | None = None
        self._watch_task: asyncio.Task[None] | None = None
        self._active: set[asyncio.Task[None]] = set()
        # One interrupt per running claim and per thumbnail rendering after ready, set by stop() once the drain
        # window has passed.
        self._interrupts: dict[asyncio.Task[Any], threading.Event] = {}
        self._claims_paused = False
        self._launch_type: str | None = None
        # move-cad-bundle-tail-off-critical-path (design Decision 5): the thumbnails rendering after ready, outside
        # the claim slots and at most CAD_BUNDLE_CONCURRENCY_LIMIT; closed once stop()'s drain window has passed.
        self._post_ready: set[asyncio.Task[None]] = set()
        self._post_ready_changed = asyncio.Event()
        self._post_ready_open = True
        self._hooks: WorkerHooks | None = None

    def install_hooks(self, hooks: WorkerHooks) -> None:
        """The conversion runner's hooks (run-cad-conversion-service), installed before `start()`."""
        self._hooks = hooks

    def _claim_log(self, claim: CadBundleClaim) -> OperationalLogger:
        return self._logger.bind(organization_id=str(claim.organization_id), project_id=str(claim.project_id),
                                 job_id=str(claim.job_id), file_version_id=str(claim.file_version_id),
                                 operation_id=str(claim.operation_id), attempt=claim.attempt)

    def start(self) -> None:
        with operational_context(inherit=False, **self._logger.extra):
            if not self._database.enabled or self._loop_task is not None:
                return
            self._stop.clear()
            self._loop_task = asyncio.create_task(self._run_loop(), name="durable-cad-bundle-worker")
            self._loop_task.add_done_callback(partial(observe_task_failure, logger=self._logger,
                                                      event="worker.loop_escaped"))
            if ecs_metadata.metadata_uri() is not None:
                self._watch_task = asyncio.create_task(self._watch_task_status(), name="cad-bundle-task-status")
                self._watch_task.add_done_callback(partial(observe_task_failure, logger=self._logger,
                                                           event="worker.task_status_escaped"))
            # supervise-cad-build-process-tree (design Decision 18): the CPU budget and each build's share of it,
            # beside the host's cgroup quota and affinity count (`cgroup_cpu_max`, `nproc`).
            self._logger.info("Worker started.", event="worker.started", **_start_record(),
                              cpu_budget=self._settings.cad_bundle_cpu_budget,
                              cpu_budget_share=cpu_budget.build_share(self._settings.cad_bundle_cpu_budget,
                                                                      self._settings.cad_bundle_concurrency_limit))

    def notify(self) -> None:
        """Wake the claim loop: a build was queued (by a request of this process, usually not committed yet) or
        requeued for a retry. A claim that finds nothing right after it is repeated shortly (_miss_delay)."""
        self._notify_retries = _NOTIFY_RETRIES
        self._wake.set()

    async def stop(self) -> None:
        task = self._loop_task
        if task is None:
            return
        self._logger.info("Worker draining.", event="worker.draining", active_count=len(self._active),
                          post_ready_count=len(self._post_ready))
        self._stop.set()
        self._wake.set()
        if self._watch_task is not None:
            self._watch_task.cancel()
            await asyncio.gather(self._watch_task, return_exceptions=True)
            self._watch_task = None
        # The loop leaves on its own after its pass: a claim already committed becomes an active build.
        _, loop_pending = await asyncio.wait({task}, timeout=_LOOP_STOP_SECONDS)
        if loop_pending:
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        self._loop_task = None
        # Builds and the thumbnails rendering after ready share the drain window, so a thumbnail rendering at a
        # deploy finishes and the model keeps its picture (plan §13, D63); a build that becomes ready inside the
        # window renders its thumbnail too.
        deadline = monotonic() + self._settings.assembly_worker_drain_seconds
        while (live := self._live()) and (remaining := deadline - monotonic()) > 0:
            await asyncio.wait(live, timeout=remaining, return_when=asyncio.FIRST_COMPLETED)
        # Past the window nothing more enters the ready phase: a build that becomes ready now, or is waiting for a
        # post-ready slot, releases its lease at once without a thumbnail.
        self._post_ready_open = False
        self._post_ready_changed.set()
        pending = self._live()
        if not pending:
            self._logger.info("Worker stopped.", event="worker.stopped")
            return
        interrupted, thumbnails = len(pending - self._post_ready), len(pending & self._post_ready)
        # Each build stops (its OCC child is killed, or it stops between its steps) and requeues itself inside its
        # own task, and each thumbnail's render is killed and its ready lease released, all awaited here, so the
        # writes land before the lifespan closes the worker's database. What cannot stop in time is cancelled: a
        # build's lease expires for reclamation, as before; a thumbnail releases as it is cancelled.
        for running in pending:
            if (interrupt := self._interrupts.get(running)) is not None:
                interrupt.set()
        _, pending = await asyncio.wait(pending, timeout=_INTERRUPT_GRACE_SECONDS)
        for running in pending:
            running.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
        self._logger.info("Worker stopped.", event="worker.stopped", interrupted_count=interrupted,
                          thumbnails_interrupted=thumbnails, cancelled_count=len(pending))

    def _live(self) -> set[asyncio.Task[None]]:
        """The claim tasks and the post-ready tasks still running."""
        return {task for task in (*self._active, *self._post_ready) if not task.done()}

    async def run_once(self) -> bool:
        claim = await self._claim_one()
        if claim is None:
            return False
        await self._process_claim(claim)
        await asyncio.gather(*self._post_ready, return_exceptions=True)  # its thumbnail too, when it has one
        return True

    async def _run_loop(self) -> None:
        with operational_context(inherit=False, **self._logger.extra):
            while not self._stop.is_set():
                self._report_alive()
                self._active = {task for task in self._active if not task.done()}
                if len(self._active) >= self._settings.cad_bundle_concurrency_limit:
                    await self._idle(min(1.0, self._settings.assembly_worker_poll_seconds))
                    continue
                if self._claims_paused:  # ECS is stopping this task: claim nothing more
                    await self._idle(self._settings.assembly_worker_poll_seconds)
                    continue
                if self._hooks is not None and (pause := self._hooks.claim_pause()) > 0:
                    await self._idle(pause)  # protection refused, or the 15-minute break
                    continue
                try:
                    claim = await self._claim_one()
                except asyncio.CancelledError:
                    raise
                except (RuntimeDatabaseError, Exception) as error:  # noqa: BLE001
                    self._claim_outage.failed(error)
                    self._claims_failing = True
                    self._notify_retries = 0  # a failing database is never polled faster
                    claim = None
                else:
                    self._claim_outage.recovered()
                    self._claims_failing = False
                if claim is not None:
                    self._notify_retries = 0
                    task = asyncio.create_task(self._process_claim(claim),
                                               name=f"durable-cad-bundle-{str(claim.job_id)[:8]}")
                    self._active.add(task)
                    task.add_done_callback(self._active.discard)
                    task.add_done_callback(partial(observe_task_failure, logger=self._claim_log(claim),
                                                   event="worker.attempt_escaped"))
                    continue
                await self._idle(self._miss_delay())

    def _miss_delay(self) -> float:
        """How long the loop waits after a claim that found nothing: the poll interval, or, for the few claims that
        follow a notify(), _NOTIFY_RETRY_SECONDS (the queued build becomes visible when its request commits)."""
        poll = self._settings.assembly_worker_poll_seconds
        if self._notify_retries > 0:
            self._notify_retries -= 1
            return min(_NOTIFY_RETRY_SECONDS, poll)
        return poll

    async def _idle(self, seconds: float) -> None:
        self._wake.clear()
        try:
            await asyncio.wait_for(self._wake.wait(), timeout=seconds)
        except TimeoutError:
            pass

    def _report_alive(self) -> None:
        """`WorkerAlive` (guard-cad-bundle-rekey-rollouts, design Decision 4): at most once a minute while the claim
        loop runs, busy or idle, and never while its claims fail or are paused (ECS is stopping the task), so it
        means a worker that can claim; the loop ends at stop(), and so do the lines. Its alarm treats missing data
        as breaching, so it fires when no worker claims."""
        if self._claims_failing or self._claims_paused:
            return
        now = self._clock()
        if self._alive_at is not None and now - self._alive_at < _ALIVE_SECONDS:
            return
        self._alive_at = now
        metrics.emit({"WorkerAlive": (1, "Count")})

    async def _watch_task_status(self) -> None:
        """Inside ECS: stop claiming once the task's desired status is not RUNNING (a task never returns
        to RUNNING). The first status and every change are recorded, so the first deploy measures how
        far ahead of SIGTERM the change arrives (design Decision 1). An unreadable status changes nothing."""
        with operational_context(inherit=False, **self._logger.extra):
            started = monotonic()
            last: tuple[str | None, str | None] | None = None
            while True:
                try:
                    task = await asyncio.to_thread(ecs_metadata.read_task_metadata)
                except Exception:  # noqa: BLE001 - an unreadable status never stops claiming
                    task = None
                if task is not None:
                    status = (task.desired_status, task.known_status)
                    if last is None:
                        self._launch_type = task.launch_type
                        self._logger.info("Task status read.", event="worker.task_status",
                                          desired_status=task.desired_status, known_status=task.known_status,
                                          launch_type=task.launch_type, availability_zone=task.availability_zone,
                                          limit_cpu=task.limit_cpu, limit_memory_mb=task.limit_memory_mb)
                    elif status != last:
                        self._logger.info("Task status changed.", event="worker.task_status_changed",
                                          desired_status=task.desired_status, known_status=task.known_status,
                                          seconds_since_start=round(monotonic() - started, 3))
                    last = status
                    if task.desired_status and task.desired_status != "RUNNING" and not self._claims_paused:
                        self._claims_paused = True
                        self._logger.info("Claims paused: the task is stopping.", event="worker.claims_paused",
                                          desired_status=task.desired_status)
                await asyncio.sleep(_TASK_STATUS_POLL_SECONDS)

    async def _claim_one(self) -> CadBundleClaim | None:
        lease_token = uuid4()
        generation = uuid4()
        async with self._database.session() as session:
            async with session.begin():
                row = (await session.execute(_CLAIM, {
                    "worker_id": self._worker_id,
                    "lease_token": str(lease_token),
                    "generation": str(generation),
                    "lease_seconds": self._settings.assembly_worker_lease_seconds,
                    "max_defer_seconds": min(86400, max(0, int(self._settings.cad_bundle_max_defer_seconds))),
                })).mappings().one_or_none()
        if self._hooks is not None:
            self._hooks.database_ok()
        return claimed_from_row(row, lease_token, generation) if row is not None else None

    async def _process_claim(self, claim: CadBundleClaim) -> None:
        with operational_context(inherit=False, **self._claim_log(claim).extra):
            job_log = self._claim_log(claim)
            started = monotonic()
            interrupt = threading.Event()
            current = asyncio.current_task()
            if current is not None:
                self._interrupts[current] = interrupt
            hooks, building = self._hooks, False
            try:
                context = await self._claim_context(claim)
                box, skipped = self._live_box(claim, context)
                job_log.info("CAD bundle attempt started.", event="worker.attempt_started", work_kind=claim.work_kind,
                             claim_wait_ms=(round(context.claim_wait_seconds * 1000)
                                            if context.claim_wait_seconds is not None else None),
                             interrupted_requeues=context.interrupted_requeues,
                             view_first=box is not None, view_first_reason=skipped)
                if already_current(claim, context.served, self._basis_provider()):
                    await self._complete_noop(claim, context, started)
                    return
                if hooks is not None:  # the conversion runner: protection before the build
                    if not await hooks.before_build(claim):
                        await self._release_unprotected(claim, context, started)
                        return
                    building = True
                heartbeat = asyncio.create_task(self._lease_keeper(claim, box, started))
                heartbeat.add_done_callback(partial(observe_task_failure, logger=job_log,
                                                    event="worker.heartbeat_failed"))
                outcome: CadBundleOutcome | None = None
                try:
                    if claim.attempt > self._settings.cad_bundle_max_attempts:
                        outcome = CadBundleOutcome.failed(
                            ErrorCode.JOB_INTERRUPTED,
                            "The CAD bundle build was interrupted after its final allowed attempt.",
                            work_kind=claim.work_kind)
                    elif box is not None:
                        outcome = await self._execution.build(claim, interrupt=interrupt, live=box)
                    else:
                        outcome = await self._execution.build(claim, interrupt=interrupt)
                except asyncio.CancelledError:
                    job_log.info("CAD bundle attempt interrupted.", event="worker.attempt_interrupted")
                    heartbeat.cancel()
                    raise
                except Exception as error:  # noqa: BLE001 - the worker persists a safe result
                    job_log.error("CAD bundle attempt failed unexpectedly.", event="worker.attempt_failed",
                                  error=error)
                    outcome = CadBundleOutcome.failed(ErrorCode.CAD_BUNDLE_BUILD_FAILED,
                                                      "CAD bundle build failed unexpectedly.", retryable=True,
                                                      work_kind=claim.work_kind)
                # publish-cad-view-before-index (design Decision 10), the one clean-up rule: whatever ended the
                # attempt, an outcome that names no prefix takes the box's, so `_finish` removes the view object
                # the attempt stored unless its bundle becomes the served one.
                if box is not None and outcome.uploaded_prefix is None:
                    outcome.uploaded_prefix = box.prefix
                # Stop renewing, and publishing, before the outcome's own write releases the lease: a renewal or
                # a live write landing after that write would read as a lost lease (`worker.heartbeat_rejected`,
                # the CadLeaseLost alarm). The last renewal left at least 35 s of the 45 s lease for the fenced
                # write.
                heartbeat.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):  # a failure is already observed
                    await heartbeat
                if box is not None:
                    self._record_view(claim, outcome, box)
                handed_off = False
                try:
                    if await self._finish(claim, outcome, round((monotonic() - started) * 1000), context=context):
                        # Step 1 was accepted: the thumbnail follows off this claim slot, which owns the work
                        # directory from here (design Decision 5).
                        handed_off = True
                        await self._hand_off(claim, outcome)
                finally:
                    if not handed_off and outcome.work_dir is not None:
                        await asyncio.to_thread(self._execution.remove_work, outcome)
            finally:
                if building and hooks is not None:
                    await hooks.after_build(claim)
                if current is not None:
                    self._interrupts.pop(current, None)

    def _live_box(self, claim: CadBundleClaim, context: ClaimContext) -> tuple[LiveBox | None, str | None]:
        """The skip rule (publish-cad-view-before-index, design Decision 9): the claim's box, or None with the
        reason nothing is published early. A box is made only when all hold: the switch is on
        (`CAD_BUNDLE_VIEW_FIRST_ENABLED`); the post-claim read succeeded, so the worker can tell a first import from
        a rebuild (`unknown` otherwise); and the row serves no bundle, by the read's own rule (`served` otherwise:
        the read would hide such a view anyway). Without a box there is no view file, no poll and no live write."""
        if not getattr(self._settings, "cad_bundle_view_first_enabled", False):
            return None, "disabled"
        if context.served is None:
            return None, "unknown"
        if _serves_bundle(context.served, self._basis_provider()):
            return None, "served"
        return LiveBox(claim.generation), None

    def _record_view(self, claim: CadBundleClaim, outcome: CadBundleOutcome, box: LiveBox) -> None:
        """Once the keeper has stopped (design Decisions 7 and 12): what the attempt published, for its receipt, and,
        for a ready build whose view this worker published and whose converter gave a flag, whether that view was the
        final drawing, in the row's `counts`. Otherwise nothing is stored, the read answers null and a client loads
        the bundle in full."""
        if not box.published:
            return
        outcome.metrics["viewPublishedMs"] = box.published_ms
        outcome.metrics["liveWrites"] = box.writes
        flag = outcome.view_equals_final
        if (outcome.status == CadBundleStatus.READY and not outcome.noop and not outcome.metrics.get("reuse")
                and isinstance(flag, bool)):
            outcome.counts = {**(outcome.counts or {}), "viewEqualsFinal": flag}
            if not flag:
                self._claim_log(claim).warning("The published CAD bundle view was not the final drawing.",
                                               event="cad_bundle.view_not_final", bundle_digest=outcome.bundle_digest)

    async def _release_unprotected(self, claim: CadBundleClaim, context: ClaimContext, started: float) -> None:
        """Protection was refused (run-cad-conversion-service, design Decision 4): a build never runs unprotected
        on a service task, so the claim goes back to the queue at once through the interrupted requeue, its attempt
        refunded and its refund counter unchanged (an unknown one written as exhausted, as `_finish` reads it): the
        job is not charged. The hooks pause claiming meanwhile."""
        count = context.interrupted_requeues
        if count is None:
            count = self._settings.cad_bundle_max_interrupt_refunds
        outcome = replace(CadBundleOutcome.interrupted(work_kind=claim.work_kind),
                          error_message="The CAD bundle build was released: its task could not be protected.")
        duration_ms = round((monotonic() - started) * 1000)
        receipt = build_receipt(claim, outcome, duration_ms, interrupted_requeues=count,
                                launch_type=self._launch_type, cpu=host_identity.cpu_identity(),
                                converter_provenance=converter_provenance())
        accepted = await self._requeue_interrupted(claim, outcome, receipt, refund=True)
        self._claim_log(claim).log(
            logging.INFO if accepted else logging.WARNING, "CAD bundle claim released.",
            event="cad_bundle.claim_released", reason="protection", outcome="released" if accepted else "rejected",
            duration_ms=duration_ms, interrupted_requeues=count)

    async def _claim_context(self, claim: CadBundleClaim) -> ClaimContext:
        """The post-claim read: the claim wait (published as `ClaimWaitSeconds`, also by `JobKind`), the refund
        counter and the bundle the row serves (the no-op guard's input). When it fails the attempt still runs
        and builds, with the counter unknown, so it is never refunded."""
        try:
            async with self._database.session() as session:
                async with session.begin():
                    await self._apply_context(session, claim, "inspect")
                    row = (await session.execute(_CLAIM_CONTEXT, self._parameters(claim))).mappings().one_or_none()
            if row is None:
                raise LookupError("The claimed CAD bundle row is not under this worker's lease.")
            wait, count = float(row["claim_wait_seconds"]), int(row["interrupted_requeues"])
            raw_age = row.get("first_claim_age_seconds")
            age = max(0.0, float(raw_age)) if raw_age is not None else None
            served = {name: row.get(name) for name in ("bundle_digest", "digest_inputs", "display_path",
                                                       "retained_path", "thumbnail_path")}
            try:  # an unreadable requester is only unknown (`kyumi-system`); the rest of the context stands
                raw_requester = row.get("requested_by_user_id")
                requester = UUID(str(raw_requester)) if raw_requester else None
            except ValueError:
                requester = None
        except Exception as error:  # noqa: BLE001 - the attempt runs without the context
            self._claim_log(claim).warning("CAD bundle claim context could not be read.",
                                           event="worker.claim_context_failed", error=error)
            return ClaimContext()
        metrics.emit({"ClaimWaitSeconds": (round(wait, 3), "Seconds")},
                     properties={"jobId": str(claim.job_id), "JobKind": job_kind(served, self._basis_provider())},
                     extra_dimension_sets=[["Service", "JobKind"]])
        return ClaimContext(claim_wait_seconds=wait, interrupted_requeues=count, served=served,
                            requested_by_user_id=requester, first_claim_age_seconds=age)

    async def _complete_noop(self, claim: CadBundleClaim, context: ClaimContext, started: float) -> None:
        """Complete a claim whose row already serves this worker's output (guard-cad-bundle-rekey-rollouts, design
        Decision 1): no download, conversion or storage call; the row is ready again with the same digest,
        contract and objects, its generation put back to the served objects', a `noop` receipt and its revision
        bumped. An accepted no-op finishes a project import like a completion; a fenced-out one is `rejected`."""
        served = context.served or {}
        inputs = _served_inputs(served)
        outcome = CadBundleOutcome.unchanged(
            bundle_digest=served.get("bundle_digest"), work_kind=claim.work_kind,
            converter_version=inputs.get("converterVersion") if isinstance(inputs, Mapping) else None)
        duration_ms = round((monotonic() - started) * 1000)
        # The served objects' generation (the guard checked it parses): the row keeps it, and so does the receipt,
        # never the one the claim stamped, which names no objects.
        generation = generation_of(served.get("retained_path"))
        receipt = build_receipt(replace(claim, generation=generation), outcome, duration_ms,
                                interrupted_requeues=context.interrupted_requeues, launch_type=self._launch_type,
                                cpu=host_identity.cpu_identity(), converter_provenance=converter_provenance())
        accepted = await self._write(claim, "complete", _COMPLETE_NOOP, {
            "generation": str(generation),
            "terminal_receipt": _json(receipt),
        }, transition="completed")
        if accepted:
            await self._finish_project_import(claim)
        self._claim_log(claim).log(
            logging.INFO if accepted else logging.WARNING, "CAD bundle attempt finished.",
            event="cad_bundle.build_finished", outcome="noop" if accepted else "rejected", work_kind=claim.work_kind,
            status=str(outcome.status), duration_ms=duration_ms, bundle_digest=outcome.bundle_digest,
            converter_version=outcome.converter_version)

    async def _finish(self, claim: CadBundleClaim, outcome: CadBundleOutcome, duration_ms: int, *,
                      context: ClaimContext | None = None) -> bool:
        """Persist the attempt's outcome. True when it was step 1 of a two-step completion and was accepted: the
        bundle is ready and keeps this worker's lease for its thumbnail (move-cad-bundle-tail-off-critical-path)."""
        job_log = self._claim_log(claim)
        context = context or ClaimContext()
        # A reused bundle's copy (about a second) is published as CopySeconds, so BuildSeconds stays the
        # conversion time (reuse-identical-cad-bundles).
        timing = "CopySeconds" if outcome.metrics.get("reuse") else "BuildSeconds"
        # publish-cad-view-before-index (design Decision 12): `ViewSeconds` for an attempt that published its view;
        # `ViewNotFinal`, 0 or 1, for a ready build that published one (the 0 gives the rate its denominator).
        published_ms = outcome.metrics.get("viewPublishedMs")
        view_equals_final = (outcome.counts or {}).get("viewEqualsFinal") if published_ms is not None else None
        metrics.emit({timing: (round(duration_ms / 1000, 3), "Seconds"),
                      "PeakRssMb": (outcome.metrics.get("peakRssMb"), "Megabytes"),
                      "ChildMaxRssMb": (outcome.metrics.get("childMaxRssMb"), "Megabytes"),
                      "ViewSeconds": (round(published_ms / 1000, 3) if published_ms is not None else None, "Seconds"),
                      "ViewNotFinal": (int(not view_equals_final) if isinstance(view_equals_final, bool) else None,
                                       "Count")},
                     properties={"jobId": str(claim.job_id)})
        retryable = outcome.status == CadBundleStatus.FAILED and outcome.retryable
        # A Storage outage spends no attempt while the build is young (`storage_refund_allowed`), so it is retried
        # on its last attempt too.
        storage_refund = retryable and storage_refund_allowed(outcome.error_code, context.first_claim_age_seconds,
                                                              duration_ms)
        retry = retryable and (storage_refund or claim.attempt < self._settings.cad_bundle_max_attempts)
        count = context.interrupted_requeues
        refunded: bool | None = True if storage_refund else None
        if outcome.is_interrupted:
            # An unknown counter counts as exhausted: no refund, so a loop is impossible.
            refunded = count is not None and refund_allowed(count, self._settings.cad_bundle_max_interrupt_refunds)
            if count is None:
                count = self._settings.cad_bundle_max_interrupt_refunds
            count += 1
        receipt = build_receipt(claim, outcome, duration_ms, interrupted_requeues=count,
                                launch_type=self._launch_type, cpu=host_identity.cpu_identity(),
                                converter_provenance=converter_provenance())
        if outcome.is_interrupted:
            accepted = await self._requeue_interrupted(claim, outcome, receipt, refund=bool(refunded))
            transition = "interrupted"
        elif outcome.status == CadBundleStatus.READY:
            # A fresh build renders its thumbnail after ready (step 1 keeps the lease); a copy brings its own.
            accepted = await self._complete_ready(claim, outcome, receipt, keep_lease=outcome.work_dir is not None)
            transition = "completed"
            if accepted:
                await self._finish_project_import(claim)
        elif retry:
            accepted = await self._requeue(claim, outcome, refund=storage_refund)
            transition = "retry"
        else:
            accepted = await self._fail(claim, outcome, receipt)
            transition = "failed"
        if (accepted and transition in ("completed", "failed")
                and outcome.status != CadBundleStatus.SKIPPED_UNSUPPORTED):
            self._report_import_finished(claim, outcome, duration_ms, context)
        removed = 0
        if outcome.uploaded_prefix:
            if accepted and outcome.status == CadBundleStatus.READY:
                with contextlib.suppress(Exception):
                    removed = await asyncio.to_thread(self._execution.supersede, claim, outcome.uploaded_prefix)
            else:
                # A stale completion or a failed attempt (e.g. an upload that broke mid-way): this
                # attempt's own generation prefix is nobody's. Never supersede here, or a failed
                # rebuild would delete the bundle the read still serves.
                await asyncio.to_thread(self._execution.discard, outcome.uploaded_prefix)
        post_ready = accepted and outcome.status == CadBundleStatus.READY and outcome.work_dir is not None
        job_log.log(
            logging.INFO if accepted and outcome.status == CadBundleStatus.READY else logging.WARNING,
            "CAD bundle attempt finished.",
            event="cad_bundle.build_finished",
            outcome="rejected" if not accepted else transition,
            work_kind=outcome.work_kind,
            status=str(outcome.status),
            error_code=outcome.error_code,
            duration_ms=duration_ms,
            bundle_digest=outcome.bundle_digest,
            peak_rss_mb=outcome.metrics.get("peakRssMb"),
            child_max_rss_mb=outcome.metrics.get("childMaxRssMb"),
            display_bytes=outcome.sizes.get(DISPLAY_OBJECT),
            converter_version=outcome.converter_version,
            superseded_objects=removed,
            interrupted_requeues=count,
            refunded=refunded,
            post_ready=post_ready,
            view_published_ms=published_ms,
            live_writes=outcome.metrics.get("liveWrites"),
            view_equals_final=view_equals_final,
        )
        # An interrupted build is never a retry: the worker that requeued it is stopping and does not wake itself.
        if retry and accepted:
            self.notify()
        return post_ready

    def _report_import_finished(self, claim: CadBundleClaim, outcome: CadBundleOutcome, duration_ms: int,
                                context: ClaimContext) -> None:
        """`cad_import_finished` (refine-product-analytics D11): once per final outcome, ready or failed, after this
        worker's write of it was accepted; never for a retry, an interrupted requeue, a fenced write, a file skipped as
        unsupported or a no-op. A direct capture, not a deferred one: the worker's own committed write is the commit
        it follows. Attributed to who asked for the build, else `kyumi-system`; only the fixed error code, never the
        message. Analytics never fails the worker."""
        if claim.project_id is None:  # only project STEP files are queued
            return
        ready = outcome.status == CadBundleStatus.READY
        try:
            get_product_analytics().capture(CadImportFinished(
                org_id=claim.organization_id,
                actor_user_id=context.requested_by_user_id,
                project_id=claim.project_id,
                file_version_id=claim.file_version_id,
                outcome="ready" if ready else "failed",
                # When the post-claim read failed, `served` is None and a rebuild reports `first`, as the
                # `ClaimWaitSeconds` metric's `JobKind` would.
                job_kind="rebuild" if job_kind(context.served, self._basis_provider()) == "rebuild" else "first",
                file_type=file_type_label(claim.storage_path),
                seconds=duration_ms // 1000,
                wait_seconds=int(context.claim_wait_seconds) if context.claim_wait_seconds is not None else None,
                attempt=claim.attempt,
                error_code=None if ready else error_code_label(outcome.error_code),
            ))
        except Exception as error:  # noqa: BLE001 - the outcome is written; analytics never fails the worker
            self._claim_log(claim).warning("Product event was not sent.", event="product_analytics.send_failed",
                                           error=error)

    async def _complete_ready(self, claim: CadBundleClaim, outcome: CadBundleOutcome,
                              receipt: Mapping[str, Any], *, keep_lease: bool = False) -> bool:
        """Ready with the bundle's columns. In one statement that releases the lease (a copy, which brings its
        thumbnail), or, with `keep_lease`, as step 1 of the two-step completion: no thumbnail yet, the lease kept
        and extended once (design Decision 4)."""
        paths, sizes = outcome.paths, outcome.sizes
        parameters = {
            "bundle_digest": outcome.bundle_digest,
            "digest_inputs": _json(outcome.digest_inputs),
            "generation": str(outcome.generation or claim.generation),
            "display_path": paths.get(DISPLAY_OBJECT),
            "display_bytes": sizes.get(DISPLAY_OBJECT),
            "retained_path": paths.get(RETAINED_OBJECT),
            "retained_bytes": sizes.get(RETAINED_OBJECT),
            "thumbnail_path": paths.get(THUMBNAIL_OBJECT),
            "thumbnail_bytes": sizes.get(THUMBNAIL_OBJECT),
            "source_units": outcome.source_units,
            "author_system": outcome.author_system,
            "converter_version": outcome.converter_version,
            "counts": _json(outcome.counts),
            "kernel": _json(outcome.kernel),
        }
        if keep_lease:
            del parameters["thumbnail_path"], parameters["thumbnail_bytes"]
            parameters["ready_lease_seconds"] = ready_lease_seconds(self._settings)
        return await self._write(claim, "complete", _COMPLETE_READY if keep_lease else _COMPLETE_BUILD,
                                 {**parameters, "terminal_receipt": _json(receipt)}, transition="completed")

    # -- after ready: the thumbnail (move-cad-bundle-tail-off-critical-path, design Decisions 4-7) ----------------

    async def _hand_off(self, claim: CadBundleClaim, outcome: CadBundleOutcome) -> None:
        """After an accepted step 1: the thumbnail renders in a post-ready task outside the claim slots. While
        every post-ready slot is busy, this claim task waits for one and keeps its claim slot; once stop()'s
        drain window has passed, it releases the lease at once, without a thumbnail."""
        handed_at = monotonic()
        try:
            while self._post_ready_open and len(self._post_ready) >= self._settings.cad_bundle_concurrency_limit:
                self._post_ready_changed.clear()
                await self._post_ready_changed.wait()
        except asyncio.CancelledError:
            await self._skip_thumbnail(claim, outcome, "shutdown", handed_at)
            await asyncio.to_thread(self._execution.remove_work, outcome)
            raise
        if not self._post_ready_open:
            await self._skip_thumbnail(claim, outcome, "shutdown", handed_at)
            await asyncio.to_thread(self._execution.remove_work, outcome)
            return
        interrupt = threading.Event()
        task = asyncio.create_task(self._post_ready_phase(claim, outcome, interrupt, handed_at),
                                   name=f"cad-bundle-thumbnail-{str(claim.job_id)[:8]}")
        self._post_ready.add(task)
        self._interrupts[task] = interrupt
        task.add_done_callback(self._post_ready_ended)
        task.add_done_callback(partial(observe_task_failure, logger=self._claim_log(claim),
                                       event="worker.thumbnail_escaped"))

    def _post_ready_ended(self, task: asyncio.Task[None]) -> None:
        self._post_ready.discard(task)
        self._interrupts.pop(task, None)
        self._post_ready_changed.set()

    async def _post_ready_phase(self, claim: CadBundleClaim, outcome: CadBundleOutcome,
                                interrupt: threading.Event, handed_at: float) -> None:
        """Steps 2 and 3: the thumbnail rendered in its own process and stored, then attached under the ready
        fence, which releases the lease (`revision` moves again). A render that fails or passes its deadline, a
        shutdown, a failed upload and a fence-out each leave the bundle ready without it, counted by reason; a
        ready row is never requeued. The work directory goes at the end."""
        job_log = self._claim_log(claim)
        try:
            try:
                path, size = await asyncio.to_thread(self._execution.store_thumbnail, claim, outcome, interrupt)
            except ThumbnailSkipped as skipped:
                await self._skip_thumbnail(claim, outcome, skipped.reason, handed_at, error_code=skipped.code)
                return
            attached = await self._write(claim, "thumbnail", _ATTACH_THUMBNAIL,
                                         {"thumbnail_path": path, "thumbnail_bytes": size}, transition="thumbnail")
            if attached:
                job_log.info("CAD bundle thumbnail attached.", event="cad_bundle.thumbnail_finished",
                             bundle_digest=outcome.bundle_digest, bytes=size,
                             duration_ms=round((monotonic() - handed_at) * 1000))
                return
            # Requeued, rebuilt or deleted meanwhile, or the lease ran out: only this picture goes. Never the
            # attempt's prefix (its display and pack may be served) and never a supersede (other objects).
            with contextlib.suppress(Exception):
                await asyncio.to_thread(self._execution.remove_object, path)
            self._log_skipped(claim, outcome, "fenced", handed_at)
        except asyncio.CancelledError:
            await self._skip_thumbnail(claim, outcome, "shutdown", handed_at)
            raise
        except Exception as error:  # noqa: BLE001 - step 3 broke: the ready lease runs out on its own
            self._log_skipped(claim, outcome, "error", handed_at, error=error)
        finally:
            await asyncio.to_thread(self._execution.remove_work, outcome)

    async def _skip_thumbnail(self, claim: CadBundleClaim, outcome: CadBundleOutcome, reason: str,
                              handed_at: float, **fields: Any) -> None:
        """The ready phase ends without a thumbnail: the lease released under the ready fence (a failure leaves it
        to run out; nothing claims a ready row), and the skip counted."""
        with contextlib.suppress(Exception):
            await self._write(claim, "release", _RELEASE_READY, {}, transition="thumbnail_skipped")
        self._log_skipped(claim, outcome, reason, handed_at, **fields)

    def _log_skipped(self, claim: CadBundleClaim, outcome: CadBundleOutcome, reason: str, handed_at: float,
                     **fields: Any) -> None:
        """`cad_bundle.thumbnail_skipped` (decision 17): one record per ready bundle left without its thumbnail,
        with the reason (`shutdown`, `timeout`, `error` or `fenced`)."""
        self._claim_log(claim).warning("CAD bundle thumbnail skipped.", event="cad_bundle.thumbnail_skipped",
                                       reason=reason, bundle_digest=outcome.bundle_digest,
                                       duration_ms=round((monotonic() - handed_at) * 1000), **fields)

    async def _finish_project_import(self, claim: CadBundleClaim, at: str = "ready") -> None:
        """After an accepted completion (`at` "ready"): a project still importing whose master's model this
        version is becomes active (CC50). A failure here never undoes the completion; the
        sweep holds a project with a bundle in progress, and the next enqueue retries.

        Also after the first published view (`at` "view"; publish-cad-view-before-index, design Decision 8), from
        the lease keeper: the same call and the same handling, so the project leaves `creating` while the build
        still indexes. The call at ready stays as the fallback and is otherwise a no-op."""
        job_log = self._claim_log(claim)
        try:
            async with self._database.session() as session:
                async with session.begin():
                    finished = bool((await session.execute(
                        _FINISH_PROJECT_IMPORT, {"file_version_id": str(claim.file_version_id)}
                    )).scalar_one())
        except Exception as error:  # noqa: BLE001 - the completion stands; the import is retried
            job_log.warning("Project import could not be finished.", event="worker.import_finish_failed",
                            error=error)
            return
        if finished:
            job_log.info("Project import finished.", event="worker.import_finished", at=at)

    async def _fail(self, claim: CadBundleClaim, outcome: CadBundleOutcome, receipt: Mapping[str, Any]) -> bool:
        status = (CadBundleStatus.SKIPPED_UNSUPPORTED if outcome.status == CadBundleStatus.SKIPPED_UNSUPPORTED
                  else CadBundleStatus.FAILED)
        return await self._write(claim, "fail", _FAIL, {
            "status": str(status),
            "error_code": outcome.error_code,
            "error_message": _safe_message(outcome.error_message),
            "terminal_receipt": _json(receipt),
        }, transition="failed")

    async def _requeue(self, claim: CadBundleClaim, outcome: CadBundleOutcome, *, refund: bool = False) -> bool:
        return await self._write(claim, "retry", _REQUEUE, {
            "backoff_seconds": retry_backoff_seconds(outcome.error_code, claim.attempt),
            "refund": refund,
            "error_code": outcome.error_code,
            "error_message": _safe_message(outcome.error_message),
        }, transition="retry")

    async def _requeue_interrupted(self, claim: CadBundleClaim, outcome: CadBundleOutcome,
                                   receipt: Mapping[str, Any], *, refund: bool) -> bool:
        return await self._write(claim, "retry", _REQUEUE_INTERRUPTED, {
            "refund": refund,
            "error_code": outcome.error_code,
            "error_message": _safe_message(outcome.error_message),
            "terminal_receipt": _json(receipt),
        }, transition="interrupted")

    async def _write(self, claim: CadBundleClaim, operation: str, statement: Any,
                     parameters: Mapping[str, Any], *, transition: str) -> bool:
        with observe_persistence(self._claim_log(claim), transition=transition):
            async with self._database.session() as session:
                async with session.begin():
                    await self._apply_context(session, claim, operation)
                    result = await session.execute(statement, {**self._parameters(claim), **parameters})
                    return result.rowcount == 1

    async def _lease_keeper(self, claim: CadBundleClaim, box: LiveBox | None = None,
                            started: float | None = None) -> None:
        """The claim's one keeper, in place of the heartbeat loop (publish-cad-view-before-index, design Decision 4).
        With a box it wakes every 0.25 s (or the heartbeat interval, if shorter) and issues at most one statement per
        wake, so a claim never holds two connections:

        - a renewal, once a heartbeat interval has passed since the last one was tried. One that fails (a database
          or connection error) is recorded as an outage and tried again an interval later (drain-cad-worker-on-
          shutdown, design Decision 4). After each accepted renewal the hooks' liveness touch follows, as before: at
          concurrency 1 it is the conversion service's only one during a build;
        - else, once, after the first accepted live write, the project-import finish (design Decision 8);
        - else a live write of what the box has due: the view as soon as it is stored, then progress at most once a
          second and only on a change (`LiveBox.due`). A database error on it is recorded (phase `live`), skipped and
          tried again at the next tick; it never fails, delays or requeues the build.

        A statement of either kind that matches no row means the lease is gone: `worker.heartbeat_rejected` once,
        with `statement` `heartbeat` or `live`, and the keeper ends. Without a box (design Decision 9) nothing is
        published: it sleeps a whole heartbeat interval and renews on every wake, which is the heartbeat loop it
        replaced. `started` is the attempt's start, the origin of `viewPublishedMs`."""
        job_log = self._claim_log(claim)
        interval = float(self._settings.assembly_worker_heartbeat_seconds)
        tick = interval if box is None else min(_KEEPER_TICK_SECONDS, interval)
        renewals = OutageObservation(job_log, phase="heartbeat")
        live_writes = OutageObservation(job_log, phase="live")
        renewal_tried = monotonic()  # the claim stamped the lease: the first renewal is due an interval from now
        finish_import = False
        while True:
            await asyncio.sleep(tick)
            now = monotonic()
            if box is None or now - renewal_tried >= interval:
                renewal_tried = now
                try:
                    async with self._database.session() as session:
                        async with session.begin():
                            await self._apply_context(session, claim, "heartbeat")
                            result = await session.execute(_HEARTBEAT, {
                                **self._parameters(claim),
                                "lease_seconds": self._settings.assembly_worker_lease_seconds,
                            })
                except Exception as error:  # noqa: BLE001 - tried again an interval later (never a cancellation)
                    renewals.failed(error)
                    continue
                renewals.recovered()
                if result.rowcount != 1:
                    job_log.warning("Heartbeat rejected: lease no longer owned.", event="worker.heartbeat_rejected",
                                    statement="heartbeat")
                    return
                if self._hooks is not None:
                    self._hooks.database_ok()
                continue
            if finish_import:
                finish_import = False
                await self._finish_project_import(claim, at="view")
                continue
            record = box.due(now)
            if record is None:
                continue
            try:
                accepted = await self._live_write(claim, record)
            except Exception as error:  # noqa: BLE001 - skipped; the next tick tries again (never a cancellation)
                live_writes.failed(error)
                continue
            live_writes.recovered()
            if not accepted:
                job_log.warning("Live write rejected: lease no longer owned.", event="worker.heartbeat_rejected",
                                statement="live")
                return
            written = monotonic()
            published_ms = round((written - started) * 1000) if started is not None else None
            if box.accepted(record, written, published_ms):
                # The view is published: waiting reads answer now, and the project may leave `creating`.
                finish_import = True
                job_log.info("CAD bundle view published.", event="cad_bundle.view_published",
                             bundle_digest=record["view"]["bundleId"], bytes=record["view"]["bytes"],
                             view_published_ms=published_ms)
            else:
                job_log.debug("CAD bundle live state written.", event="cad_bundle.live_written",
                              live_writes=box.writes)

    async def _live_write(self, claim: CadBundleClaim, record: Mapping[str, Any]) -> bool:
        """One live write, in its own session and transaction, like a renewal (never through `_write`, whose failure
        log is an outcome's). The worker lease context comes first, with the operation `heartbeat`: the update
        policy reads its worker, organisation, job and lease token, and without it the statement would match no row
        and read as a lost lease. True when it matched the claimed row under its live lease."""
        async with self._database.session() as session:
            async with session.begin():
                await self._apply_context(session, claim, "heartbeat")
                result = await session.execute(_LIVE_WRITE, {**self._parameters(claim), "live": encode_live(record)})
        return result.rowcount == 1

    async def _apply_context(self, session: Any, claim: CadBundleClaim, operation: str) -> None:
        await apply_worker_lease_context(
            session,
            WorkerLeaseContext(
                worker_kind="assembly_worker",
                worker_id=self._worker_id,
                organization_id=claim.organization_id,
                project_id=claim.project_id,
                file_version_id=claim.file_version_id,
                job_id=str(claim.job_id),
                lease_token=claim.lease_token,
            ),
            operation=operation,
        )

    def _parameters(self, claim: CadBundleClaim) -> dict[str, str]:
        return {
            "worker_id": self._worker_id,
            "job_id": str(claim.job_id),
            "file_version_id": str(claim.file_version_id),
            "lease_token": str(claim.lease_token),
        }


def claimed_from_row(row: Mapping[str, Any], lease_token: UUID, generation: UUID) -> CadBundleClaim:
    manifest = row["input_manifest"]
    if isinstance(manifest, str):
        manifest = json.loads(manifest)
    if not isinstance(manifest, Mapping):
        raise ValueError("CAD bundle claim is missing its immutable input manifest.")
    source = manifest.get("source_object")
    if not isinstance(source, Mapping) or source.get("bucket") != "drawings":
        raise ValueError("CAD bundle claim source object is invalid.")
    storage_path = source.get("path")
    if not isinstance(storage_path, str) or not storage_path:
        raise ValueError("CAD bundle claim source path is invalid.")
    return CadBundleClaim(
        organization_id=UUID(str(row["org_id"])),
        project_id=UUID(str(row["project_id"])) if row.get("project_id") else None,
        job_id=UUID(str(row.get("job_id", row.get("id")))),
        file_version_id=UUID(str(row["file_version_id"])),
        work_kind=str(row.get("work_kind") or "build"),
        storage_path=storage_path,
        input_manifest=manifest,
        operation_id=UUID(str(row["operation_id"])),
        attempt=int(row.get("attempt", row.get("attempt_count"))),
        lease_token=lease_token,
        generation=generation,
    )


def _start_record() -> dict[str, Any]:
    """`worker.started`'s fields (design Decision 5): the host (the full CPU flag list, nproc, the cgroup limits,
    numpy's SIMD features, zlib, the kernel) and, when the converter reports them, its provenance and native
    environment. Diagnostic only; reading them never stops the worker from starting."""
    try:
        record: dict[str, Any] = dict(host_identity.start_fields())
        provenance = converter_provenance()
        if provenance is not None:
            record["converter_implementation_hash"] = provenance["implementationHash"]
            record["converter_environment_fingerprint"] = provenance["environmentFingerprint"]
        environment = converter_environment()
        if environment is not None:
            record.update(host_identity.split_field(
                "converter_environment", json.dumps(environment, sort_keys=True, separators=(",", ":"))))
        return record
    except Exception:  # noqa: BLE001
        return {}


def _json(value: Any) -> str | None:
    return None if value is None else json.dumps(value, separators=(",", ":"), allow_nan=False)


def _safe_message(message: str | None) -> str | None:
    if not message:
        return None
    return message.splitlines()[0][:500]
