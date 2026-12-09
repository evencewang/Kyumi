"""Geometry queries: the API side of `POST /v1/files/{file_version_id}/cad-bundle/queries`
(add-cad-bundle-queries; cad-lab-port-v2 card 3.2b on the lab bundle, design D6, CC31).

Every request runs as the caller through the runtime role and its policies, in one transaction:

- the file version is resolved and `files.read` is decided per file, exactly like the bundle read;
- the bundle the read serves for the requested lab bundle id is located (its generation from
  `retained_path`), or the request is refused as stale;
- the bundle's retained pack link comes from a process-wide cache of signed links, and so does its deviation sidecar's
  when the served bundle has one and CAD_QUERY_DEVIATION_ENABLED is on (deliver-cad-deviation-sidecar);
- the lab's request is sent to the geometry query service as one signed query, and the lab's
  answer (a result or the lab's own failure) is returned unchanged.

Evence Wang's runtime (cad-port/implementation), reduced to the lab bundle's one object and the
lab's pass-through body.
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import time
from collections import OrderedDict, deque
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit
from uuid import UUID

from sqlalchemy import text

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.config import Settings
from app.core.constants import PROCESSING_ARTIFACTS_BUCKET
from app.core.observability import OperationalLogger
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import principal_transaction
from app.geometry_query.contract import CONTRACT_VERSION, LONG_OPERATIONS, QUERY_ENVELOPE_FIELDS
from app.geometry_query.signing import sign_headers
from app.repositories.files import FileRepository
from app.repositories.organization_project import OrganizationProjectRepository
from app.schemas.cad_query import CadQueryRequest
from app.services.cad_bundle import identity
from app.services.cad_bundle.execution import RETAINED_OBJECT
from app.services.cad_bundle_runtime import (
    _READ_ROW,
    _json_value,
    _source_from_row,
    decide,
    deviation_path,
    is_supported_source,
)
from app.services.guest_content_scope import require_guest_file_version, scope_file_version_policy
from app.services.content_urls import content_url_ttl
from app.services.processing_runtime import _RESOLVE_SOURCE

logger = OperationalLogger(__name__)

# Deadline classes (CC31, R4-4A): the total budget from receipt; the rest of the answer is the
# response itself. Quick operations answer within 10 s; properties and section cuts within 30 s.
TOTAL_SECONDS = 9.8
LONG_TOTAL_SECONDS = 30.0
# Below this, the service is not called at all.
MIN_CALL_SECONDS = 0.5
# The service answers this much before our own deadline.
SERVICE_MARGIN_SECONDS = 0.3
LINK_MIN_REMAINING_SECONDS = 120.0
LINK_CACHE_ENTRIES = 1024
RATE_LIMIT = 40
RATE_WINDOW_SECONDS = 10.0
QUERY_PATH = "/v1/query"
QUERY_ID = "q"
QUIET_LOGGERS = ("httpx", "httpcore")
# Service request-level codes (docs/cad-geometry-query.md); anything else is logged as "unknown".
SERVICE_CODES = ("bad_signature", "invalid_request", "kernel_mismatch", "busy", "not_ready",
                 "unavailable", "deadline")


def total_seconds(operation: str) -> float:
    return LONG_TOTAL_SECONDS if operation in LONG_OPERATIONS else TOTAL_SECONDS


# ---------------------------------------------------------------------------------------------
# Errors
# ---------------------------------------------------------------------------------------------

_STALE_MESSAGES = {
    "superseded": "The model changed since it was loaded. Reload it to measure.",
    "not_ready": "Measuring is not available for this model right now.",
    "kernel": "Measuring is not available until this model is rebuilt.",
}


def stale(reason: str) -> VersionedApiError:
    return VersionedApiError(409, "cad_bundle_stale", _STALE_MESSAGES[reason], {"reason": reason})


def unavailable(reason: str, retry_after: int) -> VersionedApiError:
    return VersionedApiError(
        503, "cad_query_unavailable", "Measuring is temporarily unavailable. Try again shortly.",
        {"reason": reason, "retryAfterSeconds": retry_after}, headers={"Retry-After": str(retry_after)})


def timed_out() -> VersionedApiError:
    return VersionedApiError(504, "cad_query_timeout", "Measuring took too long. Try again.")


def disabled() -> VersionedApiError:
    return VersionedApiError(404, "cad_query_disabled", "Geometry queries are not enabled.")


# ---------------------------------------------------------------------------------------------
# Currency: the bundle the read serves (serve-previous-cad-bundles, design Decision 4)
# ---------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class ServedBundle:
    digest: str
    generation: str
    kernel: dict[str, Any]
    retained_path: str
    # The served bundle's deviation sidecar, beside its pack, when its `counts` record one
    # (deliver-cad-deviation-sidecar, design Decision 6).
    deviation_path: str | None = None


def _generation(row: Mapping[str, Any], digest: str) -> tuple[str, str] | None:
    """The generation from `retained_path` (`…/cad/{digest}/{generation}/retained.pack`). The
    row's `generation` column is not used: a running claim overwrites it."""
    path = row.get("retained_path")
    if not isinstance(path, str) or not path:
        return None
    parts = path.split("/")
    if len(parts) < 4 or parts[-4:-2] != ["cad", digest] or parts[-1] != RETAINED_OBJECT:
        return None
    try:
        generation = str(UUID(parts[-2]))
    except ValueError:
        return None
    return generation, path


