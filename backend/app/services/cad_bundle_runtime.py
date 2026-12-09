"""CAD bundle enqueue and the authorized read (add-cad-bundle-foundation).

Labelled import of Evence Wang's cad_bundle_runtime.py (cad-port/implementation, b73ed6b's keep-serving rule
included), cad-lab-port-v2 card 3.2a: the frame-only job and the legacy frame are cut (EK8A); the row's columns
are the lab bundle's (CC18); the staleness basis is the lab contract's (CC19, `cad_bundle.identity`).

- `CadBundleScheduler` queues a build for a project STEP file version (on processing and on a writer's
  read). Every row carries a deterministic operation id, uuid5(CAD_BUNDLE_NAMESPACE, "{fv}:{inputs}:{kind}").
- `CadBundleReadService` serves GET /v1/files/{file_version_id}/cad-bundle with the model-structure read's
  authorization, and queues missing or stale work only for callers who may write the file (3.3b widens this
  to every reader, CC24). The previous bundle stays served through a rebuild and a failed rebuild.
  A read may wait for its row to change (long-poll-cad-bundle-read; the holding is `cad_bundle.read_waits`).
  While a first build runs and has published its view, the read still answers `preparing` and adds the view's link,
  the indexing progress and the file's units (publish-cad-view-before-index; the guard is `cad_bundle.live.live_view`).
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import posixpath
from dataclasses import dataclass, replace
from pathlib import PurePosixPath
from time import monotonic
from typing import Any, Awaitable, Callable, Mapping
from uuid import UUID, uuid5

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core import metrics
from app.core.config import Settings
from app.core.constants import (
    ASSEMBLY_STEP_SUFFIXES,
    CadBundleStatus,
    CadBundleWorkKind,
    ErrorCode,
)
from app.core.observability import OperationalLogger
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError, RuntimeDatabaseErrorCode
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.repositories.files import FileRepository
from app.repositories.organization_project import OrganizationProjectRepository
from app.schemas.cad_bundle import (
    CadBundleUnitsV1,
    CadBundleCapabilitiesV1,
    CadBundleErrorV1,
    CadBundleFileLinkV1,
    CadBundleProgressV1,
    CadBundleReadV1,
    CadBundleRetryV1,
)
from app.services.cad_bundle import identity
from app.services.cad_bundle.execution import view_object_path
from app.services.cad_bundle.live import live_view
from app.services.cad_bundle.read_waits import CadBundleReadWaits, Held, visible_state
from app.services.cad_bundle.reuse import ReuseHint
from app.services.cad_bundle.twin_lookup import find_twin
from app.services.guest_content_scope import require_guest_file_version, scope_file_version_policy
from app.services.content_urls import content_url_ttl, verify_content_url_lifetime
from app.services.processing_runtime import _RESOLVE_SOURCE, ProcessingSource
from app.services.supabase_storage import SupabaseStorageService

logger = OperationalLogger(__name__)

CAD_BUNDLE_NAMESPACE = UUID("6f1d7c2e-4b1a-5e3c-9a0d-2c8b7e5f4a31")
MANIFEST_VERSION = "cad_bundle.input.v1"

_READ_ROW = text(
    """
    select id, status, work_kind, created_at, bundle_digest, digest_inputs, display_path, display_bytes,
           retained_path, retained_bytes, thumbnail_path, thumbnail_bytes, source_units, author_system,
           converter_version, error_code, error_message, counts ->> 'exactDigest' as exact_digest, revision,
           (counts ->> 'deviationBytes')::bigint as deviation_bytes,
           org_id, generation, terminal_receipt -> 'live' as live,
           counts ->> 'viewEqualsFinal' as view_equals_final,
           case when completed_at is not null
                then greatest(0, floor(extract(epoch from clock_timestamp() - completed_at) * 1000))::bigint
           end as ready_age_ms,
           case when status = 'pending' and available_at <= clock_timestamp()
                then extract(epoch from clock_timestamp() - available_at)::float8
           end as pending_age_seconds
    from public.cad_bundles
    where file_version_id = cast(:file_version_id as uuid)
    """
)
_UPSERT = text(
    """
    insert into public.cad_bundles (
      org_id, project_id, file_version_id, status, work_kind, requested_by_user_id,
      operation_id, source_storage_path, input_manifest, input_manifest_hash
    ) values (
      cast(:org_id as uuid), cast(:project_id as uuid), cast(:file_version_id as uuid),
      'pending', :work_kind, cast(:requested_by_user_id as uuid), cast(:operation_id as uuid),
      :source_storage_path, cast(:input_manifest as jsonb), :input_manifest_hash
    )
    on conflict (file_version_id) do update
    set status = 'pending',
        work_kind = excluded.work_kind,
        requested_by_user_id = excluded.requested_by_user_id,
        operation_id = excluded.operation_id,
        source_storage_path = excluded.source_storage_path,
        input_manifest = excluded.input_manifest,
        input_manifest_hash = excluded.input_manifest_hash,
        attempt_count = 0,
        available_at = clock_timestamp() + make_interval(secs => :delay_seconds),
        lease_owner = null,
        lease_token = null,
        lease_expires_at = null,
        heartbeat_at = null,
        error_code = null,
        error_message = null,
        terminal_receipt = null,
        started_at = null,
        completed_at = null,
        revision = public.cad_bundles.revision + 1
    where public.cad_bundles.status not in ('pending', 'running')
    returning id
    """
)

ENDPOINT_STATUSES = ("preparing", "ready", "stale", "failed", "unsupported")

# The lab's measuring operations (kyumi_cad_service app.py `/api/health` capabilities); the read advertises
# them once geometry queries are enabled (3.2b, 6.1).
LAB_OPERATIONS = ("references", "reference_frame", "aggregate_length", "aggregate_area", "inspect_v1",
                  "angle_v1", "properties", "point_reference_v1", "section_profile_v1")


def is_supported_source(source: ProcessingSource) -> bool:
    """Project-owned STEP file versions only (D7, D23)."""
    return (source.project_id is not None and source.quick_review_item_id is None
            and PurePosixPath(source.storage_path).suffix.lower() in ASSEMBLY_STEP_SUFFIXES)


def query_operations(settings: Any) -> list[str]:
    """The measuring operations the read advertises: the lab's nine when queries are enabled, none otherwise."""
    return list(LAB_OPERATIONS) if getattr(settings, "cad_query_enabled", False) else []


