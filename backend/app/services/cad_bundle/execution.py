"""The storage and CAD effects of one CAD bundle attempt.

The durable worker owns every database transition and the lease; this service only downloads the
source, runs the converter, uploads the bundle under its immutable
`{org}/{fv}/cad/{bundle_digest}/{generation}/` prefix and removes superseded objects. It performs
no relational reads or writes.

Labelled import of Evence Wang's execution.py (kyumi-restapi-main cad-port/implementation, 7f5c380 and
later), cad-lab-port-v2 card 3.2a: his builder, format and legacy-frame code is not imported (EK8A, R2-14A);
`build` runs the lab converter from the installed wheel (card 3.3a, `lab_converter.py`).

move-cad-bundle-tail-off-critical-path (plan S2.1, S2.2): the OCC child also gzips the display and packs
the retained parts, so this process only uploads; the display and the pack upload in parallel, one storage
client per upload thread; a fresh build keeps its display file for the thumbnail, which the worker has
rendered after the bundle is ready (`store_thumbnail`, in its own process).

publish-cad-view-before-index (design Decisions 3, 7, 10 and 12): given a `LiveBox`, a build also asks the child for
its view display and its indexing progress, reads what the child leaves through the supervisor's poll
(`cad_bundle.live.LiveRelay`), and uploads the view on the upload pool to `view.bin.gz` under the attempt's own
prefix; only that upload's success lets the worker publish it. Without a box a build is exactly as before.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import shutil
import threading
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from time import monotonic
from typing import Any, Callable, Mapping
from uuid import UUID, uuid4

from app.core.config import Settings
from app.core.constants import (
    ASSEMBLY_STEP_SUFFIXES,
    CAD_BUNDLE_STORAGE_SEGMENT,
    PROCESSING_ARTIFACTS_BUCKET,
    CadBundleStatus,
    ErrorCode,
)
from app.core.errors import ProcessingError
from app.core.observability import OperationalLogger
from app.services.cad_bundle import cpu_budget, identity, reuse
from app.services.cad_bundle.lab_converter import DISPLAY_FILE, convert_in_child
from app.services.cad_bundle.live import LiveBox, LiveRelay
from app.services.cad_bundle.thumbnail import DEFAULT_TIMEOUT_SECONDS, render_thumbnail_file
from app.services.occ_subprocess import ChildStats, run_in_occ_subprocess
from app.services.supabase_storage import SupabaseStorageService

logger = OperationalLogger(__name__)

_CONTENT_TYPE = "application/octet-stream"  # the bucket's generic binary type
_PNG_CONTENT_TYPE = "image/png"
# The lab bundle's objects under the kept prefix (design.md D5 Storage, CC18).
DISPLAY_OBJECT = "display.bin.gz"
RETAINED_OBJECT = "retained.pack"
THUMBNAIL_OBJECT = "thumbnail.png"
# per-definition-work-units (design Decision 19): the converter's definitions sidecar, stored beside the bundle's
# objects as an opaque document, never served; no column names it (its length is `counts.definitionsBytes`). It is
# stored as the bucket's generic binary type: `processing-artifacts` admits only gltf-binary, octet-stream, PNG and
# PDF (kyumi-app 20260718050000_contract_legacy_database_authorization.sql), so `application/json` would be refused.
DEFINITIONS_OBJECT = "definitions.json"
# deliver-cad-deviation-sidecar (design Decision 4): the converter's per-face deviation sidecar, stored and typed the same
# way; the bundle read and the query service sign it from `counts.deviationBytes`, its length.
DEVIATION_OBJECT = "deviation.json"
# publish-cad-view-before-index (design Decision 3): the view display of a first build, the final drawing without the
# index, gzip, stored under the attempt's own prefix while the build still indexes and typed as the display. No
# column names it: the bundle read derives its path (`view_object_path`). It stays beside a ready bundle's objects
# until a rebuild supersedes them, so a fetch that began before ready never meets a 404.
VIEW_OBJECT = "view.bin.gz"
# The upload pool: one storage client per thread (the sync HTTP client promises nothing across threads).
UPLOAD_THREADS = 3
# Terminal build failures: retrying cannot change the answer.
_TERMINAL_CODES = frozenset({
    ErrorCode.CAD_READ_FAILED,
    ErrorCode.CAD_BUNDLE_TOO_LARGE,
    ErrorCode.CAD_BUNDLE_TIMEOUT,
    ErrorCode.CONVERTER_DEPENDENCY_UNAVAILABLE,
    ErrorCode.UNSUPPORTED_FILE_TYPE,
})
# Storage not answering a read or an upload: retried, over minutes (the worker's `retry_backoff_seconds` and
# `storage_refund_allowed`). A missing source (SOURCE_FILE_NOT_FOUND, Storage's own 404) and an object Storage
# refuses (STORAGE_UPLOAD_REJECTED) are terminal: retrying cannot change either answer.
STORAGE_RETRYABLE_CODES = frozenset({ErrorCode.STORAGE_READ_FAILED, ErrorCode.STORAGE_UPLOAD_FAILED})


@dataclass(frozen=True)
class CadBundleClaim:
    """The immutable scope of one claimed attempt."""

    organization_id: UUID
    project_id: UUID | None
    job_id: UUID
    file_version_id: UUID
    work_kind: str
    storage_path: str
    input_manifest: Mapping[str, Any]
    operation_id: UUID
    attempt: int
    lease_token: UUID
    generation: UUID

    @property
    def cad_prefix(self) -> str:
        return f"{self.organization_id}/{self.file_version_id}/{CAD_BUNDLE_STORAGE_SEGMENT}"


@dataclass
class CadBundleOutcome:
    status: CadBundleStatus
    work_kind: str = "build"
    bundle_digest: str | None = None
    digest_inputs: dict[str, Any] | None = None
    generation: UUID | None = None
    paths: dict[str, str] = field(default_factory=dict)
    sizes: dict[str, int] = field(default_factory=dict)
    counts: dict[str, Any] | None = None
    kernel: dict[str, Any] | None = None
    # The lab converter's answer (R3-6A, R4-6A): the file's length unit name, the STEP header's
    # originating system, and the contract's converterVersion.
    source_units: str | None = None
    author_system: str | None = None
    converter_version: str | None = None
    error_code: str | None = None
    error_message: str | None = None
    retryable: bool = False
    # guard-cad-bundle-rekey-rollouts: completed without building, because the row already serves this output.
    noop: bool = False
    metrics: dict[str, Any] = field(default_factory=dict)
    uploaded_prefix: str | None = None
    # A fresh build's kept work directory, whose display file the thumbnail renders from after the bundle is
    # ready (move-cad-bundle-tail-off-critical-path, plan S2.2); None when no thumbnail is rendered (a reused
    # copy brings its own).
    work_dir: Path | None = None
    # publish-cad-view-before-index (design Decision 7): the converter's flag, whether its view drew exactly the
    # final bundle; False too when the published view was of another bundle id; None when the converter gave none.
    view_equals_final: bool | None = None

    @classmethod
    def failed(cls, code: ErrorCode | str, message: str, *, retryable: bool = False,
               work_kind: str = "build") -> "CadBundleOutcome":
        return cls(status=CadBundleStatus.FAILED, work_kind=work_kind, error_code=str(code),
                   error_message=message, retryable=retryable)

    @classmethod
    def interrupted(cls, *, work_kind: str = "build", uploaded_prefix: str | None = None) -> "CadBundleOutcome":
        """A build stopped by a shutdown (drain-cad-worker-on-shutdown D3): the worker returns it to the queue,
        so it is the one pending outcome."""
        return cls(status=CadBundleStatus.PENDING, work_kind=work_kind, error_code=str(ErrorCode.JOB_INTERRUPTED),
                   error_message="The CAD bundle build was interrupted by a shutdown.", uploaded_prefix=uploaded_prefix)

    @classmethod
    def unchanged(cls, *, bundle_digest: str | None, converter_version: str | None,
                  work_kind: str = "build") -> "CadBundleOutcome":
        """A build whose output the row already serves (guard-cad-bundle-rekey-rollouts, design Decision 1):
        ready without building, so nothing is stored or removed and the receipt's outcome is `noop`."""
        return cls(status=CadBundleStatus.READY, work_kind=work_kind, bundle_digest=bundle_digest,
                   converter_version=converter_version, noop=True)

    @property
    def is_interrupted(self) -> bool:
        return self.status == CadBundleStatus.PENDING


