"""The geometry query service: a supervisor ASGI app, separate from `app.main` (design Decision 1).

Run as `uvicorn app.geometry_query.server:app --host 0.0.0.0 --port 10100 --log-config
app/geometry_query/log_config.json` (no `--workers`: one supervisor owns the pool). It is never
mounted in the API, has no OpenAPI, and never imports OCC or `app.core.config`.

Endpoints (docs/cad-geometry-query.md): signed `POST /v1/query` and `POST /v1/purge`, and an
unsigned `GET /health` for the container health check.

Evence Wang's supervisor (cad-port/implementation), imported in cad-lab-port-v2 card 3.2b around
the lab bundle: one retained pack per bundle (`retained.py`), the lab's operations (`contract.py`),
and the poison breaker and slow-query memory keyed by the lab's part ids. The children measure with
the lab's code from card 6.1.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import re
import time
from collections.abc import AsyncIterator, Callable, Mapping
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import Response

from app.core.observability import OperationalLogger
from app.geometry_query import contract
from app.geometry_query.contract import (
    BREAKER_OPEN,
    CAPABILITIES,
    CONTRACT_VERSION,
    ERROR_STATUS,
    LONG_MAX_DEADLINE_MS,
    LONG_OPERATIONS,
    MAX_BODY_BYTES,
    MAX_DEADLINE_MS,
    TOO_COMPLEX,
    TOO_COMPLEX_REASON,
    InvalidRequest,
    QueryRefused,
    error_body,
    query_failure,
)
from app.geometry_query.pool import (
    Breaker,
    Busy,
    Cancelled,
    DeadlineKilled,
    DeadlinePassed,
    NotReady,
    SlowQueries,
    WorkerDied,
    WorkerPool,
)
from app.geometry_query.retained import BundleKey, FetchFailed, Fetcher, HttpFetcher, Purged, RetainedStore, Warming
from app.geometry_query.settings import QuerySettings, load_settings
from app.geometry_query.signing import Verifier

logger = OperationalLogger(__name__)

SWEEP_INTERVAL_SECONDS = 600.0
PURGE_BOUND_SECONDS = 30.0
DRAIN_SECONDS = 10.0
QUIET_LOGGERS = ("httpx", "httpcore")
# Slow but valid by design (CC31, R4-4A): a deadline kill during one is not charged to the poison
# breaker, nor remembered as too complex.
UNCHARGED_DEADLINE_OPS = contract.UNCHARGED_OPS
# A query killed at the deadline is remembered as too complex (and charged) only when it had
# computed at least this long itself: a kill after a slow fetch or queue says nothing about it.
SLOW_QUERY_SECONDS = 3.0
# What a failed query's record may carry from its answer (fix-non-analytic-pick-window): the
# refusal reason, a bounded word such as beyond-tolerance, and the kind of the entity it names.
REASON_WORD = re.compile(r"[a-z][a-z0-9_-]{0,63}")
ENTITY_KINDS = ("vertex", "edge", "face")


def refusal_fields(result: Mapping[str, Any]) -> dict[str, str]:
    """`reason` and `entity_kind` of a failed query that carries them, for its record; never a
    geometry value, an id or anything else from the answer."""
    if result.get("ok"):
        return {}
    fields: dict[str, str] = {}
    reason, entity = result.get("reason"), result.get("entity")
    if isinstance(reason, str) and REASON_WORD.fullmatch(reason):
        fields["reason"] = reason
    if isinstance(entity, Mapping) and entity.get("kind") in ENTITY_KINDS:
        fields["entity_kind"] = entity["kind"]
    return fields


def quiet_library_logs() -> None:
    """httpx logs every request URL at INFO; a signed URL carries its token."""
    for name in QUIET_LOGGERS:
        logging.getLogger(name).setLevel(logging.WARNING)


quiet_library_logs()


class KernelUnavailable(RuntimeError):
    """The service cannot name the kernel it measures with; it does not start (fail closed)."""


def service_kernel() -> dict[str, Any]:
    """The kernel identity the children measure with: the lab package's `kernelPackages` and
    `kernelBuilds`. Since card 6.1 the wheel is the measuring code itself, so a host without it, or
    one whose kernel identity cannot be read (`KernelIdentityError`), refuses to start rather than
    measure with an unknown kernel (CC46; 3.3a review N4)."""
    try:
        from kyumi_cad_service.kernel import kernel_builds, kernel_packages  # type: ignore[import-not-found]
    except ImportError as error:
        raise KernelUnavailable("The lab package (kyumi_cad_service) is not installed.") from error
    try:
        return {"kernelPackages": kernel_packages(), "kernelBuilds": kernel_builds()}
    except Exception as error:  # noqa: BLE001 - KernelIdentityError or a broken kernel: fail closed
        raise KernelUnavailable(f"The lab kernel identity could not be read ({type(error).__name__}).") from error


class _Failure(Exception):
    def __init__(self, code: str, reason: str | None = None) -> None:
        super().__init__(code)
        self.code = code
        self.reason = reason


def _json(status: int, body: Mapping[str, Any]) -> Response:
    try:
        content = json.dumps(body, separators=(",", ":"), allow_nan=False, ensure_ascii=False).encode("utf-8")
    except ValueError:
        status, content = 503, json.dumps(error_body("unavailable")).encode("utf-8")
    return Response(content=content, status_code=status, media_type="application/json",
                    headers={"Cache-Control": "no-store"})


def deadline_cap_ms(queries: list[Mapping[str, Any]]) -> int:
    """The deadline class of a request (CC31): 30 s when any query is a long operation, else 9.5 s."""
    return LONG_MAX_DEADLINE_MS if any(q.get("op") in LONG_OPERATIONS for q in queries) else MAX_DEADLINE_MS


class QueryService:
    """Owns the settings, the verifier, the pool, the retained packs and the breaker."""

    def __init__(self, settings: QuerySettings, *, kernel: Mapping[str, Any], fetcher: Fetcher | None = None,
                 clock: Callable[[], float] = time.monotonic, breaker: Breaker | None = None,
                 child_target: Callable[..., None] | None = None) -> None:
        from app.services.cad_bundle.identity import canonical_json

        self.settings = settings
        self.kernel = dict(kernel)
        self._kernel_json = canonical_json(self.kernel)
        self._canonical = canonical_json
        self.verifier = Verifier(settings.hmac_secret, settings.hmac_secret_previous)
        self.fetcher = fetcher
        self._owns_fetcher = fetcher is None
        self.store = RetainedStore(settings.cache_root, disk_cache_bytes=settings.disk_cache_mb * 1024 * 1024,
                                   fetcher=fetcher or _LazyFetcher(self), clock=clock)
        self.breaker = breaker or Breaker(clock=clock)
        self.slow = SlowQueries(clock=clock)
        self.pool = WorkerPool(
            workers=settings.workers, recycle_after=settings.recycle_after,
            max_rss_mb=settings.worker_max_rss_mb, queue_limit=settings.queue_limit, target=child_target,
            child_config={"lru_bytes": settings.lru_mb * 1024 * 1024, "tmp_dir": str(self.store.tmp_dir),
                          "ttl_seconds": settings.cache_ttl_seconds, "test_ops": settings.test_ops})
        self.purging: set[str] = set()
        # Long operations (properties, section_profile_v1): one in flight per bundle (CC31).
        self.long_in_flight: set[BundleKey] = set()
        self._sweeper: asyncio.Task[None] | None = None

    # -- lifecycle ------------------------------------------------------------------------

    async def start(self) -> None:
        quiet_library_logs()
        self.store.wipe()
        await self.pool.start()
        self._sweeper = asyncio.get_running_loop().create_task(self._sweep_forever())

    async def stop(self) -> None:
        if self._sweeper is not None:
            self._sweeper.cancel()
        await self.pool.drain(DRAIN_SECONDS)
        if self._owns_fetcher and isinstance(self.fetcher, HttpFetcher):
            await self.fetcher.close()

    async def _sweep_forever(self) -> None:
        while True:
            await asyncio.sleep(SWEEP_INTERVAL_SECONDS)
            self.sweep()

    def sweep(self) -> int:
        """Drop disk entries idle past the TTL (the lab's caches under an organization go with
        its directory)."""
        dropped = self.store.sweep(self.settings.cache_ttl_seconds)
        if dropped:
            logger.info("Idle query cache entries expired.", event="cad_query.cache_evicted", cache="ttl",
                        entries=dropped)
        return dropped

    def http_fetcher(self) -> Fetcher:
        if self.fetcher is None:
            self.fetcher = HttpFetcher()
        return self.fetcher

    # -- health ---------------------------------------------------------------------------

    def health(self) -> tuple[int, dict[str, Any]]:
        warm = self.pool.warm_count()
        ready = warm >= 1 and not self.pool.draining
        body = {"status": "ok" if ready else "starting", "ready": ready, "warmWorkers": warm,
                "workers": self.pool.size, "capabilities": list(CAPABILITIES), "kernel": self.kernel,
                "contractVersion": CONTRACT_VERSION}
        return (200 if ready else 503), body

    # -- query ----------------------------------------------------------------------------

    def kernel_matches(self, requested: Mapping[str, Any]) -> bool:
        """Canonical JSON equality. Both kernels must be known (CC46): a row that names no kernel
        is refused as a mismatch, since the service always knows its own (card 6.1). A service built
        with an empty kernel (tests only) compares as a match."""
        if not self.kernel:
            return True
        if not requested:
            return False
        return self._canonical(requested) == self._kernel_json

    async def query(self, request_id: str, payload: Any) -> tuple[int, dict[str, Any]]:
        loop = asyncio.get_running_loop()
        received = loop.time()
        started = time.perf_counter()
        fields: dict[str, Any] = {"request_id": request_id}
        warm = False
        status = 500
        code: str | None = None
        try:
            try:
                request = contract.parse_query_request(payload, scheme=self.settings.storage_scheme,
                                                       netloc=self.settings.storage_netloc)
            except InvalidRequest:
                raise _Failure("invalid_request") from None
            fields.update(organization_id=request.organization_id, file_version_id=request.file_version_id)
            if not self.kernel_matches(request.kernel):
                logger.warning("Bundle kernel differs from the service kernel.", event="cad_query.kernel_mismatch",
                               **fields)
                raise _Failure("kernel_mismatch")
            deadline = received + min(request.deadline_ms, deadline_cap_ms(request.queries)) / 1000.0
            status, body, warm = await self._run(request, deadline, fields)
            return status, body
        except _Failure as failure:
            code = failure.code
            status = ERROR_STATUS[failure.code]
            return status, error_body(failure.code, reason=failure.reason)
        finally:
            logger.info("Geometry query request finished.", event="cad_query.request_finished", status=status,
                        code=code, total_ms=round((time.perf_counter() - started) * 1000, 1), warm=warm, **fields)

    async def _run(self, request: contract.QueryRequest, deadline: float,
                   fields: dict[str, Any]) -> tuple[int, dict[str, Any], bool]:
        org = request.organization_id
        key = BundleKey(org, request.bundle_digest, request.generation)
        if org in self.purging:
            raise _Failure("unavailable")
        epoch = self.store.epoch(org)
        long_request = any(q.get("op") in LONG_OPERATIONS for q in request.queries)
        if long_request and key in self.long_in_flight:
            raise _Failure("busy")
        try:
            # A long operation is admitted beside the organization's slot (N4, R4-4A): quick picks
            # keep answering during a 30 s Properties; long_in_flight bounds it per bundle.
            ticket = self.pool.admit(org, long=long_request)
        except Busy:
            raise _Failure("busy") from None
        except NotReady:
            raise _Failure("not_ready") from None
        child = None
        timings = {"fetchMs": 0.0, "queueMs": 0.0}
        self.store.use(key, +1)
        if long_request:
            self.long_in_flight.add(key)
        try:
            fetch_started = time.perf_counter()
            try:
                # The deviation sidecar (deliver-cad-deviation-sidecar) is fetched beside the pack and never fails
                # the request: None when the request carries none or it cannot be used.
                (pack, fetched), deviation = await asyncio.gather(
                    self.store.fetch(key, request.sources, deadline),
                    self.store.fetch_deviation(key, request.sources, deadline))
            except Warming:
                raise _Failure("unavailable", "warming") from None
            except FetchFailed:
                raise _Failure("unavailable", "fetch_failed") from None
            except Purged:
                raise _Failure("unavailable") from None
            timings["fetchMs"] = (time.perf_counter() - fetch_started) * 1000
            slots: list[dict[str, Any] | None] = [None] * len(request.queries)
            accepted: list[dict[str, Any]] = []
            for slot, query in enumerate(request.queries):
                try:
                    checked = contract.check_query(query, test_ops=self.settings.test_ops)
                except QueryRefused as refused:
                    slots[slot] = refused.result(query["id"], query.get("op"))
                    continue
                item = {**checked, "slot": slot}
                if self.slow.is_slow(slow_key(key, item)):
                    slots[slot] = query_failure(query["id"], query["op"], "unavailable", TOO_COMPLEX,
                                                reason=TOO_COMPLEX_REASON)
                    continue
                if any(self.breaker.is_open((org, key.digest, key.generation, part)) for part in part_keys(item)):
                    slots[slot] = query_failure(query["id"], query["op"], "unavailable", BREAKER_OPEN)
                    continue
                accepted.append(item)
            misses = 0
            results_meta: dict[int, dict[str, Any]] = {}
            if accepted:
                queue_started = time.perf_counter()
                try:
                    child = await self.pool.acquire(ticket, key, deadline)
                except DeadlinePassed:
                    raise _Failure("deadline") from None
                except (Cancelled, NotReady):
                    raise _Failure("unavailable") from None
                timings["queueMs"] = (time.perf_counter() - queue_started) * 1000
                if org in self.purging or self.store.epoch(org) != epoch:
                    raise _Failure("unavailable")
                # The sidecar's local path goes to this job only: the child measures with it for this request.
                job = {"key": list(key), "pack": str(pack), "queries": accepted,
                       "deviation": str(deviation) if deviation is not None else None}
                payload = await self._dispatch(child, job, deadline, key, accepted)
                if "jobError" in payload:
                    raise _Failure("unavailable", "worker_died")
                for entry in payload.get("results", []):
                    slots[entry["slot"]] = entry["result"]
                    results_meta[entry["slot"]] = entry.get("stats") or {}
                    misses += int((entry.get("stats") or {}).get("misses", 0))
            if any(slot is None for slot in slots):
                raise _Failure("unavailable", "worker_died")
            warm = not fetched and misses == 0
            for slot, result in enumerate(slots):
                stats = results_meta.get(slot, {})
                logger.info("Geometry query finished.", event="cad_query.query_finished",
                            op=str(result.get("op")), outcome="ok" if result.get("ok") else str(result.get("code")),
                            queue_wait_ms=round(timings["queueMs"], 1), fetch_ms=round(timings["fetchMs"], 1),
                            decode_ms=round(float(stats.get("decodeMs", 0.0)), 1),
                            compute_ms=round(float(stats.get("computeMs", 0.0)), 1),
                            manifest_ms=round(float(stats.get("manifestMs", 0.0)), 1),
                            cache="miss" if fetched or stats.get("misses") else "hit",
                            measure_hits=int(stats.get("measureHits", 0)),
                            measure_misses=int(stats.get("measureMisses", 0)),
                            worker=child.number if child is not None else None,
                            deviation="yes" if request.sources.deviation_url is not None else "no",
                            **refusal_fields(result), **fields)
            return 200, {"contractVersion": CONTRACT_VERSION, "warm": warm, "results": slots}, warm
        finally:
            self.long_in_flight.discard(key)
            self.store.use(key, -1)
            self.pool.finish(ticket, child)

    async def _dispatch(self, child: Any, job: dict[str, Any], deadline: float, key: BundleKey,
                        accepted: list[dict[str, Any]]) -> dict[str, Any]:
        try:
            return await self.pool.run(child, job, deadline, key.org, key)
        except DeadlineKilled as killed:
            # The killed query is remembered, so asking again answers too complex at once and
            # the rest of the file keeps measuring; a part pauses only when different queries keep
            # running out of time (Breaker). Properties and a section cut can be slow and still
            # valid (CC31), so a kill during one is neither remembered nor charged.
            item = next((item for item in accepted if item["slot"] == killed.slot), None)
            if item is not None and item.get("op") not in UNCHARGED_DEADLINE_OPS \
                    and killed.ran_seconds >= SLOW_QUERY_SECONDS:
                self.slow.remember(slow_key(key, item))
                logger.warning("A query ran out of time; asking again answers too complex.",
                               event="cad_query.query_too_complex", op=str(item.get("op")),
                               organization_id=key.org, ran_ms=round(killed.ran_seconds * 1000, 1))
                self._charge(key, item, "deadline")
            raise _Failure("deadline") from None
        except WorkerDied as died:
            item = next((item for item in accepted if item["slot"] == died.slot), None)
            if died.reason in ("crash", "rss") and item is not None:
                self._charge(key, item, "death")
            raise _Failure("unavailable", "worker_died") from None

    def _charge(self, key: BundleKey, item: Mapping[str, Any], cause: str) -> None:
        keys = [(key.org, key.digest, key.generation, part) for part in part_keys(item)]
        for opened in self.breaker.charge(keys, cause):
            logger.warning("A part keeps failing; it is paused.", event="cad_query.breaker_opened",
                           organization_id=key.org, part_id=opened[3], cause=cause)

    # -- purge ----------------------------------------------------------------------------

    async def purge(self, request_id: str, organization_id: str) -> tuple[int, dict[str, Any]]:
        started = time.perf_counter()
        self.purging.add(organization_id)
        try:
            self.pool.cancel_org(organization_id)
            removed = await self.store.purge(organization_id)
            self.breaker.purge(organization_id)
            self.slow.purge(organization_id)
            retired = await self.pool.retire_org(organization_id, timeout=PURGE_BOUND_SECONDS - 2.0)
        finally:
            self.purging.discard(organization_id)
        logger.info("Organization purged from the query caches.", event="cad_query.purged",
                    organization_id=organization_id, request_id=request_id, retired_workers=retired,
                    removed_bytes=removed, total_ms=round((time.perf_counter() - started) * 1000, 1))
        return 200, {"purged": True, "organizationId": organization_id, "retiredWorkers": retired,
                     "removedBytes": removed}


def part_keys(item: Mapping[str, Any]) -> list[str]:
    """What a death or a deadline is charged to: the lab part ids the query names, or the whole
    bundle (`*`) when it names none (a `properties` over every part, a `references` by scope)."""
    return contract.part_ids(item) or ["*"]


def slow_key(key: BundleKey, item: Mapping[str, Any]) -> tuple[str, ...]:
    """What a slow query is remembered by: its bundle, its op and the lab request's fields with
    the entities in any order (a pair is as slow either way round), never its id or slot."""
    fields = {name: value for name, value in item.items() if name not in ("slot", "id", "entities")}
    entities = item.get("entities")
    refs = sorted(json.dumps(ref, sort_keys=True, separators=(",", ":")) for ref in entities) \
        if isinstance(entities, list) else []
    return (key.org, key.digest, key.generation, json.dumps([fields, refs], sort_keys=True, separators=(",", ":")))


class _LazyFetcher:
    """Creates the httpx client inside the running loop on first use."""

    def __init__(self, service: QueryService) -> None:
        self._service = service

    async def read(self, url: str, *, limit: int) -> bytes:
        return await self._service.http_fetcher().read(url, limit=limit)

    async def download(self, url: str, dest: Any, *, byte_range: Any = None, limit: int | None = None) -> Any:
        return await self._service.http_fetcher().download(url, dest, byte_range=byte_range, limit=limit)


# ------------------------------------------------------------------------------------------
# ASGI
# ------------------------------------------------------------------------------------------


class BodyCap:
    """Refuses a body over the cap before the app buffers it: a Content-Length over the limit is
    refused unread, and a streamed body is read only up to the limit."""

    def __init__(self, app: Any, limit: int = MAX_BODY_BYTES) -> None:
        self.app = app
        self.limit = limit

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] != "http" or scope.get("method") != "POST":
            await self.app(scope, receive, send)
            return
        headers = dict(scope.get("headers") or [])
        declared = headers.get(b"content-length")
        if declared is not None:
            try:
                too_large = int(declared) > self.limit
            except ValueError:
                too_large = True
            if too_large:
                await self._refuse(send)
                return
        chunks, size = [], 0
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            body = message.get("body", b"")
            size += len(body)
            if size > self.limit:
                await self._refuse(send)
                return
            chunks.append(body)
            if not message.get("more_body"):
                break
        buffered = b"".join(chunks)
        replayed = False

        async def replay() -> dict[str, Any]:
            nonlocal replayed
            if not replayed:
                replayed = True
                return {"type": "http.request", "body": buffered, "more_body": False}
            return await receive()

        await self.app(scope, replay, send)

    async def _refuse(self, send: Any) -> None:
        response = _json(422, error_body("invalid_request", reason="body_too_large"))
        await send({"type": "http.response.start", "status": 422,
                    "headers": [(b"content-type", b"application/json"),
                                (b"content-length", str(len(response.body)).encode())]})
        await send({"type": "http.response.body", "body": response.body})


def create_app(service: QueryService | None = None) -> Any:
    """The ASGI app. Without a service, the settings are read at startup and the service refuses
    to start when they are missing (fail closed); the kernel is the installed lab package's."""

    @contextlib.asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        quiet_library_logs()
        current = application.state.service
        if current is None:
            current = QueryService(load_settings(), kernel=service_kernel())
            application.state.service = current
        if current.pool.size < 2:
            logger.warning("One geometry query child: a long operation holds it, and quick picks wait.",
                           event="cad_query.single_worker", workers=current.pool.size)
        await current.start()
        try:
            yield
        finally:
            await current.stop()

    application = FastAPI(openapi_url=None, docs_url=None, redoc_url=None, lifespan=lifespan)
    application.state.service = service

    def _service(request: Request) -> QueryService:
        return request.app.state.service

    async def _signed(request: Request) -> tuple[str | None, bytes]:
        body = await request.body()
        request_id = _service(request).verifier.verify(request.method, request.url.path, request.headers, body)
        if request_id is None:
            logger.warning("A query service request was not signed correctly.", event="cad_query.signature_rejected",
                           path=request.url.path)
        return request_id, body

    @application.post("/v1/query")
    async def query(request: Request) -> Response:
        request_id, body = await _signed(request)
        if request_id is None:
            return _json(401, error_body("bad_signature"))
        try:
            payload = json.loads(body)
        except ValueError:
            return _json(422, error_body("invalid_request"))
        status, answer = await _service(request).query(request_id, payload)
        return _json(status, answer)

    @application.post("/v1/purge")
    async def purge(request: Request) -> Response:
        request_id, body = await _signed(request)
        if request_id is None:
            return _json(401, error_body("bad_signature"))
        try:
            organization_id = contract.parse_purge_request(json.loads(body))
        except (ValueError, InvalidRequest):
            return _json(422, error_body("invalid_request"))
        status, answer = await _service(request).purge(request_id, organization_id)
        return _json(status, answer)

    @application.get("/health")
    async def health(request: Request) -> Response:
        service_ = _service(request)
        if service_ is None:
            return _json(503, {"status": "starting", "ready": False})
        status, body = service_.health()
        return _json(status, body)

    fastapi_app = application
    wrapped = BodyCap(fastapi_app)
    wrapped.state = fastapi_app.state  # type: ignore[attr-defined]
    wrapped.fastapi = fastapi_app  # type: ignore[attr-defined]
    return wrapped


app = create_app()