def operation_id_for(file_version_id: UUID, inputs_hash: str, work_kind: str) -> UUID:
    return uuid5(CAD_BUNDLE_NAMESPACE, f"{file_version_id}:{inputs_hash}:{work_kind}")


def bundle_manifest(source: ProcessingSource, reuse: ReuseHint | None = None, *,
                    explicit_retry: bool = False) -> tuple[str, str]:
    """The immutable input manifest (and its hash): the source object and, when a twin was found at enqueue,
    the `reuse` hint (reuse-identical-cad-bundles); a user's Retry is marked `explicitRetry`, so the worker
    always converts it (guard-cad-bundle-rekey-rollouts, design Decision 2). Without either the bytes are
    exactly as before."""
    manifest: dict[str, Any] = {
        "manifest_version": MANIFEST_VERSION,
        "organization_id": str(source.org_id),
        "project_id": str(source.project_id) if source.project_id else None,
        "quick_review_item_id": str(source.quick_review_item_id) if source.quick_review_item_id else None,
        "file_id": str(source.file_id),
        "file_version_id": str(source.file_version_id),
        "source_object": {"bucket": "drawings", "path": source.storage_path},
    }
    if reuse is not None:
        manifest["reuse"] = reuse.manifest()
    if explicit_retry:
        manifest["explicitRetry"] = True
    encoded = json.dumps(manifest, sort_keys=True, separators=(",", ":"))
    return encoded, hashlib.sha256(encoded.encode()).hexdigest()


def current_basis() -> dict[str, Any]:
    """The running converter's contract basis (cad_bundle.identity; 3.3a fills it from the lab wheel)."""
    return identity.current_basis()


@dataclass(frozen=True)
class TwinLookup:
    """One enqueue's reuse lookup (reuse-identical-cad-bundles): the twin's hint, or None when no twin
    qualified, and how long the lookup took."""

    hint: ReuseHint | None
    lookup_ms: int