class ThumbnailSkipped(Exception):
    """The thumbnail of a ready bundle was not stored: `reason` is `shutdown`, `timeout` or `error` (decision
    17), and `code` the error code behind it, when there is one."""

    def __init__(self, reason: str, code: str | None = None) -> None:
        super().__init__(reason)
        self.reason = reason
        self.code = code


def post_ready_seconds(settings: Settings) -> float:
    """The post-ready deadline (design Decision 4): `KYUMI_CAD_THUMBNAIL_TIMEOUT_SECONDS`, or 60 s when that is
    0, because the ready phase's lease needs a bound."""
    return float(settings.cad_thumbnail_timeout_seconds) or DEFAULT_TIMEOUT_SECONDS


def ready_lease_seconds(settings: Settings) -> int:
    """How far step 1 extends the lease, once: one wait for a post-ready slot, one render, then the upload and the
    write (2 x the post-ready deadline + 30 s; 150 s with the defaults)."""
    return int(2 * post_ready_seconds(settings) + 30)


def bundle_prefix(claim: CadBundleClaim, bundle_digest: str, generation: UUID) -> str:
    return f"{claim.cad_prefix}/{bundle_digest}/{generation}"


def view_object_path(organization_id: Any, file_version_id: Any, bundle_digest: str, generation: Any) -> str:
    """The view display of one attempt (publish-cad-view-before-index, design Decisions 3 and 6):
    `{org}/{file version}/cad/{bundle id}/{generation}/view.bin.gz`, inside the attempt's own prefix
    (`bundle_prefix`). The worker uploads to it from its claim and the bundle read signs it from its row and a
    validated bundle id, so no stored path is ever read."""
    return (f"{organization_id}/{file_version_id}/{CAD_BUNDLE_STORAGE_SEGMENT}/{bundle_digest}/{generation}"
            f"/{VIEW_OBJECT}")