def _kernel(row: Mapping[str, Any]) -> dict[str, Any]:
    """The bundle's kernel identity for the service: the lab contract's `kernelPackages` and
    `kernelBuilds` from `digest_inputs` (CC19); empty (unknown) for a row without them."""
    inputs = _json_value(row.get("digest_inputs"))
    if isinstance(inputs, dict) and all(key in inputs for key in ("kernelPackages", "kernelBuilds")):
        return {"kernelPackages": inputs["kernelPackages"], "kernelBuilds": inputs["kernelBuilds"]}
    kernel = _json_value(row.get("kernel"))
    return dict(kernel) if isinstance(kernel, dict) else {}


def served_bundle(row: Mapping[str, Any] | None, *, supported: bool, basis: Mapping[str, Any],
                  requested_digest: str) -> ServedBundle:
    """The bundle the read serves for this lab bundle id, or 409 cad_bundle_stale.

    Served means the bundle read hands out its id and link, `ready` or `stale`, whatever job is
    queued, running or failed on its row (serve-previous-cad-bundles, design Decision 4). A rebuild
    or a failed rebuild does not stop measuring: queries use only the retained pack in model
    millimetres, whose path changes only when a build completes. A kernel bump is refused by the
    service itself (409 `kernel`)."""
    if not supported or row is None:
        raise stale("not_ready")
    decision = decide(row, supported=True, basis=basis)
    if not decision.links:
        raise stale("not_ready")
    digest = str(row.get("bundle_digest") or "")
    if digest != requested_digest:
        raise stale("superseded")
    located = _generation(row, digest)
    if located is None:
        raise stale("not_ready")
    generation, path = located
    return ServedBundle(digest=digest, generation=generation, kernel=_kernel(row), retained_path=path,
                        deviation_path=deviation_path(path) if row.get("deviation_bytes") is not None else None)


# ---------------------------------------------------------------------------------------------
# Process singletons
# ---------------------------------------------------------------------------------------------


