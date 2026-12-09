"""The internal query contract (docs/cad-geometry-query.md), version 1. Standard library only.

The lab's contract (cad-lab-port-v2 3.2b, design.md D6, CC31): the envelope, the signed sources, the
request-level errors and the limits are Evence Wang's plumbing; the operations are the lab's nine
(`kyumi_cad_service` `/api/health` capabilities) and a query's body is the lab's own request, passed
through unchecked: the lab validates it and answers in its own result and error shape (R2-13A).
Inside one query, an unknown `op` makes only that query `unsupported` with "This request needs a
newer geometry service.", so a rolled-back service never silently ignores a newer operation.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlsplit

CONTRACT_VERSION = 1
# The lab's measuring operations, in the order its `/api/health` lists them.
# The request operations the lab's `measure.measure()` dispatches on (its `operation` field; the
# lab page sends these names): the versioned `inspect` and `angle` carry `contractVersion` 1 and
# take point references (card 6.1; before it the capability names below stood here by mistake).
OPERATIONS = ("references", "reference_frame", "aggregate_length", "aggregate_area", "inspect",
              "angle", "properties", "section_profile_v1")
# The lab's `/api/health` capabilities, in its order: what the bundle read advertises. `inspect_v1`,
# `angle_v1` and `point_reference_v1` name the versioned forms of `inspect` and `angle`.
CAPABILITIES = ("references", "reference_frame", "aggregate_length", "aggregate_area", "inspect_v1",
                "angle_v1", "properties", "point_reference_v1", "section_profile_v1")
# Slow but valid by design (R4-4A, CC31): a deadline kill during one is never charged to the
# poison breaker nor remembered as too complex.
UNCHARGED_OPS = frozenset({"properties", "section_profile_v1"})

ERROR_STATUS = {
    "bad_signature": 401,
    "invalid_request": 422,
    "kernel_mismatch": 409,
    "busy": 503,
    "not_ready": 503,
    "unavailable": 503,
    "deadline": 504,
}
UNAVAILABLE_REASONS = ("warming", "fetch_failed", "worker_died")
ERROR_MESSAGES = {
    "bad_signature": "The request could not be authenticated.",
    "invalid_request": "The request is not valid.",
    "kernel_mismatch": "The bundle was converted with another geometry kernel.",
    "busy": "The geometry service is busy.",
    "not_ready": "The geometry service is not ready.",
    "unavailable": "The geometry service could not answer.",
    "deadline": "The query ran out of time.",
}
# The lab's own failure codes (`kyumi_cad_service.resolver.MeasurementError`).
QUERY_ERROR_CODES = ("invalid", "unsupported", "unavailable", "stale")
NEWER_SERVICE = "This request needs a newer geometry service."
BREAKER_OPEN = "This geometry cannot be measured right now."  # PK3 provisional (Evence's words)
TOO_COMPLEX = "The selected geometry is too complex to measure in time."  # PK3 provisional (Evence's words)
TOO_COMPLEX_REASON = "too-complex"
NOT_MEASURED = "Original geometry could not be measured"  # the lab's words (measure.main)
NOT_WIRED = "The lab measuring code is not connected yet (cad-lab-port-v2 card 6.1)."

MAX_BODY_BYTES = 64 * 1024
MAX_QUERIES = 16
MAX_REFERENCES = 64  # the lab's own bound on `entities` and `partIds` per request
# Deadline classes (CC31, R4-4A): quick operations answer by 9.5 s, the long ones by 30 s.
MAX_DEADLINE_MS = 9500
LONG_MAX_DEADLINE_MS = 30_000
LONG_OPERATIONS = UNCHARGED_OPS
KINDS = ("vertex", "edge", "face")

TOP_LEVEL_FIELDS = frozenset({"contractVersion", "organizationId", "fileVersionId", "bundleDigest",
                              "generation", "kernel", "sources", "deadlineMs", "queries"})
# The lab bundle's one retained object (design.md D5 Storage); the display file is the viewer's.
SOURCE_FIELDS = {"retainedUrl": "retained.pack"}
# Sources a request may add (deliver-cad-deviation-sidecar, design Decision 6): the same bundle's deviation sidecar,
# checked like the pack's link; its measured face deviations set that request's on-face windows.
OPTIONAL_SOURCE_FIELDS = {"deviationUrl": "deviation.json"}
PURGE_FIELDS = frozenset({"contractVersion", "organizationId"})
QUERY_ENVELOPE_FIELDS = frozenset({"slot", "id", "op"})
TEST_OPERATIONS = {
    "test_sleep": frozenset({"id", "op", "seconds", "ignoreSigterm"}),
    "test_hog": frozenset({"id", "op", "mb"}),
    "test_raise": frozenset({"id", "op"}),
}
SIGN_PATH_PREFIX = "/storage/v1/object/sign/"
_UUID = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
_DIGEST = re.compile(r"[0-9a-f]{64}")
_QUERY_ID = re.compile(r"[A-Za-z0-9_-]{1,32}")


class InvalidRequest(ValueError):
    """A structurally invalid request: 422 invalid_request. The message never echoes input."""


def error_body(code: str, message: str | None = None, reason: str | None = None) -> dict[str, Any]:
    error: dict[str, Any] = {"code": code, "message": message or ERROR_MESSAGES[code]}
    if reason is not None:
        error["reason"] = reason
    return {"error": error}


def query_failure(query_id: str, op: Any, code: str, message: str, *, reason: str | None = None,
                  entity: Mapping[str, Any] | None = None) -> dict[str, Any]:
    """One query's failure in the lab's shape (`{ok: false, code, error}`, plus the lab's optional
    `reason` and `entity`), with the envelope's id and op."""
    failure: dict[str, Any] = {"id": query_id, "op": op if isinstance(op, str) else None, "ok": False,
                               "code": code, "error": message}
    if reason is not None:
        failure["reason"] = reason
    if entity is not None:
        failure["entity"] = dict(entity)
    return failure