def generation_of(path: str | None) -> UUID | None:
    """The generation segment of a stored bundle object path."""
    if not path:
        return None
    parts = PurePosixPath(path).parts
    try:
        return UUID(parts[-2])
    except (IndexError, ValueError):
        return None


def _is_supported(claim: CadBundleClaim) -> bool:
    manifest = claim.input_manifest
    if manifest.get("quick_review_item_id") or claim.project_id is None:
        return False
    return PurePosixPath(claim.storage_path).suffix.lower() in ASSEMBLY_STEP_SUFFIXES


class CadBundleExecutionService:
    def __init__(self, settings: Settings, storage_service: SupabaseStorageService, *,
                 basis_provider: Callable[[], Mapping[str, Any]] = identity.current_basis,
                 upload_storage_factory: Callable[[], SupabaseStorageService] | None = None) -> None:
        self._settings = settings
        self._storage = storage_service
        self._basis_provider = basis_provider
        # Each upload thread builds its own storage client from the factory, once, and keeps it (design Decision
        # 3); without a factory (tests) the threads share `storage_service`.
        self._upload_storage_factory = upload_storage_factory
        self._uploads = ThreadPoolExecutor(max_workers=UPLOAD_THREADS, thread_name_prefix="cad-bundle-upload")
        self._upload_thread = threading.local()

    # -- build ---------------------------------------------------------------------------

    async def build(self, claim: CadBundleClaim, interrupt: threading.Event | None = None,
                    live: LiveBox | None = None) -> CadBundleOutcome:
        """One attempt's storage and CAD effects. `live` (publish-cad-view-before-index, design Decision 9) is the
        claim's box when the worker may publish the build's view early: a conversion then stores its view display
        and reports its indexing progress into it. A reused copy runs before any conversion and publishes nothing;
        without a box nothing extra is asked of the child, read or stored."""
        if not _is_supported(claim):
            return CadBundleOutcome(status=CadBundleStatus.SKIPPED_UNSUPPORTED,
                                    error_code=str(ErrorCode.UNSUPPORTED_FILE_TYPE),
                                    error_message="CAD bundles are built for project STEP files only.")
        # reuse-identical-cad-bundles: a job queued with a twin's hint copies it first, before any download;
        # any problem removes the copies and converts in this same attempt.
        fallback: str | None = None
        if claim.input_manifest.get("reuse") is not None:
            reused, fallback = await asyncio.to_thread(self._reuse_sync, claim)
            if reused is not None:
                return reused
        work = Path(self._settings.temp_dir) / f"cad-bundle-{claim.job_id}-{claim.attempt}-{uuid4().hex[:8]}"
        outcome: CadBundleOutcome | None = None
        try:
            outcome = await asyncio.to_thread(self._build_sync, claim, work, interrupt, live)
        finally:
            # A ready build hands its work directory (its display file) to the worker for the thumbnail.
            if outcome is None or outcome.work_dir is None:
                shutil.rmtree(work, ignore_errors=True)
        if fallback is not None:
            outcome.metrics["reuseFallback"] = fallback
        return outcome

    def _reuse_sync(self, claim: CadBundleClaim) -> tuple[CadBundleOutcome | None, str | None]:
        """Copy the hinted twin into this claim's own prefix and answer it as ready, or (None, the reason).

        The destination is the prefix a build of the same bundle id would use, never the hint's text; the
        completion columns come from the hint's record (the worker cannot read the twin's row)."""
        started = monotonic()
        destination: str | None = None
        try:
            hint = reuse.parse_hint(claim.input_manifest["reuse"], organization_id=claim.organization_id,
                                    file_version_id=claim.file_version_id)
            destination = bundle_prefix(claim, hint.twin, claim.generation)
            result = reuse.copy_twin(self._storage, hint, organization_id=claim.organization_id,
                                     destination=destination, basis=self._basis_provider())
        except Exception as error:  # noqa: BLE001 - every failure converts instead
            reason, cause = (error.reason, error.__cause__) if isinstance(error, reuse.ReuseFallback) else (
                "copy_failed", error)
            if destination is not None and reason != "stale_hint":
                # Best effort: a failed removal never stops the conversion below. A leftover in this prefix makes
                # the build's upload fail retryably (the retry uses a new generation), and the next accepted ready
                # completion's supersede sweeps it.
                with contextlib.suppress(Exception):
                    self.discard(destination)
            logger.warning("CAD bundle reuse fell back to a conversion.", event="cad_bundle.reuse_fallback",
                           reason=reason, wasted_ms=round((monotonic() - started) * 1000), error=cause)
            return None, reason
        logger.info("CAD bundle reused.", event="cad_bundle.reuse_completed",
                    twin_file_version_id=str(hint.file_version_id), bundle_digest=hint.twin,
                    objects=len(result.paths), bytes=sum(result.sizes.values()), copy_ms=result.copy_ms)
        record = hint.record
        return CadBundleOutcome(
            status=CadBundleStatus.READY, work_kind=claim.work_kind, bundle_digest=hint.twin,
            digest_inputs=dict(record["digest_inputs"]), generation=claim.generation,
            paths=result.paths, sizes=result.sizes,
            # The twin's counts, `exactDigest` included (decision 14), its kernel and its header answers; never
            # its `viewEqualsFinal`, because a copy publishes no view (publish-cad-view-before-index, Deviation 3).
            counts=_copied_counts(record.get("counts")), kernel=record.get("kernel"),
            source_units=record.get("source_units"), author_system=record.get("author_system"),
            converter_version=record.get("converter_version"),
            metrics={"stagesSeconds": {"copy": round(result.copy_ms / 1000, 3)},
                     "reuse": {"twin": hint.twin, "fileVersionId": str(hint.file_version_id),
                               "copyMs": result.copy_ms}},
            uploaded_prefix=destination,
        ), None

    def _build_sync(self, claim: CadBundleClaim, work: Path,
                    interrupt: threading.Event | None = None, live: LiveBox | None = None) -> CadBundleOutcome:
        """Download, convert and pack in an OCC child, upload the display and the pack in parallel
        (cad-lab-port-v2 3.3a; D5; plan S2.1). A ready outcome keeps the work directory's display file
        for the thumbnail (`work_dir`), which is rendered after the bundle is ready (plan S2.2).

        A set `interrupt` (the worker is stopping; drain-cad-worker-on-shutdown D3) ends the attempt as
        interrupted at the next step: the supervisor kills the conversion child, and the parent stops
        before converting and before the uploads. Every outcome after the download carries the stage
        times so far (`convert` and `pack` are the child's own) and the child's memory.

        With `live` (publish-cad-view-before-index, design Decision 3) the child also writes its view display and
        its live file, the supervisor's poll relays them, and the view is uploaded on the upload pool while the
        child still indexes. Whatever ends the conversion, a submitted view upload has settled before any outcome
        is formed, so the attempt's clean-up sees what it stored; the box holds the attempt's prefix, and the
        worker puts it on an outcome that names none (design Decision 10)."""
        stages: dict[str, float] = {}
        child = ChildStats()
        answer: dict[str, Any] = {}
        relay: LiveRelay | None = None

        def stopping() -> bool:
            return interrupt is not None and interrupt.is_set()

        def measured(outcome: CadBundleOutcome) -> CadBundleOutcome:
            if relay is not None and relay.upload_seconds is not None:
                stages.setdefault("viewUpload", relay.upload_seconds)
            outcome.metrics = {"stagesSeconds": {name: round(value, 3) for name, value in stages.items()},
                               "peakRssMb": child.peak_rss_mb, "childMaxRssMb": answer.get("childMaxRssMb"),
                               # supervise-cad-build-process-tree (design Decision 19): what a warm child hid.
                               "spawnHiddenMs": child.spawn_hidden_ms,
                               **outcome.metrics}
            return outcome

        def interrupted(uploaded_prefix: str | None = None) -> CadBundleOutcome:
            return measured(CadBundleOutcome.interrupted(work_kind=claim.work_kind, uploaded_prefix=uploaded_prefix))

        started = monotonic()
        source_object = claim.input_manifest.get("source_object") or {}
        bucket = str(source_object.get("bucket") or "drawings")
        path = str(source_object.get("path") or claim.storage_path)
        try:
            source = self._download(bucket, path, work / "source" / PurePosixPath(claim.storage_path).name)
        except ProcessingError as error:
            return self._failed(error, work_kind=claim.work_kind)
        except Exception as error:  # noqa: BLE001 - storage misbehaving is retryable
            logger.warning("CAD bundle source download failed.", event="cad_bundle.download_failed", error=error)
            return CadBundleOutcome.failed(ErrorCode.STORAGE_READ_FAILED, "The source file could not be downloaded.",
                                           retryable=True, work_kind=claim.work_kind)
        stages["download"] = monotonic() - started
        if stopping():
            return interrupted()
        converted_at = monotonic()
        view_first: dict[str, Any] = {}
        if live is not None:
            # The child is asked for its view and its progress (`view_first`, its own keyword), and the supervisor
            # calls the relay once per 0.25 s pass (`on_poll`, the supervisor's).
            relay = self._relay(claim, work / "out", live)
            view_first = {"view_first": True, "on_poll": relay.poll}
        try:
            try:
                answer = run_in_occ_subprocess(
                    convert_in_child, str(source), str(work / "out"),
                    timeout_s=float(self._settings.cad_bundle_timeout_seconds),
                    work_dir=work, crash_error_code=ErrorCode.CAD_BUNDLE_BUILD_FAILED,
                    label=f"cad bundle {claim.file_version_id}", kind="cad_bundle",
                    max_rss_mb=float(self._settings.cad_bundle_max_rss_mb) or None,
                    rss_error_code=ErrorCode.CAD_BUNDLE_TOO_LARGE, timeout_error_code=ErrorCode.CAD_BUNDLE_TIMEOUT,
                    # supervise-cad-build-process-tree (design Decisions 14-18): the child's whole process tree is
                    # supervised (the memory cap is the tree's, kills are group kills, an out-of-memory kill is
                    # terminal), and the converter gets this build's share of the CPU budget for its pool.
                    interrupt=interrupt, stats=child, tree=True,
                    cpu_budget=cpu_budget.build_share(self._settings.cad_bundle_cpu_budget,
                                                      self._settings.cad_bundle_concurrency_limit),
                    **view_first,
                )
            finally:
                if relay is not None:
                    relay.settle()  # before any outcome: the view upload has ended, as `_store` waits for its own
        except ProcessingError as error:
            if error.code == ErrorCode.JOB_INTERRUPTED:
                return interrupted()
            return measured(self._failed(error, work_kind=claim.work_kind))
        except ValueError as error:
            # The lab converter's own refusals (no shape, no displayable faces, a roundtrip that failed).
            return measured(CadBundleOutcome.failed(ErrorCode.CAD_READ_FAILED, _first_line(str(error)),
                                                    work_kind=claim.work_kind))
        except Exception as error:  # noqa: BLE001 - anything else is retried once
            logger.error("CAD bundle conversion failed unexpectedly.", event="cad_bundle.convert_failed", error=error)
            return measured(CadBundleOutcome.failed(ErrorCode.CAD_BUNDLE_BUILD_FAILED, "CAD bundle conversion failed.",
                                                    retryable=True, work_kind=claim.work_kind))
        # The child's own convert and pack times (the spawn and the result transfer count in neither).
        timings = answer.get("timings") or {}
        stages["convert"] = float(timings.get("convert", monotonic() - converted_at))
        # The converter's own stages, from its sidecar (per-definition-work-units, design Decision 20).
        for name, seconds in (answer.get("convertStages") or {}).items():
            stages[f"convert.{name}"] = float(seconds)
        # publish-cad-view-before-index (design Decision 12): the two halves of `convert.parts` from a two-pass
        # converter's sidecar and, only when this attempt's view was handed over and stored, the child's time to
        # the view and the view's upload. All four overlap `convert`; none adds to the top-level stages.
        for name, seconds in (answer.get("convertSubstages") or {}).items():
            stages[f"convert.{name}"] = float(seconds)
        if relay is not None and relay.upload_seconds is not None:
            if timings.get("view") is not None:
                stages["convert.view"] = float(timings["view"])
            stages["viewUpload"] = relay.upload_seconds
        stages["pack"] = float(timings.get("pack", 0.0))
        if stopping():
            return interrupted()
        uploaded_at = monotonic()
        bundle_id = str(answer["bundleId"])
        view_equals_final = answer.get("viewEqualsFinal")
        if relay is not None and relay.view_bundle_id not in (None, bundle_id):
            # The stored view names another bundle: a client must load the final display in full (design Decision 7).
            logger.warning("The CAD bundle view is of another bundle than the build's.",
                           event="cad_bundle.view_bundle_mismatch", view_bundle_digest=relay.view_bundle_id,
                           bundle_digest=bundle_id)
            view_equals_final = False
        prefix = bundle_prefix(claim, bundle_id, claim.generation)
        paths = {DISPLAY_OBJECT: f"{prefix}/{DISPLAY_OBJECT}", RETAINED_OBJECT: f"{prefix}/{RETAINED_OBJECT}"}
        sizes = {DISPLAY_OBJECT: int(answer["displayBytes"]), RETAINED_OBJECT: int(answer["retainedBytes"])}
        objects = {paths[DISPLAY_OBJECT]: (Path(answer["displayGz"]), _CONTENT_TYPE),
                   paths[RETAINED_OBJECT]: (Path(answer["pack"]), _CONTENT_TYPE)}
        # The exact digest rides in counts (decouple-cad-bundle-identity; decision 14): no new column or grant.
        counts = {**(answer.get("counts") or {}), "exactDigest": answer["exactDigest"]}
        if answer.get("definitionsPath"):
            # One more object of this attempt, uploaded with the others; its length rides in counts too.
            paths[DEFINITIONS_OBJECT] = f"{prefix}/{DEFINITIONS_OBJECT}"
            sizes[DEFINITIONS_OBJECT] = counts["definitionsBytes"] = int(answer["definitionsBytes"])
            objects[paths[DEFINITIONS_OBJECT]] = (Path(answer["definitionsPath"]), _CONTENT_TYPE)
        if answer.get("deviationPath"):
            # deliver-cad-deviation-sidecar: uploaded with the others before ready; `counts.deviationBytes` tells the
            # read and the query runtime that the served bundle has one.
            paths[DEVIATION_OBJECT] = f"{prefix}/{DEVIATION_OBJECT}"
            sizes[DEVIATION_OBJECT] = counts["deviationBytes"] = int(answer["deviationBytes"])
            objects[paths[DEVIATION_OBJECT]] = (Path(answer["deviationPath"]), _CONTENT_TYPE)
        try:
            self._store(objects)
        except ProcessingError as error:
            outcome = measured(self._failed(error, work_kind=claim.work_kind))
            outcome.uploaded_prefix = prefix
            return outcome
        except Exception as error:  # noqa: BLE001
            logger.warning("CAD bundle upload failed.", event="cad_bundle.upload_failed", error=error)
            outcome = measured(CadBundleOutcome.failed(ErrorCode.STORAGE_UPLOAD_FAILED,
                                                       "The CAD bundle could not be stored.", retryable=True,
                                                       work_kind=claim.work_kind))
            outcome.uploaded_prefix = prefix
            return outcome
        stages["upload"] = monotonic() - uploaded_at
        # Only the display file stays, for the thumbnail after ready; the worker removes it when that is done.
        _keep_display(work, Path(answer["display"]))
        contract = dict(answer["contract"])
        metrics: dict[str, Any] = {"counts": dict(answer.get("counts") or {})}
        if answer.get("definitions"):
            metrics["definitions"] = dict(answer["definitions"])
        return measured(CadBundleOutcome(
            status=CadBundleStatus.READY, work_kind=claim.work_kind, bundle_digest=bundle_id,
            digest_inputs=contract, generation=claim.generation, paths=paths,
            sizes=sizes,
            counts=counts,
            kernel={"kernelPackages": contract.get("kernelPackages"), "kernelBuilds": contract.get("kernelBuilds")},
            source_units=answer.get("sourceUnits"), author_system=answer.get("authorSystem"),
            converter_version=contract.get("converterVersion"),
            metrics=metrics,
            uploaded_prefix=prefix,
            work_dir=work,
            view_equals_final=view_equals_final if isinstance(view_equals_final, bool) else None,
        ))

    def _relay(self, claim: CadBundleClaim, out: Path, box: LiveBox) -> LiveRelay:
        """One attempt's relay (publish-cad-view-before-index, design Decision 3): it reads the child's live file in
        `out`, keeps the progress in `box`, and uploads the view on the upload pool, new under the attempt's own
        prefix, typed as the display. The path comes from the claim and the view's bundle id, never from the file."""

        def object_path(bundle_id: str) -> tuple[str, str]:
            return (bundle_prefix(claim, bundle_id, claim.generation),
                    view_object_path(claim.organization_id, claim.file_version_id, bundle_id, claim.generation))

        def store(local: Path, storage_path: str) -> int:
            data = local.read_bytes()
            self._upload_storage().upload_new_to_bucket(PROCESSING_ARTIFACTS_BUCKET, storage_path, data,
                                                        content_type=_CONTENT_TYPE)
            return len(data)

        return LiveRelay(out, box, object_path=object_path, store=store, submit=self._uploads.submit, logger=logger)

    @staticmethod
    def _failed(error: ProcessingError, *, work_kind: str) -> CadBundleOutcome:
        code = error.code
        retryable = code not in _TERMINAL_CODES and (code in STORAGE_RETRYABLE_CODES
                                                     or code == ErrorCode.CAD_BUNDLE_BUILD_FAILED)
        return CadBundleOutcome.failed(code, _first_line(error.message), retryable=retryable, work_kind=work_kind)

    # -- shared --------------------------------------------------------------------------

    def _download(self, bucket: str, path: str, target: Path) -> Path:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(self._storage.download_from_bucket(bucket, path))
        return target

    def _store(self, objects: Mapping[str, tuple[Path, str]]) -> None:
        """Upload each `{storage path: (local file, content type)}` at once on the upload threads (design
        Decision 3), each new under the attempt's own prefix (`upsert: false`). Waits for every upload, so a
        failed attempt's clean-up sees all it stored, then raises the first failure."""
        futures = [self._uploads.submit(self._store_one, path, local, content_type)
                   for path, (local, content_type) in objects.items()]
        errors = [error for future in futures if (error := future.exception()) is not None]
        if errors:
            raise errors[0]

    def _store_one(self, storage_path: str, local: Path, content_type: str) -> None:
        self._upload_storage().upload_new_to_bucket(PROCESSING_ARTIFACTS_BUCKET, storage_path, local.read_bytes(),
                                                    content_type=content_type)

    def _upload_storage(self) -> SupabaseStorageService:
        """This upload thread's own storage client, built on its first upload and kept for the process's life."""
        storage = getattr(self._upload_thread, "storage", None)
        if storage is None:
            factory = self._upload_storage_factory
            storage = self._upload_thread.storage = factory() if factory is not None else self._storage
        return storage

    # -- the thumbnail, after ready (plan S2.2) ---------------------------------------------

    def store_thumbnail(self, claim: CadBundleClaim, outcome: CadBundleOutcome,
                        interrupt: threading.Event | None = None) -> tuple[str, int]:
        """Render a ready build's kept display file into `thumbnail.png` in its own process (kind
        `cad_thumbnail`, the post-ready deadline + 5 s, the build's memory cap), then upload it beside the
        bundle's objects: (its path, its bytes). A set `interrupt` kills the render (a shutdown). Raises
        ThumbnailSkipped with the reason: `shutdown`, `timeout` or `error`."""
        assert outcome.work_dir is not None and outcome.uploaded_prefix is not None
        work = outcome.work_dir
        png = work / THUMBNAIL_OBJECT
        deadline = post_ready_seconds(self._settings)
        try:
            run_in_occ_subprocess(
                render_thumbnail_file, str(work / DISPLAY_FILE), str(png), deadline,
                timeout_s=deadline + 5.0, work_dir=work, crash_error_code=ErrorCode.CAD_BUNDLE_BUILD_FAILED,
                label=f"cad thumbnail {claim.file_version_id}", kind="cad_thumbnail",
                max_rss_mb=float(self._settings.cad_bundle_max_rss_mb) or None,
                rss_error_code=ErrorCode.CAD_BUNDLE_TOO_LARGE, timeout_error_code=ErrorCode.CAD_BUNDLE_TIMEOUT,
                interrupt=interrupt,
            )
        except ProcessingError as error:
            reason = {ErrorCode.JOB_INTERRUPTED: "shutdown", ErrorCode.CAD_BUNDLE_TIMEOUT: "timeout"}.get(
                error.code, "error")
            raise ThumbnailSkipped(reason, str(error.code)) from None
        except Exception as error:  # noqa: BLE001 - the bundle stays ready without a thumbnail
            raise ThumbnailSkipped("error") from error
        path = f"{outcome.uploaded_prefix}/{THUMBNAIL_OBJECT}"
        try:
            self._store({path: (png, _PNG_CONTENT_TYPE)})
        except ProcessingError as error:
            raise ThumbnailSkipped("error", str(error.code)) from None
        except Exception as error:  # noqa: BLE001
            raise ThumbnailSkipped("error", str(ErrorCode.STORAGE_UPLOAD_FAILED)) from error
        return path, png.stat().st_size

    def remove_object(self, path: str) -> None:
        """Delete one stored object: a thumbnail whose attach was fenced out (never its bundle's objects)."""
        self._storage.delete_from_bucket(PROCESSING_ARTIFACTS_BUCKET, [path])

    @staticmethod
    def remove_work(outcome: CadBundleOutcome) -> None:
        """Remove a ready build's kept work directory, once its thumbnail is done or skipped."""
        if outcome.work_dir is not None:
            shutil.rmtree(outcome.work_dir, ignore_errors=True)

    def supersede(self, claim: CadBundleClaim, current_prefix: str) -> int:
        """Remove every `cad/` object of this file version outside the current prefix, including
        objects under the same digest from other generations. Never touches the current prefix."""
        keep = current_prefix.rstrip("/") + "/"
        objects = self._storage.list_prefix_objects(PROCESSING_ARTIFACTS_BUCKET, claim.cad_prefix)
        stale = [path for path in objects if not path.startswith(keep)
                 and path.startswith(claim.cad_prefix + "/")]
        for start in range(0, len(stale), 100):
            self._storage.delete_from_bucket(PROCESSING_ARTIFACTS_BUCKET, stale[start:start + 100])
        return len(stale)

    def discard(self, prefix: str) -> None:
        """Best-effort removal of one attempt's own objects (its generation prefix is unique)."""
        try:
            objects = self._storage.list_prefix_objects(PROCESSING_ARTIFACTS_BUCKET, prefix)
        except Exception:  # noqa: BLE001 - supersession clean-up catches what is left
            return
        if objects:
            self._storage.delete_from_bucket(PROCESSING_ARTIFACTS_BUCKET, objects)


