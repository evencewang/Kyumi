from __future__ import annotations

import os
import re
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID

from dotenv import load_dotenv
from app.core.smtp_recipients import parse_smtp_recipients

load_dotenv()


DEFAULT_CORS_ALLOW_ORIGINS = (
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:4173",
    "http://127.0.0.1:4173",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
)


DEFAULT_MAIL_FROM = "Kyumi <no-reply@trykyumi.com>"
DEFAULT_UPDATES_MAIL_FROM = "Kyumi <updates@updates.trykyumi.com>"
SMTP_SECURITY_MODES = ("none", "starttls", "ssl")
# Presence room tickets (add-live-presence D3, D4): the environments a ticket can name, and the
# lease bounds the contract fixture pins (tests/fixtures/presence/ticket-contract.json).
PRESENCE_ENVIRONMENTS = ("local", "staging", "production")
PRESENCE_LEASE_DEFAULT_SECONDS = 300
PRESENCE_LEASE_MIN_SECONDS = 30
PRESENCE_LEASE_MAX_SECONDS = 3600


def _parse_origin(name: str, value: str) -> str:
    """A bare http(s) origin without a trailing slash, or "" when unset."""
    url = value.strip().rstrip("/")
    if not url:
        return ""
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.netloc or parts.path or parts.query or parts.fragment:
        raise RuntimeError(f"{name} must be an origin, e.g. https://api.trykyumi.com.")
    return url


def _parse_user_ids(value: str) -> frozenset[UUID]:
    """KYUMI_STAFF_USER_IDS: comma-separated Kyumi user ids."""
    ids: set[UUID] = set()
    for item in value.split(","):
        if not item.strip():
            continue
        try:
            ids.add(UUID(item.strip()))
        except ValueError:
            raise RuntimeError(
                "KYUMI_STAFF_USER_IDS must list user ids separated by commas."
            ) from None
    return frozenset(ids)


def _parse_app_url(value: str) -> str:
    """KYUMI_APP_URL as a bare origin without a trailing slash, or "" when unset."""
    url = value.strip().rstrip("/")
    if not url:
        return ""
    parts = urlsplit(url)
    if (
        parts.scheme not in ("http", "https")
        or not parts.netloc
        or parts.path
        or parts.query
        or parts.fragment
    ):
        raise RuntimeError(
            "KYUMI_APP_URL must be the app's origin, e.g. https://trykyumi.com."
        )
    return url


# The hosts a local run serves the app from (refine-product-analytics D1).
_LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})


def is_local_origin(url: str) -> bool:
    """Whether an app origin is unset or on a local host: localhost, 127.0.0.1, [::1] or a name
    ending in .localhost."""
    host = (urlsplit(url).hostname or "").lower() if url else ""
    return not host or host in _LOCAL_HOSTS or host.endswith(".localhost")


def _parse_smtp_security(value: str) -> str:
    mode = value.strip().lower() or "starttls"
    if mode not in SMTP_SECURITY_MODES:
        raise RuntimeError(
            f"KYUMI_SMTP_SECURITY must be one of: {', '.join(SMTP_SECURITY_MODES)}."
        )
    return mode


def _parse_presence_lease(value: str) -> int:
    """PRESENCE_LEASE_SECONDS clamped to 30-3600; unset or not a whole number means 300."""
    try:
        seconds = int(value.strip())
    except ValueError:
        return PRESENCE_LEASE_DEFAULT_SECONDS
    return min(PRESENCE_LEASE_MAX_SECONDS, max(PRESENCE_LEASE_MIN_SECONDS, seconds))


def _parse_presence_env(value: str) -> str:
    environment = value.strip().lower() or "local"
    if environment not in PRESENCE_ENVIRONMENTS:
        raise RuntimeError(
            f"PRESENCE_ENV must be one of: {', '.join(PRESENCE_ENVIRONMENTS)}."
        )
    return environment


def _parse_csv_env(value: str | None, default: tuple[str, ...]) -> list[str]:
    if value is None:
        return list(default)

    return [item.strip() for item in value.split(",") if item.strip()]


# A hosted project's API URL, exactly `https://<ref>.supabase.co` (a trailing slash allowed).
_HOSTED_SUPABASE_URL = re.compile(r"^https://([a-z0-9]+)\.supabase\.co/?$")