class CadBundleScheduler:
    def __init__(
        self,
        settings: Settings,
        notify_worker: Callable[[], None] | None = None,
        basis_provider: Callable[[], Mapping[str, Any]] = current_basis,
        *,
        files: FileRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
    ) -> None:
        self._settings = settings
        self._notify_worker = notify_worker
        self._basis_provider = basis_provider
        self._files = files or FileRepository()
        self._authorizer = authorizer or TransactionPolicyAuthorizer()

    @property
    def enabled(self) -> bool:
        return bool(self._settings.cad_bundle_enabled)

    def basis(self) -> Mapping[str, Any]:
        return self._basis_provider()

    async def enqueue_for_processing(self, session: AsyncSession, source: ProcessingSource,
                                     *, requested_by: UUID | None,
                                     principal: InteractiveUserPrincipal | None = None) -> bool:
        """Beside every processing enqueue: build when missing, stale or failed, copying an identical
        readable twin when the principal's organisation holds one. The caller has already authorized
        files.write and activated the request executor."""
        if not self.enabled or not is_supported_source(source):
            return False
        row = (await session.execute(_READ_ROW, {"file_version_id": str(source.file_version_id)})
               ).mappings().one_or_none()
        if row is not None:
            status = str(row["status"])
            if status in (CadBundleStatus.PENDING, CadBundleStatus.RUNNING):
                return False
            if status == CadBundleStatus.READY and not identity.is_stale(
                    _json_value(row["digest_inputs"]), self.basis()):
                return False
        lookup = await self.reuse_lookup(session, source, principal)
        return await self.upsert(session, source, work_kind=CadBundleWorkKind.BUILD,
                                 requested_by=requested_by, lookup=lookup, delay_seconds=self.requeue_delay(row))

    def requeue_delay(self, row: Mapping[str, Any] | None) -> int:
        """The seconds before work queued over `row` may be claimed (guard-cad-bundle-rekey-rollouts, design
        Decision 3): CAD_BUNDLE_STALE_REQUEUE_DELAY_SECONDS for the rebuild of a ready record that serves a stale
        bundle of the current schema, which keeps serving meanwhile, so first imports are claimed ahead of a
        re-key's rebuilds; 0 for everything else (no record, a record that serves nothing, a failed build queued
        again, a Retry)."""
        if row is None or str(row["status"]) != CadBundleStatus.READY:
            return 0
        decision = decide(row, supported=True, basis=self.basis())
        if not (decision.links and decision.enqueue):
            return 0
        return int(getattr(self._settings, "cad_bundle_stale_requeue_delay_seconds", 0))

    async def reuse_lookup(self, session: AsyncSession, source: ProcessingSource,
                           principal: InteractiveUserPrincipal | None) -> TwinLookup | None:
        """The twin lookup just before an upsert (reuse-identical-cad-bundles, design Decision 1). None, with no
        query, when reuse is switched off (CAD_BUNDLE_REUSE_ENABLED), the basis is unknown, or there is no
        principal acting in the source's organisation. It runs in a savepoint: a failure is logged, queues a
        plain build and never aborts the enclosing transaction (a project creation's)."""
        if not getattr(self._settings, "cad_bundle_reuse_enabled", False):
            return None
        if principal is None or principal.requested_org_id != source.org_id:
            return None
        basis = self.basis()
        if not basis:
            return None
        started = monotonic()
        hint: ReuseHint | None = None
        try:
            async with session.begin_nested():
                hint = await find_twin(session, organization_id=source.org_id,
                                       file_version_id=source.file_version_id, principal=principal,
                                       basis=basis, files=self._files, authorizer=self._authorizer)
        except Exception as error:  # noqa: BLE001 - a failed lookup queues a plain build
            hint = None
            logger.warning("CAD bundle twin lookup failed.", event="cad_bundle.reuse_lookup_failed",
                           organization_id=str(source.org_id), file_version_id=str(source.file_version_id),
                           error=error)
        return TwinLookup(hint=hint, lookup_ms=round((monotonic() - started) * 1000))

    async def current_row(self, session: AsyncSession, file_version_id: UUID) -> Mapping[str, Any] | None:
        """The file version's bundle row, for the processing enqueue's accepted answer (3.5)."""
        return (await session.execute(_READ_ROW, {"file_version_id": str(file_version_id)})).mappings().one_or_none()

    def job_identity(self, source: ProcessingSource, *, work_kind: str, reuse: ReuseHint | None = None,
                     explicit_retry: bool = False) -> tuple[UUID, str, str]:
        """The deterministic operation id and the immutable input manifest (and its hash) of one job. The
        operation id never hashes the manifest, so a hint or a Retry's mark leaves it unchanged."""
        manifest, manifest_hash = bundle_manifest(source, reuse, explicit_retry=explicit_retry)
        return (operation_id_for(source.file_version_id, identity.basis_hash(self.basis()), work_kind),
                manifest, manifest_hash)

    async def upsert(self, session: AsyncSession, source: ProcessingSource, *, work_kind: str,
                     requested_by: UUID | None, lookup: TwinLookup | None = None, explicit_retry: bool = False,
                     delay_seconds: int = 0) -> bool:
        """Queue one job, claimable `delay_seconds` after now when it replaces a record (`requeue_delay`); a
        pending or running row is left alone. True when a row changed. A user's Retry passes no lookup and
        `explicit_retry`, so it always converts."""
        hint = lookup.hint if lookup is not None else None
        operation_id, manifest, manifest_hash = self.job_identity(source, work_kind=work_kind, reuse=hint,
                                                                  explicit_retry=explicit_retry)
        changed = (await session.execute(_UPSERT, {
            "org_id": str(source.org_id),
            "project_id": str(source.project_id),
            "file_version_id": str(source.file_version_id),
            "work_kind": str(work_kind),
            "requested_by_user_id": str(requested_by) if requested_by else None,
            "operation_id": str(operation_id),
            "source_storage_path": source.storage_path,
            "input_manifest": manifest,
            "input_manifest_hash": manifest_hash,
            "delay_seconds": delay_seconds,
        })).first() is not None
        if changed:
            logger.info("CAD bundle work queued.", event="domain.cad_bundle_queued",
                        organization_id=str(source.org_id), project_id=str(source.project_id),
                        file_version_id=str(source.file_version_id), work_kind=str(work_kind),
                        operation_id=str(operation_id),
                        reuse_twin_file_version_id=str(hint.file_version_id) if hint is not None else None,
                        reuse_lookup_ms=lookup.lookup_ms if lookup is not None else None,
                        available_after_seconds=delay_seconds)
        return changed

    def notify(self) -> None:
        if self._notify_worker is not None:
            self._notify_worker()