@dataclass(frozen=True)
class Sources:
    retained_url: str
    deviation_url: str | None = None


@dataclass(frozen=True)
class QueryRequest:
    organization_id: str
    file_version_id: str
    bundle_digest: str
    generation: str
    kernel: Mapping[str, Any]
    sources: Sources
    deadline_ms: int
    queries: list[dict[str, Any]] = field(default_factory=list)


def _source(url: Any, name: str, file_name: str, *, scheme: str, netloc: str, suffix: str) -> str:
    if not isinstance(url, str) or len(url) > 4096:
        raise InvalidRequest(f"sources.{name} must be a signed storage link.")
    parts = urlsplit(url)
    if (parts.scheme != scheme or parts.netloc.lower() != netloc or parts.username or parts.password
            or not parts.path.startswith(SIGN_PATH_PREFIX) or parts.fragment
            or not parts.path.endswith(f"{suffix}/{file_name}")):
        raise InvalidRequest(f"sources.{name} must be a signed link on the storage origin.")
    return url


def parse_query_request(payload: Any, *, scheme: str, netloc: str) -> QueryRequest:
    if not isinstance(payload, dict):
        raise InvalidRequest("The body must be a JSON object.")
    if set(payload) - TOP_LEVEL_FIELDS:
        raise InvalidRequest("The body has an unknown field.")
    if TOP_LEVEL_FIELDS - set(payload):
        raise InvalidRequest("The body is missing a field.")
    version = payload["contractVersion"]
    if type(version) is not int or version != CONTRACT_VERSION:
        raise InvalidRequest("Unsupported contract version.")
    organization_id, file_version_id = payload["organizationId"], payload["fileVersionId"]
    generation, digest = payload["generation"], payload["bundleDigest"]
    for name, value in (("organizationId", organization_id), ("fileVersionId", file_version_id),
                        ("generation", generation)):
        if not isinstance(value, str) or not _UUID.fullmatch(value):
            raise InvalidRequest(f"{name} must be a UUID.")
    if not isinstance(digest, str) or not _DIGEST.fullmatch(digest):
        raise InvalidRequest("bundleDigest must be a sha256 hex digest.")
    # The kernel is the lab contract's `kernelPackages` and `kernelBuilds`; empty while the API does
    # not know it (before card 3.3a installs the wheel).
    if not isinstance(payload["kernel"], dict):
        raise InvalidRequest("kernel must be an object.")
    deadline = payload["deadlineMs"]
    if type(deadline) is not int or deadline < 1 or deadline > 60_000:
        raise InvalidRequest("deadlineMs must be a positive integer of milliseconds.")
    sources = payload["sources"]
    if (not isinstance(sources, dict) or not set(SOURCE_FIELDS) <= set(sources)
            or not set(sources) <= {*SOURCE_FIELDS, *OPTIONAL_SOURCE_FIELDS}):
        raise InvalidRequest("sources must name retainedUrl, and may name deviationUrl.")
    # Each link must be the bundle's own object: {org}/{file version}/cad/{digest}/{generation}/<its file>.
    suffix = f"/{organization_id}/{file_version_id}/cad/{digest}/{generation}"
    checked = {name: _source(sources[name], name, file_name, scheme=scheme, netloc=netloc, suffix=suffix)
               for name, file_name in {**SOURCE_FIELDS, **OPTIONAL_SOURCE_FIELDS}.items() if name in sources}
    queries = payload["queries"]
    if not isinstance(queries, list) or not 1 <= len(queries) <= MAX_QUERIES:
        raise InvalidRequest(f"queries must hold 1 to {MAX_QUERIES} queries.")
    seen: set[str] = set()
    for query in queries:
        if not isinstance(query, dict) or not isinstance(query.get("id"), str) \
                or not _QUERY_ID.fullmatch(query["id"]) or query["id"] in seen:
            raise InvalidRequest("Every query needs a unique id.")
        seen.add(query["id"])
    if sum(reference_count(query) for query in queries) > MAX_REFERENCES:
        raise InvalidRequest(f"A request may hold at most {MAX_REFERENCES} references.")
    return QueryRequest(
        organization_id=organization_id.lower(),
        file_version_id=file_version_id.lower(),
        bundle_digest=digest,
        generation=generation.lower(),
        kernel=payload["kernel"],
        sources=Sources(checked["retainedUrl"], checked.get("deviationUrl")),
        deadline_ms=deadline,
        queries=queries,
    )