def _first_line(message: str | None) -> str:
    return (message or "CAD bundle build failed.").splitlines()[0][:500]


def _copied_counts(counts: Any) -> Any:
    """A twin's counts as a copy stores them: whole, but for `viewEqualsFinal`, which describes a view the copy never
    published (publish-cad-view-before-index, Deviation 3)."""
    if isinstance(counts, Mapping) and "viewEqualsFinal" in counts:
        return {key: value for key, value in counts.items() if key != "viewEqualsFinal"}
    return counts


def _keep_display(work: Path, display: Path) -> None:
    """A ready build's work directory pruned to its display file, moved to `{work}/display.bin` (design
    Decision 5): the source, the bundle directory and the two uploaded objects go at once."""
    os.replace(display, work / DISPLAY_FILE)
    for entry in work.iterdir():
        if entry.name != DISPLAY_FILE:
            if entry.is_dir():
                shutil.rmtree(entry, ignore_errors=True)
            else:
                entry.unlink(missing_ok=True)


# What a receipt over its limit drops, in order (drain-cad-worker-on-shutdown D5): the definition aggregates,
# whose sidecar holds the full data (per-definition-work-units, design Decision 20), then the counts, then the
# host identity, then the object sizes, then the stage times, which S0.1 reads, last (with a fallback build's
# `reuseFallback`); then only the minimal keys stay.
_RECEIPT_DROPS: tuple[tuple[str, ...], ...] = (
    (), ("definitions",), ("counts",), ("cpu", "converterProvenance"), ("bytes",), ("stagesSeconds", "reuseFallback"))