@dataclass(frozen=True)
class ReadDecision:
    """What one read answers: `links` means the row's bundle is served (its digest and signed
    link), `enqueue` the work a writer's read queues, `error` the last job's failure."""

    status: str
    links: bool
    enqueue: str | None = None
    error: dict[str, str] | None = None


def _row_error(row: Mapping[str, Any]) -> dict[str, str]:
    return {"code": str(row.get("error_code") or "cad_bundle_build_failed"),
            "message": str(row.get("error_message") or "The CAD bundle could not be built.")}


def decide(row: Mapping[str, Any] | None, *, supported: bool, basis: Mapping[str, Any]) -> ReadDecision:
    """The endpoint status for one row, and the work a writer's read would queue
    (serve-previous-cad-bundles, design Decision 1).

    A completed bundle of the current schema stays served whatever job is queued, running or
    failed on its row, because its objects and columns change only when a build completes:
    `ready` while its contract matches the basis, else `stale`. Work is queued only from a `ready`
    row, so a failed rebuild is never re-queued by reads (only the processing enqueue retries it)."""
    if not supported:
        return ReadDecision("unsupported", False)
    if row is None:
        return ReadDecision("preparing", False, enqueue=CadBundleWorkKind.BUILD)
    status = str(row["status"])
    if status == CadBundleStatus.SKIPPED_UNSUPPORTED:
        return ReadDecision("unsupported", False)
    inputs = _json_value(row.get("digest_inputs"))
    has_bundle = bool(row.get("bundle_digest") and row.get("display_path"))
    in_flight = status in (CadBundleStatus.PENDING, CadBundleStatus.RUNNING)
    if has_bundle and identity.contract_current(inputs, basis):
        stale = identity.is_stale(inputs, basis)
        enqueue = CadBundleWorkKind.BUILD if status == CadBundleStatus.READY and stale else None
        return ReadDecision("stale" if stale else "ready", True, enqueue=enqueue,
                            error=_row_error(row) if status == CadBundleStatus.FAILED else None)
    # Nothing served: no bundle yet, or one of another schema (treated as absent).
    if status == CadBundleStatus.FAILED:
        return ReadDecision("failed", False, error=_row_error(row))
    if in_flight:
        return ReadDecision("preparing", False)
    if has_bundle:
        return ReadDecision("stale", False, enqueue=CadBundleWorkKind.BUILD)
    return ReadDecision("preparing", False, enqueue=CadBundleWorkKind.BUILD)


async def served_bundle_digests(session: AsyncSession, file_version_id: UUID, *,
                                basis: Mapping[str, Any]) -> tuple[str | None, str | None]:
    """The bundle id and exact digest of the bundle a read of this file version serves, or (None, None)
    (decouple-cad-bundle-identity, design Decision 4): `decide`'s `links`, the rule of the bundle read and of
    the query runtime's `served_bundle`. A bundle served through a rebuild gives its own digest, which
    `counts` keeps until the rebuild completes. The caller has already authorized files.read."""
    row = (await session.execute(_READ_ROW, {"file_version_id": str(file_version_id)})).mappings().one_or_none()
    if row is None or not decide(row, supported=True, basis=basis).links:
        return None, None
    return row.get("bundle_digest"), row.get("exact_digest")