def parse_purge_request(payload: Any) -> str:
    if not isinstance(payload, dict) or set(payload) != PURGE_FIELDS:
        raise InvalidRequest("The body must hold contractVersion and organizationId.")
    if type(payload["contractVersion"]) is not int or payload["contractVersion"] != CONTRACT_VERSION:
        raise InvalidRequest("Unsupported contract version.")
    organization_id = payload["organizationId"]
    if not isinstance(organization_id, str) or not _UUID.fullmatch(organization_id):
        raise InvalidRequest("organizationId must be a UUID.")
    return organization_id.lower()


# ------------------------------------------------------------------------------------------
# Per-query validation: the envelope only; the lab validates its own request
# ------------------------------------------------------------------------------------------


class QueryRefused(Exception):
    """One query fails on its own; the others in the request still run."""

    def __init__(self, code: str, message: str, *, reason: str | None = None,
                 entity: Mapping[str, Any] | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.reason = reason
        self.entity = entity

    def result(self, query_id: str, op: Any) -> dict[str, Any]:
        return query_failure(query_id, op, self.code, self.message, reason=self.reason, entity=self.entity)


def check_query(query: Mapping[str, Any], *, test_ops: bool = False) -> dict[str, Any]:
    """The query unchanged when its op is one the service answers; QueryRefused otherwise."""
    op = query.get("op")
    if test_ops and op in TEST_OPERATIONS:
        if set(query) - TEST_OPERATIONS[op] - {"slot"}:
            raise QueryRefused("unsupported", NEWER_SERVICE)
        return dict(query)
    if op not in OPERATIONS:
        raise QueryRefused("unsupported", NEWER_SERVICE)
    return dict(query)


def lab_request(query: Mapping[str, Any]) -> dict[str, Any]:
    """The lab's own request: the query without the envelope's slot, id and op."""
    return {name: value for name, value in query.items() if name not in QUERY_ENVELOPE_FIELDS}


def part_ids(query: Mapping[str, Any]) -> list[str]:
    """The part ids a lab request touches (its `entities`, `partIds`, `frameRefs` and `scope`), for the
    poison breaker's charges; sorted, unique."""
    found: set[str] = set()
    entities = query.get("entities")
    if isinstance(entities, list):
        found.update(ref["partId"] for ref in entities if isinstance(ref, dict) and isinstance(ref.get("partId"), str))
    frame = query.get("frameRefs")
    if isinstance(frame, dict):
        found.update(ref["partId"] for ref in frame.values() if isinstance(ref, dict) and isinstance(ref.get("partId"), str))
    for holder in (query, query.get("scope")):
        ids = holder.get("partIds") if isinstance(holder, dict) else None
        if isinstance(ids, list):
            found.update(part for part in ids if isinstance(part, str))
    return sorted(found)


def reference_count(query: Mapping[str, Any]) -> int:
    """Entities plus part ids plus frame references: all count toward the request's 64."""
    entities, frame, ids = query.get("entities"), query.get("frameRefs"), query.get("partIds")
    return ((len(entities) if isinstance(entities, list) else 0) + (len(frame) if isinstance(frame, dict) else 0)
            + (len(ids) if isinstance(ids, list) else 0))