def supabase_storage_url(supabase_url: str, *, direct_host: bool) -> str:
    """The base URL upload storage talks to: a hosted project's direct Storage host
    (`https://<ref>.storage.supabase.co`, which Supabase recommends for large uploads) when
    `direct_host` is on, else `supabase_url` unchanged (local Supabase, custom domains).
    The `/storage/v1` path is the same on both hosts."""
    match = _HOSTED_SUPABASE_URL.fullmatch(supabase_url)
    if direct_host and match is not None:
        return f"https://{match.group(1)}.storage.supabase.co"
    return supabase_url


def _require_env(key: str) -> str:
    value = os.getenv(key)
    if not value:
        raise RuntimeError(
            f"Required environment variable '{key}' is missing or empty."
        )
    return value


class Settings:
    def __init__(self) -> None:
        repo_root = Path(__file__).resolve().parents[2]

        self.app_name = os.getenv("KYUMI_APP_NAME", "Kyumi Model Processing API")
        self.api_prefix = os.getenv("KYUMI_API_PREFIX", "/v1")
        self.data_dir = Path(os.getenv("KYUMI_DATA_DIR", repo_root / "data")).resolve()
        self.temp_dir = self.data_dir / "tmp"
        # Tessellation accuracy. `cad_linear_deflection` is the absolute chord error (mm)
        # used as a fallback / when mode == "absolute". In the default "adaptive" mode the
        # linear deflection is derived from each model's bounding-box diagonal
        # (diagonal * ratio, clamped to [min, max]) so large assemblies are not tessellated
        # at the same fine absolute tolerance as a small part - which is what caused huge
        # triangle counts and slow processing on big STEP files (e.g. the drone).
        self.cad_linear_deflection = float(
            os.getenv("KYUMI_CAD_LINEAR_DEFLECTION", "0.05")
        )
        self.cad_angular_deflection = float(
            os.getenv("KYUMI_CAD_ANGULAR_DEFLECTION", "0.5")
        )
        self.cad_deflection_mode = (
            os.getenv("KYUMI_CAD_DEFLECTION_MODE", "adaptive").strip().lower()
        )
        self.cad_deflection_ratio = float(
            os.getenv("KYUMI_CAD_DEFLECTION_RATIO", "0.001")
        )
        self.cad_linear_deflection_min = float(
            os.getenv("KYUMI_CAD_LINEAR_DEFLECTION_MIN", "0.02")
        )
        self.cad_linear_deflection_max = float(
            os.getenv("KYUMI_CAD_LINEAR_DEFLECTION_MAX", "2.0")
        )
        self.cors_allow_origins = _parse_csv_env(
            os.getenv("KYUMI_CORS_ALLOW_ORIGINS"),
            default=DEFAULT_CORS_ALLOW_ORIGINS,
        )

        self.supabase_url = os.getenv("KYUMI_PUBLIC_URL") or _require_env("SUPABASE_URL")
        self.identity_service_url = os.getenv("KYUMI_IDENTITY_URL", "")
        self.identity_signing_key = os.getenv("AUTH_SIGNING_SECRET", "")
        # Upload storage only (grants, draft previews, object info, hash reads, copies and
        # removals) uses the direct Storage host; signed artifact and bundle links, and the
        # supabase-py client, stay on SUPABASE_URL (speed-up-upload-storage Decision 3).
        # "false" is the off-switch.
        self.storage_direct_host = (
            os.getenv("KYUMI_STORAGE_DIRECT_HOST", "true").strip().lower() != "false"
        )
        self.supabase_storage_url = supabase_storage_url(
            self.supabase_url, direct_host=self.storage_direct_host
        )
        upload_generation = os.getenv("KYUMI_ISSUE_UPLOAD_GENERATION", "").strip()
        self.issue_upload_generation = UUID(upload_generation) if upload_generation else None
        self.supabase_service_role_key = os.getenv("KYUMI_STORAGE_SERVICE_KEY") or _require_env("SUPABASE_SERVICE_ROLE_KEY")
        self.database_url = os.getenv("DATABASE_URL", "")

        # User-facing backend services connect directly through the restricted
        # application runtime role.
        self.runtime_database_url = os.getenv("DATABASE_RUNTIME_URL", "").strip()
        self.runtime_database_role = os.getenv(
            "DATABASE_RUNTIME_ROLE", "app_runtime"
        ).strip()
        self.runtime_database_pool_size = max(
            1, int(os.getenv("DATABASE_RUNTIME_POOL_SIZE", "5"))
        )
        self.runtime_database_max_overflow = max(
            0, int(os.getenv("DATABASE_RUNTIME_MAX_OVERFLOW", "5"))
        )
        self.runtime_database_pool_timeout_seconds = max(
            0.1, float(os.getenv("DATABASE_RUNTIME_POOL_TIMEOUT_SECONDS", "5"))
        )
        self.runtime_database_statement_timeout_ms = max(
            1, int(os.getenv("DATABASE_RUNTIME_STATEMENT_TIMEOUT_MS", "30000"))
        )
        self.runtime_database_lock_timeout_ms = max(
            1, int(os.getenv("DATABASE_RUNTIME_LOCK_TIMEOUT_MS", "5000"))
        )
        self.runtime_database_idle_transaction_timeout_ms = max(
            1, int(os.getenv("DATABASE_RUNTIME_IDLE_TRANSACTION_TIMEOUT_MS", "30000"))
        )
        self.runtime_database_drain_timeout_seconds = max(
            0.1, float(os.getenv("DATABASE_RUNTIME_DRAIN_TIMEOUT_SECONDS", "15"))
        )

        # Deployment root secret for authorized event cursors and
        # domain-derived Product Structure version signatures. Startup
        # requires at least 32 characters. An empty dispatcher URL leaves
        # retained outbox rows readable without starting claim workers.
        self.event_cursor_secret = os.getenv("EVENT_CURSOR_SECRET", "").strip()
        self.event_retention_seconds = max(
            60, int(os.getenv("EVENT_RETENTION_SECONDS", str(7 * 24 * 60 * 60)))
        )
        self.event_stream_batch_size = min(
            500, max(1, int(os.getenv("EVENT_STREAM_BATCH_SIZE", "100")))
        )
        self.event_stream_poll_seconds = max(
            0.1, float(os.getenv("EVENT_STREAM_POLL_SECONDS", "1"))
        )
        self.event_stream_heartbeat_seconds = max(
            5.0, float(os.getenv("EVENT_STREAM_HEARTBEAT_SECONDS", "15"))
        )
        self.event_dispatcher_database_url = os.getenv(
            "EVENT_DISPATCHER_DATABASE_URL", ""
        ).strip()
        self.event_dispatcher_lease_seconds = max(
            5, int(os.getenv("EVENT_DISPATCHER_LEASE_SECONDS", "30"))
        )
        self.event_dispatcher_batch_size = min(
            500, max(1, int(os.getenv("EVENT_DISPATCHER_BATCH_SIZE", "100")))
        )
        self.event_dispatcher_max_attempts = max(
            1, int(os.getenv("EVENT_DISPATCHER_MAX_ATTEMPTS", "10"))
        )

        self.processing_concurrency_limit = max(
            1, int(os.getenv("PROCESSING_CONCURRENCY_LIMIT", "3"))
        )
        self.processing_worker_database_url = os.getenv(
            "PROCESSING_WORKER_DATABASE_URL", ""
        ).strip()
        self.processing_worker_lease_seconds = max(
            15, int(os.getenv("PROCESSING_WORKER_LEASE_SECONDS", "120"))
        )
        self.processing_worker_heartbeat_seconds = min(
            max(5, self.processing_worker_lease_seconds // 2),
            max(5, int(os.getenv("PROCESSING_WORKER_HEARTBEAT_SECONDS", "30"))),
        )
        self.processing_worker_poll_seconds = max(
            0.1, float(os.getenv("PROCESSING_WORKER_POLL_SECONDS", "1"))
        )
        self.processing_worker_max_attempts = max(
            1, int(os.getenv("PROCESSING_WORKER_MAX_ATTEMPTS", "3"))
        )
        self.processing_worker_drain_seconds = max(
            1.0, float(os.getenv("PROCESSING_WORKER_DRAIN_SECONDS", "30"))
        )
        self.processing_artifact_url_seconds = min(
            3600, max(60, int(os.getenv("PROCESSING_ARTIFACT_URL_SECONDS", "900")))
        )

        self.report_worker_database_url = os.getenv(
            "REPORT_WORKER_DATABASE_URL", ""
        ).strip()
        self.report_worker_lease_seconds = max(
            15, int(os.getenv("REPORT_WORKER_LEASE_SECONDS", "120"))
        )
        self.report_worker_heartbeat_seconds = min(
            max(5, self.report_worker_lease_seconds // 2),
            max(5, int(os.getenv("REPORT_WORKER_HEARTBEAT_SECONDS", "30"))),
        )
        self.report_worker_poll_seconds = max(
            0.1, float(os.getenv("REPORT_WORKER_POLL_SECONDS", "0.5"))
        )
        self.report_worker_concurrency_limit = max(
            1, int(os.getenv("REPORT_WORKER_CONCURRENCY_LIMIT", "2"))
        )
        self.report_worker_max_attempts = max(
            1, int(os.getenv("REPORT_WORKER_MAX_ATTEMPTS", "3"))
        )
        self.report_worker_drain_seconds = max(
            1.0, float(os.getenv("REPORT_WORKER_DRAIN_SECONDS", "30"))
        )
        # Wall-clock budget for one flat display/proxy conversion in its OCC worker
        # child (see occ_subprocess.py); on expiry the child is killed and the durable
        # worker records a terminal failure.
        self.occ_timeout_seconds = max(
            1, int(os.getenv("KYUMI_OCC_TIMEOUT_SECONDS", "540"))
        )

        # Immediate kill switch: refuses every Product Structure write. (The
        # rollout flags that sat beside it, dual write, the shadow comparisons
        # and revisionless project creation, are removed by the rebuild.)
        self.product_structure_writes_disabled = (
            os.getenv("PRODUCT_STRUCTURE_WRITES_DISABLED", "false").strip().lower()
            == "true"
        )
        # Assembly extraction is a parallel durable STEP pipeline. The feature flag
        # gates new extraction enqueueing while previously-produced rows remain readable.
        # The frontend half is VITE_ASSEMBLY_VIEW_ENABLED in kyumi-app.
        self.assembly_view_enabled = (
            os.getenv("ASSEMBLY_VIEW_ENABLED", "false").strip().lower() == "true"
        )
        self.assembly_worker_database_url = os.getenv(
            "ASSEMBLY_WORKER_DATABASE_URL", ""
        ).strip()
        self.assembly_worker_lease_seconds = max(
            15, int(os.getenv("ASSEMBLY_WORKER_LEASE_SECONDS", "120"))
        )
        self.assembly_worker_heartbeat_seconds = min(
            max(5, self.assembly_worker_lease_seconds // 2),
            max(5, int(os.getenv("ASSEMBLY_WORKER_HEARTBEAT_SECONDS", "30"))),
        )
        self.assembly_worker_poll_seconds = max(
            0.1, float(os.getenv("ASSEMBLY_WORKER_POLL_SECONDS", "0.5"))
        )
        self.assembly_worker_max_attempts = max(
            1, int(os.getenv("ASSEMBLY_WORKER_MAX_ATTEMPTS", "3"))
        )
        self.assembly_worker_drain_seconds = max(
            1.0, float(os.getenv("ASSEMBLY_WORKER_DRAIN_SECONDS", "30"))
        )
        # Deliberately its own concurrency budget: sharing the display/proxy semaphore would
        # re-couple the flows and let one starve the other. The limits short-circuit
        # pathological assemblies to a failed extraction instead of starving the worker pool.
        self.assembly_concurrency_limit = max(
            1, int(os.getenv("ASSEMBLY_CONCURRENCY_LIMIT", "2"))
        )
        # Wall-clock budget for one assembly extraction in its OCC worker child.
        # Free-standing (model_structure_extractions has no stale sweeper — recovery is the
        # child timeout plus startup reconciliation), so it can exceed the flat budget.
        self.assembly_timeout_seconds = max(
            1, int(os.getenv("KYUMI_ASSEMBLY_TIMEOUT_SECONDS", "900"))
        )
        self.assembly_max_instances = int(
            os.getenv("KYUMI_ASSEMBLY_MAX_INSTANCES", "20000")
        )
        self.assembly_max_unique_geometries = int(
            os.getenv("KYUMI_ASSEMBLY_MAX_UNIQUE_GEOMETRIES", "1000")
        )
        self.assembly_max_tree_depth = int(
            os.getenv("KYUMI_ASSEMBLY_MAX_TREE_DEPTH", "64")
        )
        self.assembly_max_manifest_bytes = int(
            os.getenv("KYUMI_ASSEMBLY_MAX_MANIFEST_BYTES", str(32 * 1024 * 1024))
        )
        # Manifests larger than this are served as a signed URL instead of inlined in the
        # read endpoint's JSON response.
        self.assembly_manifest_inline_max_bytes = int(
            os.getenv("KYUMI_ASSEMBLY_MANIFEST_INLINE_MAX_BYTES", str(2 * 1024 * 1024))
        )
        # Per-component proxy LODs are only generated for components whose display mesh
        # exceeds this face count; light components skip the proxy entirely.
        self.assembly_proxy_face_threshold = int(
            os.getenv("KYUMI_ASSEMBLY_PROXY_FACE_THRESHOLD", "20000")
        )

        # CAD bundles (add-cad-bundle-foundation): a durable STEP job beside the flat and
        # model-structure flows, run as assembly_worker (ASSEMBLY_WORKER_DATABASE_URL) and
        # independent of ASSEMBLY_VIEW_ENABLED. Disabled by default; the lease, heartbeat,
        # poll and drain timings are the assembly worker's. Independent of the flat
        # KYUMI_CAD_* tessellation settings (the display-v1 profile is a code constant).
        self.cad_bundle_enabled = (
            os.getenv("CAD_BUNDLE_ENABLED", "false").strip().lower() == "true"
        )
        # CC49 (cad-lab-port-v2 3.4): CAD_BUNDLE_ENABLED keeps the read route and the enqueue;
        # this switch alone decides whether this process also claims and converts. The API
        # task pins it false once the conversion service (app.workers.cad_conversion) runs, so
        # builds are claimed by one or more conversion tasks, each at concurrency 1; claims are
        # lease-fenced (run-cad-conversion-service, ending C13). The runner ignores it.
        self.cad_bundle_worker_in_api = (
            os.getenv("CAD_BUNDLE_WORKER_IN_API", "true").strip().lower() == "true"
        )
        self.cad_bundle_concurrency_limit = max(
            1, int(os.getenv("CAD_BUNDLE_CONCURRENCY_LIMIT", "1"))
        )
        # The CPUs a conversion task may use (run-cad-conversion-service, design Decision 2; plan §3
        # "Pool sizing"), never os.cpu_count(). Kept as text: the runner parses and checks it
        # (app/services/cad_bundle/cpu_budget.py) and refuses to start on a bad value; unset means
        # the concurrency limit. The API process never validates it; while its in-process worker
        # converts, each build takes its share of it (cpu_budget.build_share: 1 when unset).
        self.cad_bundle_cpu_budget = os.getenv("CAD_BUNDLE_CPU_BUDGET", "").strip() or None
        self.cad_bundle_timeout_seconds = max(
            1, int(os.getenv("KYUMI_CAD_BUNDLE_TIMEOUT_SECONDS", "600"))
        )
        self.cad_bundle_max_attempts = max(
            1, int(os.getenv("CAD_BUNDLE_MAX_ATTEMPTS", "2"))
        )
        # A build a shutdown interrupts goes back to the queue with its attempt refunded at most this
        # many times per queued build; later interruptions count (drain-cad-worker-on-shutdown D3).
        self.cad_bundle_max_interrupt_refunds = max(
            0, int(os.getenv("CAD_BUNDLE_MAX_INTERRUPT_REFUNDS", "3"))
        )
        self.cad_bundle_max_defer_seconds = max(
            0, int(os.getenv("CAD_BUNDLE_MAX_DEFER_SECONDS", "0"))  # 0 since cad-lab-port-v2 3.5
        )
        # guard-cad-bundle-rekey-rollouts (design Decision 3): the rebuild of a ready bundle that went stale (a
        # converter re-key) is claimable only this many seconds after it is queued, so first imports are claimed
        # ahead of a re-key's rebuilds; clamped to 0-3600, and 0 makes it claimable at once. A re-key may raise
        # it to 300-600 s (docs/runbooks/cad-bundle-rekey-rollout.md).
        self.cad_bundle_stale_requeue_delay_seconds = min(
            3600, max(0, int(os.getenv("CAD_BUNDLE_STALE_REQUEUE_DELAY_SECONDS", "120")))
        )
        # Resident-memory cap of one build child; 0 disables the watchdog. 2000 MB is provisional
        # (Gate 0: worst display-v1 peak 707 MB native) until the task 10.2 Fargate run.
        self.cad_bundle_max_rss_mb = max(
            0, int(os.getenv("KYUMI_CAD_BUNDLE_MAX_RSS_MB", "2000"))
        )
        # The bundle thumbnail's render deadline (cad-lab-port-v2 3.8): past it the bundle is
        # served without a picture; 0 disables the deadline.
        self.cad_thumbnail_timeout_seconds = max(
            0.0, float(os.getenv("KYUMI_CAD_THUMBNAIL_TIMEOUT_SECONDS", "60"))
        )
        # reuse-identical-cad-bundles: an identical re-upload in the same organisation copies a
        # readable twin's bundle instead of converting. The operators' kill switch; on by default.
        self.cad_bundle_reuse_enabled = (
            os.getenv("CAD_BUNDLE_REUSE_ENABLED", "true").strip().lower() == "true"
        )
        # publish-cad-view-before-index (design Decision 9): the first build of a file version publishes its
        # view display while it still indexes, so the model can be opened before the bundle is ready. The
        # worker's switch, on by default; "false" makes every build publish at ready only, as before. The
        # bundle read needs none: without live writes it has nothing to offer.
        self.cad_bundle_view_first_enabled = (
            os.getenv("CAD_BUNDLE_VIEW_FIRST_ENABLED", "true").strip().lower() == "true"
        )
        # long-poll-cad-bundle-read (design Decision 4): the bundle reads one API process holds while
        # they wait for a change (the rest answer at once), and the longest hold; "0" turns holding off.
        self.cad_bundle_long_poll_max_waiters = min(
            64, max(0, int(os.getenv("CAD_BUNDLE_LONG_POLL_MAX_WAITERS", "16")))
        )
        self.cad_bundle_long_poll_max_wait_seconds = min(
            10, max(0, int(os.getenv("CAD_BUNDLE_LONG_POLL_MAX_WAIT_SECONDS", "10")))
        )

        # Geometry queries (add-cad-bundle-queries): the public Measure route in front of the
        # internal geometry query service. Disabled by default (the route answers 404
        # cad_query_disabled and the bundle read advertises no query operation). When enabled,
        # startup requires the service URL and the channel secret shared with the service (at
        # least 32 characters, never EVENT_CURSOR_SECRET; docs/cad-geometry-query.md).
        self.cad_query_enabled = (
            os.getenv("CAD_QUERY_ENABLED", "false").strip().lower() == "true"
        )
        self.cad_query_service_url = os.getenv("CAD_QUERY_SERVICE_URL", "").strip()
        self.cad_query_hmac_secret = os.getenv("CAD_QUERY_HMAC_SECRET", "")
        # deliver-cad-deviation-sidecar (Deviation 4): send the served bundle's deviation sidecar to the query service
        # as `sources.deviationUrl`. Off by default: a query service older than this change refuses the source, so
        # the switch goes on only once the prod query service runs this change (expand, then send).
        self.cad_query_deviation_enabled = (
            os.getenv("CAD_QUERY_DEVIATION_ENABLED", "false").strip().lower() == "true"
        )

        # Live presence (add-live-presence D3, D4): the API mints short-lived ES256 room tickets that
        # the realtime relay verifies against pinned public keys. The key is base64 of a PKCS8 PEM
        # P-256 private key (scripts/presence_signing_key.py makes one), read and parsed only when
        # the first ticket is minted, never logged. Presence is configured only with the key, its kid
        # and the relay URL all set; otherwise the ticket route answers 404 and the app shows no
        # presence. The environment names the ticket's issuer and audience, so a staging ticket
        # never opens a production room.
        self.presence_lease_seconds = _parse_presence_lease(
            os.getenv("PRESENCE_LEASE_SECONDS", "")
        )
        self.presence_signing_key = os.getenv("PRESENCE_SIGNING_KEY", "").strip()
        self.presence_signing_kid = os.getenv("PRESENCE_SIGNING_KID", "").strip()
        self.presence_env = _parse_presence_env(os.getenv("PRESENCE_ENV", ""))
        self.presence_realtime_url = os.getenv("PRESENCE_REALTIME_URL", "").strip()
        # Configured only with every part named, the environment included: a deployed API must never
        # fall back to `local` tickets that no deployed relay accepts.
        self.presence_configured = bool(
            self.presence_signing_key
            and self.presence_signing_kid
            and self.presence_realtime_url
            and os.getenv("PRESENCE_ENV", "").strip()
        )

        # Staging origin Access (KYU-335 Phase 2, task 4.3): with both set, every request except the
        # container's GET /health must carry a Cloudflare Access assertion for this Zero Trust team and
        # the origin application's audience (app/api/origin_access.py). Production sets neither; the
        # staging task definition cannot be rendered without them (deploy/staging/render_settings.py).
        self.origin_access_team = os.getenv("KYUMI_ORIGIN_ACCESS_TEAM", "").strip()
        self.origin_access_audience = os.getenv("KYUMI_ORIGIN_ACCESS_AUDIENCE", "").strip()
        if bool(self.origin_access_team) != bool(self.origin_access_audience):
            raise RuntimeError(
                "KYUMI_ORIGIN_ACCESS_TEAM and KYUMI_ORIGIN_ACCESS_AUDIENCE must both be set or both be empty."
            )
        if self.origin_access_team and not (
            re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", self.origin_access_team)
            and re.fullmatch(r"[0-9a-f]{64}", self.origin_access_audience)
        ):
            raise RuntimeError("KYUMI_ORIGIN_ACCESS_TEAM must be a team name and KYUMI_ORIGIN_ACCESS_AUDIENCE an AUD tag.")
        self.origin_access_enabled = bool(self.origin_access_team)

        # Organization invite email (#94): each new or re-sent org invite is mailed over
        # SMTP (Mailpit locally, the Cloudflare Email Service hosted) with a link to
        # KYUMI_APP_URL/org/invite/<token>. Off unless KYUMI_SMTP_HOST and KYUMI_APP_URL are
        # both set; off, invites are still created and the inviter copies the link.
        self.app_url = _parse_app_url(os.getenv("KYUMI_APP_URL", ""))
        self.smtp_host = os.getenv("KYUMI_SMTP_HOST", "").strip()
        self.smtp_port = int(os.getenv("KYUMI_SMTP_PORT", "587"))
        self.smtp_username = os.getenv("KYUMI_SMTP_USERNAME", "").strip()
        self.smtp_password = os.getenv("KYUMI_SMTP_PASSWORD", "")
        self.smtp_allowed_recipients = parse_smtp_recipients(os.getenv("KYUMI_SMTP_ALLOWED_RECIPIENTS", ""))
        self.smtp_security = _parse_smtp_security(
            os.getenv("KYUMI_SMTP_SECURITY", "starttls")
        )
        self.mail_from = os.getenv("KYUMI_MAIL_FROM", "").strip() or DEFAULT_MAIL_FROM
        self.invite_email_enabled = bool(self.smtp_host and self.app_url)

        # Email notifications (OpenSpec change email-notifications): topic-based email
        # (app/services/notification_topics.py). Product updates and service notices leave from
        # KYUMI_UPDATES_MAIL_FROM; Issue email, like invites, from KYUMI_MAIL_FROM. Staff are the
        # accounts listed in KYUMI_STAFF_USER_IDS, and every /v1/admin route answers 404 to anyone
        # else. Unsubscribe links are signed with EMAIL_UNSUBSCRIBE_SECRET (at least 32
        # characters, never EVENT_CURSOR_SECRET). Issue email waits NOTIFICATION_COALESCE_SECONDS
        # so further changes to the same Issue join it. The notification worker runs only when
        # SMTP, the app URL, the secret and NOTIFICATION_WORKER_DATABASE_URL are all set.
        self.updates_mail_from = (
            os.getenv("KYUMI_UPDATES_MAIL_FROM", "").strip() or DEFAULT_UPDATES_MAIL_FROM
        )
        # This API's own public origin, for the one-click List-Unsubscribe header (RFC 8058).
        # Unset, email still carries the footer link to the app's unsubscribe page.
        self.api_public_url = _parse_origin(
            "KYUMI_API_PUBLIC_URL", os.getenv("KYUMI_API_PUBLIC_URL", "")
        )
        self.staff_user_ids = _parse_user_ids(os.getenv("KYUMI_STAFF_USER_IDS", ""))
        self.email_unsubscribe_secret = os.getenv("EMAIL_UNSUBSCRIBE_SECRET", "").strip()
        if self.email_unsubscribe_secret and (
            len(self.email_unsubscribe_secret) < 32
            or self.email_unsubscribe_secret == self.event_cursor_secret
        ):
            raise RuntimeError(
                "EMAIL_UNSUBSCRIBE_SECRET must be at least 32 characters and differ from "
                "EVENT_CURSOR_SECRET."
            )
        self.notification_coalesce_seconds = min(
            3600, max(0, int(os.getenv("NOTIFICATION_COALESCE_SECONDS", "120")))
        )
        # Email addressed to one person (a mention, a task assignment) waits only this long, so it
        # arrives promptly while an edit made straight after still joins it.
        self.notification_direct_coalesce_seconds = min(
            3600, max(0, int(os.getenv("NOTIFICATION_DIRECT_COALESCE_SECONDS", "10")))
        )
        self.notification_worker_database_url = os.getenv(
            "NOTIFICATION_WORKER_DATABASE_URL", ""
        ).strip()
        self.notification_worker_lease_seconds = max(
            15, int(os.getenv("NOTIFICATION_WORKER_LEASE_SECONDS", "60"))
        )
        self.notification_worker_poll_seconds = max(
            0.5, float(os.getenv("NOTIFICATION_WORKER_POLL_SECONDS", "5"))
        )
        self.notification_worker_batch_size = min(
            100, max(1, int(os.getenv("NOTIFICATION_WORKER_BATCH_SIZE", "25")))
        )
        self.notification_worker_max_attempts = max(
            1, int(os.getenv("NOTIFICATION_WORKER_MAX_ATTEMPTS", "6"))
        )
        self.notification_email_enabled = bool(
            self.smtp_host
            and self.app_url
            and self.email_unsubscribe_secret
            and self.notification_worker_database_url
        )
        # toldem jobs are independently enabled; existing notifications keep their
        # current transport until each caller is deliberately migrated.
        self.toldem_base_url = os.getenv("TOLDEM_BASE_URL", "").strip().rstrip("/")
        self.toldem_api_key = os.getenv("TOLDEM_API_KEY", "").strip()
        self.toldem_timeout_seconds = max(1.0, min(60.0, float(os.getenv("TOLDEM_TIMEOUT_SECONDS", "15"))))
        self.email_jobs_enabled = bool(
            self.toldem_base_url and self.toldem_api_key and self.api_public_url
            and self.app_url and self.email_unsubscribe_secret
        )
        if self.email_jobs_enabled and (
            self.presence_env == "staging" or os.getenv("KYUMI_ENV", "") in {"dev", "staging"}
        ) and not self.smtp_allowed_recipients:
            raise RuntimeError("Staging toldem requires a nonempty KYUMI_SMTP_ALLOWED_RECIPIENTS allowlist.")
        # Product analytics (OpenSpec change add-product-analytics): nothing is sent without a
        # project key. The key can only write events, so it is not a secret.
        self.posthog_api_key = os.getenv("POSTHOG_API_KEY", "").strip()
        self.posthog_host = (
            os.getenv("POSTHOG_HOST", "").strip() or "https://us.i.posthog.com"
        ).rstrip("/")
        # A local run sends nothing, even with a key (refine-product-analytics D1): without
        # KYUMI_APP_URL, or with one on a local host, analytics stays off unless
        # POSTHOG_ALLOW_LOCAL=true (a deliberate live check). The reminder follows it, so a local
        # run never marks a review reminded without sending it.
        self.posthog_allow_local = (
            os.getenv("POSTHOG_ALLOW_LOCAL", "").strip().lower() == "true"
        )
        self.product_analytics_enabled = bool(
            self.posthog_api_key
            and (self.posthog_allow_local or not is_local_origin(self.app_url))
        )
        self.account_review_alert_days = min(
            30, max(0, int(os.getenv("ACCOUNT_REVIEW_ALERT_DAYS", "3")))
        )
        self.account_review_reminder_enabled = bool(
            self.product_analytics_enabled and self.notification_worker_database_url
        )

        self.ai_api_base_url = os.getenv("AI_API_BASE_URL", "")
        self.ai_api_key = os.getenv("AI_API_KEY", "")
        self.ai_model = os.getenv("AI_MODEL", "gpt-5.3-codex-spark")

        # Vision/multimodal path for title-block extraction. Provider-pluggable:
        # "openai" (default) speaks the OpenAI-compatible `/chat/completions` + `image_url`
        # shape — the same protocol as the text path above; "anthropic" speaks the Messages
        # API. Kept independent of the text AI config so the two are tuned separately. An
        # empty `ai_vision_api_key` cleanly disables the vision path (degrade to text-only).
        self.ai_vision_provider = (
            os.getenv("AI_VISION_PROVIDER", "openai").strip().lower()
        )
        self.ai_vision_api_base_url = os.getenv(
            "AI_VISION_API_BASE_URL", "https://api.openai.com/v1"
        )
        self.ai_vision_api_key = os.getenv("AI_VISION_API_KEY", "")
        self.ai_vision_model = os.getenv("AI_VISION_MODEL", "gpt-4o")

        self.temp_dir.mkdir(parents=True, exist_ok=True)


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