class CadBundleReadService:
    def __init__(
        self,
        database: RuntimeDatabase,
        settings: Settings,
        storage_service: SupabaseStorageService,
        scheduler: CadBundleScheduler,
        *,
        organization_projects: OrganizationProjectRepository | None = None,
        files: FileRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
        links: Any = None,
        waits: CadBundleReadWaits | None = None,
    ) -> None:
        """`links` signs the display and thumbnail links (the process's `SignedLinkCache`, wired by the API's
        dependencies; a private one by default); `waits` holds the reads that wait for a change (one per
        process: the service is a process singleton)."""
        self._database = database
        self._settings = settings
        self._storage = storage_service
        self._scheduler = scheduler
        self._organization_projects = organization_projects or OrganizationProjectRepository()
        self._files = files or FileRepository(self._organization_projects)
        self._authorizer = authorizer or TransactionPolicyAuthorizer()
        if links is None:
            # Imported here: the geometry query runtime imports this module.
            from app.services.cad_query_runtime import SignedLinkCache

            links = SignedLinkCache()
        self._links = links
        self._max_wait_seconds = float(getattr(settings, "cad_bundle_long_poll_max_wait_seconds", 10))
        self._waits = waits or CadBundleReadWaits(
            database, max_waiters=int(getattr(settings, "cad_bundle_long_poll_max_waiters", 16)),
            pool_capacity=int(getattr(settings, "runtime_database_pool_size", 5))
            + int(getattr(settings, "runtime_database_max_overflow", 5)))

    async def get_cad_bundle(self, principal: InteractiveUserPrincipal, file_version_id: UUID, *,
                             queue: bool = True, wait: float = 0, after: int | None = None,
                             is_disconnected: Callable[[], Awaitable[bool]] | None = None) -> CadBundleReadV1:
        """The bundle read. `queue=False` (cad-lab-port-v2 3.3c, CC48) answers exactly the same
        and never queues a build for a missing or stale bundle: node cards and lists read
        thumbnails with it, so a project page starts no conversions; only a viewer's open (the
        default) queues.

        A read may wait for a change (long-poll-cad-bundle-read, design Decision 2): with `wait`
        seconds and `after` equal to the answer's `stateVersion`, while a build is queued or running
        and the answer is not ready, failed or unsupported, it is held until the record changes or
        the time is up, then answered with a fresh, fully authorized read. Every other read answers
        at once; `wait=0` answers as before, apart from the additive fields."""
        answer, row = await self._read(principal, file_version_id, queue=queue)
        seconds = min(wait, self._max_wait_seconds)
        if seconds <= 0:
            return answer
        if (after is None or row is None or row.get("revision") != after or answer.status in _SETTLED
                or str(row["status"]) not in (CadBundleStatus.PENDING, CadBundleStatus.RUNNING)):
            return answer.model_copy(update={"waitedMs": 0})
        held = await self._waits.hold(principal, file_version_id, after=after, visible=visible_state(row),
                                      seconds=seconds, is_disconnected=is_disconnected)
        if held.outcome == "capped":
            logger.info("A bundle read was answered at once: the waiting reads are at their limit.",
                        event="cad_bundle.read_wait_capped", waiters=held.waiters, cap=self._waits.max_waiters)
            return answer.model_copy(update={"waitedMs": 0})
        if held.outcome in ("changed", "deadline"):
            try:
                closing, _ = await self._read(principal, file_version_id, queue=queue)
            except VersionedApiError as refused:
                if refused.status_code != 503:
                    raise  # access lost while waiting: the closing read's refusal stands
                held = replace(held, outcome="failed", error=refused.__cause__ or refused)
            else:
                _log_wait(held, closing)
                return closing.model_copy(update={"waitedMs": held.waited_ms})
        # A failed check or closing read, or a client gone: the answer this read already holds.
        _log_wait(held, answer)
        return answer.model_copy(update={"waitedMs": held.waited_ms})

    async def _read(self, principal: InteractiveUserPrincipal, file_version_id: UUID, *,
                    queue: bool) -> tuple[CadBundleReadV1, Mapping[str, Any] | None]:
        """One authorized read, and the row its `stateVersion` comes from: the row after this read's
        own enqueue when it queued one (long-poll-cad-bundle-read, design Decision 1)."""
        if not self._settings.cad_bundle_enabled:
            raise VersionedApiError(404, "cad_bundle_disabled", "CAD bundles are not enabled.")
        queued = False
        try:
            async with principal_transaction(self._database, principal) as session:
                require_guest_file_version(session, file_version_id)
                source_row = (await session.execute(
                    _RESOLVE_SOURCE, {"file_version_id": str(file_version_id)})).mappings().one_or_none()
                if source_row is None:
                    raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.")
                file_id = UUID(str(source_row["file_id"]))
                # Per file, like the model-structure read: a file-scoped collaborator must not
                # receive geometry of files the download route refuses them.
                policy = await self._files.load_file_policy(session, principal, file_id, "files.read")
                policy = scope_file_version_policy(session, policy, file_version_id)
                require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
                source = _source_from_row(source_row)
                supported = is_supported_source(source) and str(source_row.get("file_type")) != "other"
                row = None
                if supported:
                    row = (await session.execute(
                        _READ_ROW, {"file_version_id": str(file_version_id)})).mappings().one_or_none()
                decision = decide(row, supported=supported, basis=self._scheduler.basis())
                current = row
                # A missing or stale bundle is queued by any reader (R2-12A, CC24): the read is the
                # viewer's open, and the person who may see the file may wait for its conversion.
                # A `queue=False` read (a card, a list) leaves the row alone (CC48).
                if decision.enqueue is not None and queue:
                    lookup = await self._scheduler.reuse_lookup(session, source, principal)
                    await activate_app_request_executor(session)
                    queued = await self._scheduler.upsert(
                        session, source, work_kind=decision.enqueue, requested_by=principal.user_id,
                        lookup=lookup, delay_seconds=self._scheduler.requeue_delay(row))
                    if queued:  # the state version this read's own enqueue produced
                        current = (await session.execute(
                            _READ_ROW, {"file_version_id": str(file_version_id)})).mappings().one_or_none()
        except VersionedApiError:
            raise
        except RuntimeDatabaseError as error:
            raise VersionedApiError(503, "cad_bundle_unavailable",
                                    "The CAD bundle is temporarily unavailable.") from error
        if queued:
            self._scheduler.notify()
        if row is not None and row.get("pending_age_seconds") is not None:
            # guard-cad-bundle-rekey-rollouts (design Decision 4): how long a claimable job has waited unclaimed,
            # on the database clock; a rebuild still inside its delay and a running job are not counted.
            metrics.emit({"PendingAgeSeconds": (round(float(row["pending_age_seconds"]), 3), "Seconds")},
                         properties={"jobId": str(row["id"]), "JobKind": "rebuild" if decision.links else "first"},
                         extra_dimension_sets=[["Service", "JobKind"]])
        display: CadBundleFileLinkV1 | None = None
        thumbnail: CadBundleFileLinkV1 | None = None
        deviation: CadBundleFileLinkV1 | None = None
        units: CadBundleUnitsV1 | None = None
        view: CadBundleFileLinkV1 | None = None
        progress: CadBundleProgressV1 | None = None
        bundle_digest = row.get("bundle_digest") if row is not None and decision.links else None
        if decision.links and row is not None:
            ttl = content_url_ttl(policy, self._settings.processing_artifact_url_seconds)
            # The sidecar's link is signed beside the others, so a read never waits for it in turn.
            (display, thumbnail), deviation = await asyncio.gather(self._bundle_links(row, ttl),
                                                                  self._deviation_link(row, ttl))
            verify_content_url_lifetime(policy, ttl)
            if row.get("source_units") or row.get("author_system"):
                units = CadBundleUnitsV1(length=row.get("source_units"), authorSystem=row.get("author_system"))
        elif row is not None:
            # publish-cad-view-before-index (design Decision 6): a running first build that has published its view.
            # The answer stays `preparing`; it gains the view's link and size, the view's bundle id, the file's
            # units as the conversion read them (the served branch's own rule) and the indexing progress. `display`,
            # `thumbnail`, `deviation` and `exactDigest` stay null. Every other answer carries none of this.
            offered = live_view(status=row.get("status"), serves=decision.links, answer=decision.status,
                                live=row.get("live"), generation=row.get("generation"))
            if offered is not None:
                ttl = content_url_ttl(policy, self._settings.processing_artifact_url_seconds)
                view = await self._view_link(row, file_version_id, offered, ttl)
                verify_content_url_lifetime(policy, ttl)
            if view is not None:
                bundle_digest = offered["bundleId"]
                length, author = offered["units"]["length"], offered["units"]["authorSystem"]
                if length or author:
                    units = CadBundleUnitsV1(length=length, authorSystem=author)
                if offered["progress"] is not None:
                    progress = CadBundleProgressV1(generation=str(row["generation"]), **offered["progress"])
        return CadBundleReadV1(
            fileVersionId=file_version_id,
            status=decision.status,  # type: ignore[arg-type]
            bundleDigest=bundle_digest,
            exactDigest=row.get("exact_digest") if row is not None and decision.links else None,
            display=display,
            thumbnail=thumbnail,
            deviation=deviation,
            capabilities=CadBundleCapabilitiesV1(operations=query_operations(self._settings)),
            units=units,
            error=CadBundleErrorV1(**decision.error) if decision.error else None,
            stateVersion=_revision(current),
            readyAgeMs=row.get("ready_age_ms") if row is not None and decision.status == "ready" else None,
            view=view,
            progress=progress,
            viewEqualsFinal=_flag(row.get("view_equals_final")) if row is not None and decision.links else None,
        ), current

    async def retry(self, principal: InteractiveUserPrincipal, file_version_id: UUID) -> CadBundleRetryV1:
        """Retry (CC24; R3-8A, 29.4A): a writer queues a new conversion of the file version's
        bundle and reads `pending`, whether the last build failed, the bundle is stale or it is
        current (the previous bundle keeps serving until the new one completes, R2-12A); the job is
        marked `explicitRetry` and claimable at once, so a worker converts it even when the bundle is
        current (guard-cad-bundle-rekey-rollouts, design Decision 2);
        `cad_bundle_busy` (409) while a job is pending or running; 403 without files.write;
        422 for a file that is not a STEP."""
        if not self._settings.cad_bundle_enabled:
            raise VersionedApiError(404, "cad_bundle_disabled", "CAD bundles are not enabled.")
        try:
            async with principal_transaction(self._database, principal) as session:
                require_guest_file_version(session, file_version_id)
                source_row = (await session.execute(
                    _RESOLVE_SOURCE, {"file_version_id": str(file_version_id)})).mappings().one_or_none()
                if source_row is None:
                    raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.")
                file_id = UUID(str(source_row["file_id"]))
                policy = await self._files.load_file_policy(session, principal, file_id, "files.write")
                require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
                source = _source_from_row(source_row)
                if not (is_supported_source(source) and str(source_row.get("file_type")) != "other"):
                    raise VersionedApiError(422, str(ErrorCode.UNSUPPORTED_FILE_TYPE),
                                            "Only a STEP file converts as a CAD bundle.")
                row = (await session.execute(
                    _READ_ROW, {"file_version_id": str(file_version_id)})).mappings().one_or_none()
                if row is not None and str(row["status"]) in (CadBundleStatus.PENDING, CadBundleStatus.RUNNING):
                    raise _busy()
                await activate_app_request_executor(session)
                queued = await self._scheduler.upsert(
                    session, source, work_kind=CadBundleWorkKind.BUILD, requested_by=principal.user_id,
                    explicit_retry=True)
                if not queued:  # queued by someone else between the read and the upsert
                    raise _busy()
        except VersionedApiError:
            raise
        except RuntimeDatabaseError as error:
            raise VersionedApiError(503, "cad_bundle_unavailable",
                                    "The CAD bundle is temporarily unavailable.") from error
        self._scheduler.notify()
        return CadBundleRetryV1()

    async def _bundle_links(self, row: Mapping[str, Any], ttl: int
                            ) -> tuple[CadBundleFileLinkV1 | None, CadBundleFileLinkV1 | None]:
        """The signed links to the display file and the thumbnail, never the retained pack: both from
        the link cache in one call, which signs the missing ones in parallel and reuses a link while at
        least 120 s of it remain (long-poll-cad-bundle-read, design Decision 6). The caller has
        already authorized files.read; a signing failure fails the read."""
        names = [name for name in ("display", "thumbnail")
                 if isinstance(row.get(f"{name}_path"), str) and row.get(f"{name}_path")]
        urls = await self._links.links(self._storage, [row[f"{name}_path"] for name in names], ttl)
        signed = {name: CadBundleFileLinkV1(url=url, byteLength=int(row.get(f"{name}_bytes") or 0))
                  for name, url in zip(names, urls)}
        return signed.get("display"), signed.get("thumbnail")

    async def _deviation_link(self, row: Mapping[str, Any], ttl: int) -> CadBundleFileLinkV1 | None:
        """The served bundle's deviation sidecar, beside its display file, when its `counts` record one
        (deliver-cad-deviation-sidecar, design Decision 5): signed through the same cache with the display link's
        lifetime, after the caller's files.read check. A signing failure is logged and answers None, never a
        failed read."""
        size, display = row.get("deviation_bytes"), row.get("display_path")
        if size is None or not isinstance(display, str) or not display:
            return None
        try:
            [url] = await self._links.links(self._storage, [deviation_path(display)], ttl)
        except Exception as error:  # noqa: BLE001 - the sidecar is optional: the read answers without it
            logger.warning("The deviation sidecar link could not be issued.", event="cad_bundle.deviation_link_failed",
                           error_class=type(error).__name__)
            return None
        return CadBundleFileLinkV1(url=url, byteLength=int(size))

    async def _view_link(self, row: Mapping[str, Any], file_version_id: UUID, offered: Mapping[str, Any],
                         ttl: int) -> CadBundleFileLinkV1 | None:
        """The running attempt's view display (publish-cad-view-before-index, design Decision 6). Its path is built
        from the row's organisation, the file version, the record's validated bundle id and the row's generation, by
        the function the worker uploads with (`view_object_path`): no path is ever read from the record. Signed
        through the same cache with the display link's lifetime, after the caller's files.read check. A link that
        cannot be issued is logged and answers None (the read then offers no view), never a failed read."""
        organization = row.get("org_id")
        if organization is None:
            return None
        path = view_object_path(organization, file_version_id, offered["bundleId"], row["generation"])
        try:
            [url] = await self._links.links(self._storage, [path], ttl)
        except Exception as error:  # noqa: BLE001 - the read worked before the field existed: it answers without it
            logger.warning("The view link could not be issued.", event="cad_bundle.view_link_failed",
                           error_class=type(error).__name__)
            return None
        return CadBundleFileLinkV1(url=url, byteLength=int(offered["bytes"]))