class SignedLinkCache:
    """Signed Storage links to bundle objects, keyed by object path and requested lifetime.
    A link is reused while at least 120 s of its TTL remain. Authorization always
    runs before the cache is asked, so the cache never grants access."""

    def __init__(self, *, max_entries: int = LINK_CACHE_ENTRIES,
                 min_remaining_seconds: float = LINK_MIN_REMAINING_SECONDS,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._max_entries = max(1, max_entries)
        self._min_remaining = min_remaining_seconds
        self._clock = clock
        self._entries: OrderedDict[tuple[str, int], tuple[str, float]] = OrderedDict()

    def __len__(self) -> int:
        return len(self._entries)

    async def links(self, storage: Any, paths: Sequence[str], ttl: int) -> list[str]:
        now = self._clock()
        found: dict[str, str] = {}
        for path in paths:
            key = (path, ttl)
            entry = self._entries.get(key)
            if entry is not None and entry[1] - now >= self._min_remaining:
                self._entries.move_to_end(key)
                found[path] = entry[0]
        missing = [path for path in paths if path not in found]
        if missing:
            # Signing is a network call per object, run in a thread; a deadline cannot interrupt
            # a thread, so a late result is simply not awaited.
            signed = await asyncio.gather(
                *(asyncio.to_thread(storage.create_signed_url, PROCESSING_ARTIFACTS_BUCKET, path, expires_in=ttl)
                  for path in missing),
                return_exceptions=True)
            failure: BaseException | None = None
            for path, url in zip(missing, signed):
                if isinstance(url, BaseException):
                    failure = failure or url
                    continue
                found[path] = url
                self._entries[(path, ttl)] = (url, now + ttl)
                self._entries.move_to_end((path, ttl))
            while len(self._entries) > self._max_entries:
                self._entries.popitem(last=False)
            if failure is not None:
                raise failure
        return [found[path] for path in paths]


class CadQueryRateLimiter:
    """40 requests per 10 s per user in this API process (design Decision 6). The service's
    per-organization admission is the real bound. The check has no await inside, so the event
    loop serializes it without a lock."""

    def __init__(self, *, limit: int = RATE_LIMIT, window_seconds: float = RATE_WINDOW_SECONDS,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._limit = max(1, limit)
        self._window = max(0.001, window_seconds)
        self._clock = clock
        self._requests: dict[UUID, deque[float]] = {}
        self._last_sweep = clock()

    def __len__(self) -> int:
        return len(self._requests)

    def check(self, user_id: UUID) -> None:
        now = self._clock()
        cutoff = now - self._window
        if now - self._last_sweep >= self._window:
            self._last_sweep = now
            for idle in [user for user, entries in self._requests.items() if not entries or entries[-1] <= cutoff]:
                del self._requests[idle]
        entries = self._requests.setdefault(user_id, deque())
        while entries and entries[0] <= cutoff:
            entries.popleft()
        if len(entries) >= self._limit:
            wait = max(1, math.ceil(entries[0] + self._window - now))
            raise VersionedApiError(
                429, "cad_query_rate_limited", "Too many measuring requests. Try again shortly.",
                {"retryAfterSeconds": wait}, headers={"Retry-After": str(wait)})
        entries.append(now)


def quiet_library_logs() -> None:
    """httpx logs every request URL at INFO (the internal address, and Storage object paths)."""
    for name in QUIET_LOGGERS:
        logging.getLogger(name).setLevel(logging.WARNING)


class CadQueryClient:
    """The API's signed client for the geometry query service: one `httpx.AsyncClient` per
    process, created on first use, never following redirects, closed at shutdown."""

    def __init__(self, service_url: str, secret: str, *, transport: Any = None) -> None:
        self._url = service_url.strip().rstrip("/")
        self._secret = secret
        self._transport = transport
        self._client: Any = None
        quiet_library_logs()

    def _http(self) -> Any:
        if self._client is None:
            import httpx

            self._client = httpx.AsyncClient(follow_redirects=False, trust_env=False,
                                             transport=self._transport)
        return self._client

    async def post_query(self, body: bytes, request_id: str, remaining: float) -> Any:
        import httpx

        parts = urlsplit(self._url)
        if parts.scheme not in ("http", "https") or not parts.hostname:
            raise httpx.ConnectError("The geometry query service address is not configured.")
        headers = sign_headers(self._secret, "POST", QUERY_PATH, body, request_id)
        headers["Content-Type"] = "application/json"
        timeout = httpx.Timeout(connect=min(1.0, remaining), write=min(1.0, remaining),
                                pool=min(0.5, remaining), read=remaining)
        return await self._http().post(f"{self._url}{QUERY_PATH}", content=body, headers=headers,
                                       timeout=timeout)

    async def aclose(self) -> None:
        if self._client is not None:
            client, self._client = self._client, None
            await client.aclose()


# ---------------------------------------------------------------------------------------------
# The service
# ---------------------------------------------------------------------------------------------


class _ServiceFailure(Exception):
    def __init__(self, error: VersionedApiError, *, reason: str, code: str | None,
                 status: int | None, level: int) -> None:
        super().__init__(reason)
        self.error = error
        self.reason = reason
        self.code = code
        self.status = status
        self.level = level


@dataclass(frozen=True)
class CadQueryAnswer:
    """The lab's answer and the status it carries (200 when ok, 422 for the lab's own failure)."""

    status: int
    body: dict[str, Any]
    warm: bool


class CadQueryService:
    def __init__(
        self,
        database: RuntimeDatabase,
        settings: Settings,
        storage_service: Any,
        *,
        links: SignedLinkCache,
        client: CadQueryClient,
        limiter: CadQueryRateLimiter,
        basis_provider: Callable[[], Mapping[str, Any]] = identity.current_basis,
        organization_projects: OrganizationProjectRepository | None = None,
        files: FileRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
        total_seconds: float | None = None,
    ) -> None:
        self._database = database
        self._settings = settings
        self._storage = storage_service
        self._links = links
        self._client = client
        self._limiter = limiter
        self._basis_provider = basis_provider
        self._organization_projects = organization_projects or OrganizationProjectRepository()
        self._files = files or FileRepository(self._organization_projects)
        self._authorizer = authorizer or TransactionPolicyAuthorizer()
        self._total = total_seconds  # None: per operation class (CC31)

    async def query(self, principal: InteractiveUserPrincipal, file_version_id: UUID,
                    request: CadQueryRequest, *, received: float, request_id: str) -> CadQueryAnswer:
        """`received` is the event loop's time at receipt (`loop.time()`)."""
        loop = asyncio.get_running_loop()
        outcome, status, warm = "internal_error", 500, False
        try:
            if not self._settings.cad_query_enabled:
                raise disabled()
            self._limiter.check(principal.user_id)
            deadline = received + (self._total if self._total is not None else total_seconds(request.operation))
            try:
                async with asyncio.timeout_at(deadline):
                    bundle, organization_id, ttl = await self._resolve(principal, file_version_id, request.bundleId)
                    deviation: str | None = None
                    if bundle.deviation_path is not None and getattr(self._settings, "cad_query_deviation_enabled",
                                                                     False):
                        # Signed beside the pack, as its own call: its failure only leaves it out.
                        source, deviation = await asyncio.gather(
                            self._source(bundle.retained_path, ttl, request_id),
                            self._deviation_source(bundle.deviation_path, ttl, request_id))
                    else:
                        source = await self._source(bundle.retained_path, ttl, request_id)
                    answer = await self._call(organization_id, file_version_id, bundle, source, request,
                                              deadline, request_id, deviation)
            except TimeoutError:
                raise timed_out() from None
            result = answer["results"][0]
            body = {name: value for name, value in result.items() if name not in QUERY_ENVELOPE_FIELDS}
            ok = body.get("ok") is True
            status = 200 if ok else 422
            outcome = "ok" if ok else f"lab_{body.get('code')}"
            warm = answer["warm"] is True
            return CadQueryAnswer(status, body, warm)
        except VersionedApiError as error:
            outcome, status = error.code, error.status_code
            raise
        finally:
            logger.info("Geometry query request finished.", event="cad_query.route_finished",
                        status=status, outcome=outcome, warm=warm, request_id=request_id,
                        duration_ms=round((loop.time() - received) * 1000, 1))

    async def _resolve(self, principal: InteractiveUserPrincipal, file_version_id: UUID,
                       digest: str) -> tuple[ServedBundle, str, int]:
        try:
            async with principal_transaction(self._database, principal) as session:
                require_guest_file_version(session, file_version_id)
                source_row = (await session.execute(
                    _RESOLVE_SOURCE, {"file_version_id": str(file_version_id)})).mappings().one_or_none()
                if source_row is None:
                    raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.")
                file_id = UUID(str(source_row["file_id"]))
                # Per file, exactly like the bundle read: a denial happens before any row read.
                policy = await self._files.load_file_policy(session, principal, file_id, "files.read")
                policy = scope_file_version_policy(session, policy, file_version_id)
                require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
                source = _source_from_row(source_row)
                supported = is_supported_source(source) and str(source_row.get("file_type")) != "other"
                row = None
                if supported:
                    row = (await session.execute(
                        _READ_ROW, {"file_version_id": str(file_version_id)})).mappings().one_or_none()
                bundle = served_bundle(row, supported=supported, basis=self._basis_provider(),
                                       requested_digest=digest)
                ttl = content_url_ttl(policy, self._settings.processing_artifact_url_seconds)
        except RuntimeDatabaseError as error:
            raise VersionedApiError(503, "persistence_failed", "Measuring is temporarily unavailable.",
                                    {"retryAfterSeconds": 5}, headers={"Retry-After": "5"}) from error
        return bundle, str(source.org_id), ttl

    async def _source(self, path: str, ttl: int, request_id: str) -> str:
        """The retained pack's signed link. A Storage failure (an error, a rate limit) is a
        dependency misbehaving: 503 with a wait, recorded without the path. The total deadline
        cancels the wait instead, which is not an `Exception` and stays the caller's 504."""
        started = asyncio.get_running_loop().time()
        try:
            return (await self._links.links(self._storage, [path], ttl))[0]
        except Exception:  # noqa: BLE001 - Storage raises its own and httpx's errors
            self._failure("sign", code=None, status=None, started=started, request_id=request_id,
                          level=logging.WARNING)
            raise unavailable("unavailable", 5) from None

    async def _deviation_source(self, path: str, ttl: int, request_id: str) -> str | None:
        """The deviation sidecar's signed link, or None when it cannot be signed (logged): the query then carries
        only the pack and the service applies the non-analytic floor (deliver-cad-deviation-sidecar)."""
        try:
            return (await self._links.links(self._storage, [path], ttl))[0]
        except Exception as error:  # noqa: BLE001 - optional: never a reason to fail the query
            logger.warning("The deviation sidecar link could not be issued; the query is sent without it.",
                           event="cad_query.deviation_link_failed", request_id=request_id,
                           error_class=type(error).__name__)
            return None

    async def _call(self, organization_id: str, file_version_id: UUID, bundle: ServedBundle, source: str,
                    request: CadQueryRequest, deadline: float, request_id: str,
                    deviation: str | None = None) -> dict[str, Any]:
        loop = asyncio.get_running_loop()
        remaining = deadline - loop.time()
        if remaining < MIN_CALL_SECONDS:
            raise timed_out()
        lab = request.lab_request()
        body = json.dumps({
            "contractVersion": CONTRACT_VERSION,
            "organizationId": organization_id,
            "fileVersionId": str(file_version_id),
            "bundleDigest": bundle.digest,
            "generation": bundle.generation,
            "kernel": bundle.kernel,
            "sources": {"retainedUrl": source, **({"deviationUrl": deviation} if deviation is not None else {})},
            "deadlineMs": math.floor((remaining - SERVICE_MARGIN_SECONDS) * 1000),
            # One query: the lab's request as sent, under the envelope's id and op.
            "queries": [{"id": QUERY_ID, "op": request.operation, **lab}],
        }, separators=(",", ":"), allow_nan=False).encode("utf-8")
        started = loop.time()
        try:
            answer = await self._exchange(body, request_id, remaining, [QUERY_ID])
        except _ServiceFailure as failure:
            self._failure(failure.reason, code=failure.code, status=failure.status, started=started,
                          request_id=request_id, level=failure.level)
            raise failure.error from None
        except asyncio.CancelledError:
            if loop.time() >= deadline - 0.05:  # the total deadline fired while the service worked
                self._failure("timeout", code=None, status=None, started=started, request_id=request_id,
                              level=logging.WARNING)
            raise
        return answer

    async def _exchange(self, body: bytes, request_id: str, remaining: float,
                        ids: list[str]) -> dict[str, Any]:
        import httpx

        try:
            response = await self._client.post_query(body, request_id, remaining)
        except httpx.TimeoutException:
            raise _ServiceFailure(timed_out(), reason="timeout", code=None, status=None,
                                  level=logging.WARNING) from None
        except httpx.HTTPError:
            raise _ServiceFailure(unavailable("unavailable", 5), reason="connect", code=None, status=None,
                                  level=logging.WARNING) from None
        status = response.status_code
        try:
            payload = response.json()
        except ValueError:
            payload = None
        if status == 200:
            results = payload.get("results") if isinstance(payload, dict) else None
            if (isinstance(payload, dict) and isinstance(payload.get("warm"), bool)
                    and isinstance(results, list) and len(results) == len(ids)
                    and all(isinstance(r, dict) and r.get("id") == i and isinstance(r.get("ok"), bool)
                            for r, i in zip(results, ids))):
                return payload
            raise _ServiceFailure(unavailable("unavailable", 5), reason="contract", code=None, status=status,
                                  level=logging.ERROR)
        error = payload.get("error") if isinstance(payload, dict) else None
        code = error.get("code") if isinstance(error, dict) else None
        reason = error.get("reason") if isinstance(error, dict) else None
        logged_code = code if code in SERVICE_CODES else "unknown"
        if status == 409 and code == "kernel_mismatch":
            raise _ServiceFailure(stale("kernel"), reason="status", code=logged_code, status=status,
                                  level=logging.WARNING)
        if status == 503 and code in ("busy", "not_ready"):
            raise _ServiceFailure(unavailable("busy", 1), reason="status", code=logged_code, status=status,
                                  level=logging.WARNING)
        if status == 503 and code == "unavailable":
            failure = unavailable("warming", 2) if reason == "warming" else unavailable("unavailable", 5)
            raise _ServiceFailure(failure, reason="status", code=logged_code, status=status, level=logging.WARNING)
        if status == 504 and code == "deadline":
            raise _ServiceFailure(timed_out(), reason="status", code=logged_code, status=status,
                                  level=logging.WARNING)
        # bad_signature, invalid_request, or an answer outside the contract: our side is wrong.
        raise _ServiceFailure(unavailable("unavailable", 5), reason="contract", code=logged_code, status=status,
                              level=logging.ERROR)

    @staticmethod
    def _failure(reason: str, *, code: str | None, status: int | None, started: float, request_id: str,
                 level: int) -> None:
        logger.log(level, "The geometry query service did not answer the query.",
                   event="integration.cad_query_failed", reason=reason, service_code=code,
                   service_status=status, request_id=request_id,
                   duration_ms=round((asyncio.get_running_loop().time() - started) * 1000, 1))