# `reuse` is restapi reuse-identical-cad-bundles' key, kept when present (row 16's M1 script excludes reuse copies by it).
_MINIMAL_RECEIPT = ("attempt", "generation", "workKind", "outcome", "errorCode", "durationMs", "interruptedRequeues",
                    "reuse")


def receipt_bytes(value: Mapping[str, Any]) -> int:
    """The size the database's 8 KiB CHECK measures (`octet_length(terminal_receipt::text)`): jsonb prints a space
    after every `:` and `,` and stores UTF-8."""
    return len(json.dumps(value, default=str, ensure_ascii=False).encode())


def receipt(claim: CadBundleClaim, outcome: CadBundleOutcome, duration_ms: int, *,
            interrupted_requeues: int | None = None, launch_type: str | None = None,
            cpu: Mapping[str, Any] | None = None, converter_provenance: Mapping[str, str] | None = None,
            limit: int = 8192) -> dict[str, Any]:
    """The terminal receipt: at most `limit` bytes of JSON, least useful detail dropped first.

    `interrupted_requeues` counts the times this queued build was returned to the queue by a shutdown
    (one more in an interrupted attempt's own receipt); `launch_type`, `cpu` and `converter_provenance`
    name the host and the converter (drain-cad-worker-on-shutdown D5). Unknown values are null.

    `viewPublishedMs` (the attempt's start, the origin of `durationMs`, to the accepted write that published its
    view) and `liveWrites` (the accepted live writes) are the worker's (publish-cad-view-before-index, design
    Decision 12); both null when the attempt published nothing."""
    full: dict[str, Any] = {
        "attempt": claim.attempt,
        "generation": str(claim.generation),
        "workKind": outcome.work_kind,
        "outcome": "interrupted" if outcome.is_interrupted else "noop" if outcome.noop else str(outcome.status),
        "durationMs": duration_ms,
        "bundleDigest": outcome.bundle_digest,
        "converterVersion": outcome.converter_version,
        "errorCode": outcome.error_code,
        "interruptedRequeues": interrupted_requeues,
        "peakRssMb": outcome.metrics.get("peakRssMb"),
        "childMaxRssMb": outcome.metrics.get("childMaxRssMb"),
        "spawnHiddenMs": outcome.metrics.get("spawnHiddenMs"),
        "viewPublishedMs": outcome.metrics.get("viewPublishedMs"),
        "liveWrites": outcome.metrics.get("liveWrites"),
        "launchType": launch_type,
        "cpu": dict(cpu) if cpu is not None else None,
        "bytes": outcome.sizes or None,
        "stagesSeconds": outcome.metrics.get("stagesSeconds"),
        "counts": outcome.metrics.get("counts"),
    }
    # per-definition-work-units: the four aggregates of the converter's sidecar, only when it had them.
    if outcome.metrics.get("definitions"):
        full["definitions"] = dict(outcome.metrics["definitions"])
    if converter_provenance:
        full["converterProvenance"] = dict(converter_provenance)
    # reuse-identical-cad-bundles: a copy names its twin (`terminal_receipt ? 'reuse'` tells a copy from a build,
    # so the key exists only on a copy); a build that tried a hint first names why it converted.
    if outcome.metrics.get("reuse"):
        full["reuse"] = dict(outcome.metrics["reuse"])
    if outcome.metrics.get("reuseFallback"):
        full["reuseFallback"] = outcome.metrics["reuseFallback"]
    for drops in _RECEIPT_DROPS:
        for key in drops:
            full.pop(key, None)
        if receipt_bytes(full) <= limit:
            return full
    return {key: full[key] for key in _MINIMAL_RECEIPT if key in full}