def deviation_path(sibling: str) -> str:
    """The deviation sidecar's object path beside another object of the same bundle prefix (the display file or the
    retained pack): `{org}/{fv}/cad/{digest}/{generation}/deviation.json`."""
    return f"{posixpath.dirname(sibling)}/deviation.json"


# Answers no wait can change (long-poll-cad-bundle-read, design Decision 2).
_SETTLED = ("ready", "failed", "unsupported")


def _flag(value: Any) -> bool | None:
    """`counts ->> 'viewEqualsFinal'` as the read answers it: the JSON text of a boolean (or a boolean), else null,
    so a bad value reads as unknown."""
    if isinstance(value, bool):
        return value
    return {"true": True, "false": False}.get(value) if isinstance(value, str) else None


def _revision(row: Mapping[str, Any] | None) -> int | None:
    """A row's state version (its `revision`); none without a row."""
    return None if row is None or row.get("revision") is None else int(row["revision"])


def _log_wait(held: Held, answer: CadBundleReadV1) -> None:
    """The one record of a read that was held (long-poll-cad-bundle-read, design Decision 7): the
    request's bound context and counts only, never a link, a storage path or a query value."""
    if held.outcome == "failed":
        draining = getattr(held.error, "code", None) == RuntimeDatabaseErrorCode.DRAINING
        logger.log(logging.DEBUG if draining else logging.WARNING, "A failed check ended a waiting bundle read.",
                   event="cad_bundle.read_wait_check_failed", waited_ms=held.waited_ms,
                   error_class=type(held.error).__name__)
    elif held.outcome == "changed" and answer.status == "ready":
        # The server half of the S2.3 proof: completion to discovery, less the response's transfer.
        logger.info("A waiting bundle read saw its bundle become ready.", event="cad_bundle.read_ready_seen",
                    ready_age_ms=answer.readyAgeMs, waited_ms=held.waited_ms)
    else:
        logger.debug("A waiting bundle read ended.", event="cad_bundle.read_waited", outcome=held.outcome,
                     waited_ms=held.waited_ms, checks=held.checks, skipped_checks=held.skipped_checks)


def _busy() -> VersionedApiError:
    return VersionedApiError(409, str(ErrorCode.CAD_BUNDLE_BUSY),
                             "A conversion of this file is already queued or running.")


def _source_from_row(row: Mapping[str, Any]) -> ProcessingSource:
    return ProcessingSource(
        file_version_id=UUID(str(row["file_version_id"])),
        org_id=UUID(str(row["org_id"])),
        file_id=UUID(str(row["file_id"])),
        project_id=UUID(str(row["project_id"])) if row.get("project_id") else None,
        storage_path=str(row.get("storage_path") or ""),
        quick_review_item_id=UUID(str(row["quick_review_item_id"])) if row.get("quick_review_item_id") else None,
    )


def _json_value(value: Any) -> Any:
    if isinstance(value, str):
        try:
            return json.loads(value)
        except ValueError:
            return None
    return value
