"""Reuse of an identical CAD bundle (reuse-identical-cad-bundles, plan S2.5).

The hint FastAPI writes into a job's manifest at enqueue (`input_manifest.reuse`, design Decision 2), its
validation, and the worker's in-bucket copy (design Decisions 3 and 4). Both sides build and read the hint with
`ReuseHint` and `parse_hint`, so they cannot drift. Kept in its own module (round 2 revision-cache §7): it never
imports `execution.py`, which turns a `ReuseResult` into the ready outcome.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from time import monotonic
from typing import Any
from uuid import UUID

from app.core.constants import CAD_BUNDLE_STORAGE_SEGMENT, PROCESSING_ARTIFACTS_BUCKET, ErrorCode
from app.core.errors import ProcessingError
from app.services.cad_bundle import identity

# The objects a reused bundle copies (execution.py's object names), every one required: only twins with a thumbnail
# are reused, so a copy shows the picture a fresh build renders (plan §13, D63). Rows 16 and 18b add their sidecars
# here as optional entries, named from the twin's counts (`definitionsBytes`, `deviationBytes`).
REUSE_OBJECTS = ("display.bin.gz", "retained.pack", "thumbnail.png")
# Objects a hint may name besides those, each copied and checked like them when named: per-definition-work-units'
# definitions sidecar (design Decision 19), named only when the twin's `counts.definitionsBytes` is set, and
# deliver-cad-deviation-sidecar's deviation sidecar (design Decision 4), only when its `counts.deviationBytes` is set, so
# the copied `counts` stay true.
OPTIONAL_REUSE_OBJECTS = ("definitions.json", "deviation.json")
# The copy's allowance, checked between objects; each storage call keeps the client's own timeouts.
COPY_BUDGET_SECONDS = 30.0
# Why a hinted job was converted after all (`cad_bundle.reuse_fallback`'s reason, the receipt's `reuseFallback`).
FALLBACK_REASONS = ("invalid_hint", "stale_hint", "missing_original", "size_mismatch", "copy_failed",
                    "budget_exceeded")

_DIGEST = re.compile(r"[0-9a-f]{64}")


class ReuseFallback(Exception):
    """A hint that cannot be copied: the worker removes what it copied and converts in the same attempt."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True)
class ReuseObject:
    path: str
    bytes: int


@dataclass(frozen=True)
class ReuseHint:
    """The twin's bundle id, its file version, its objects (path and size) and the completion columns the worker
    cannot read itself (`record`: digest_inputs, counts, kernel, source_units, author_system, converter_version)."""

    twin: str
    file_version_id: UUID
    objects: Mapping[str, ReuseObject]
    record: Mapping[str, Any]

    def manifest(self) -> dict[str, Any]:
        """The `input_manifest.reuse` value."""
        return {
            "twin": self.twin,
            "file_version_id": str(self.file_version_id),
            "objects": {name: {"path": item.path, "bytes": item.bytes} for name, item in self.objects.items()},
            "record": dict(self.record),
        }


@dataclass(frozen=True)
class ReuseResult:
    """A verified copy: the destination paths and sizes, and how long the copy took."""

    hint: ReuseHint
    paths: dict[str, str]
    sizes: dict[str, int]
    copy_ms: int


def parse_hint(value: Any, *, organization_id: UUID, file_version_id: UUID) -> ReuseHint:
    """The hint of a job of `file_version_id` in `organization_id`, else ReuseFallback("invalid_hint").

    Every object of REUSE_OBJECTS, any of OPTIONAL_REUSE_OBJECTS and no other, each at exactly
    `{org}/{twin fv}/cad/{twin}/{generation}/{name}` with a positive integer size; a twin file version other than
    the job's own; a record holding the twin's contract. The paths are only ever matched against that shape, so
    nothing outside the organisation's prefix, no source file and no other bundle's object passes."""
    try:
        twin, twin_version = value["twin"], UUID(value["file_version_id"])
        objects, record = value["objects"], value["record"]
        if not (isinstance(twin, str) and _DIGEST.fullmatch(twin) and twin_version != file_version_id
                and isinstance(objects, Mapping) and set(REUSE_OBJECTS) <= set(objects)
                and set(objects) <= {*REUSE_OBJECTS, *OPTIONAL_REUSE_OBJECTS}
                and isinstance(record, Mapping) and isinstance(record.get("digest_inputs"), Mapping)):
            raise ValueError("hint")
        parsed: dict[str, ReuseObject] = {}
        for name in (*REUSE_OBJECTS, *(name for name in OPTIONAL_REUSE_OBJECTS if name in objects)):
            path, size = objects[name]["path"], objects[name]["bytes"]
            if not (type(size) is int and size > 0 and _is_object_path(path, organization_id, twin_version, twin, name)):
                raise ValueError(name)
            parsed[name] = ReuseObject(path=path, bytes=size)
    except (KeyError, TypeError, ValueError, AttributeError) as error:
        raise ReuseFallback("invalid_hint") from error
    return ReuseHint(twin=twin, file_version_id=twin_version, objects=parsed, record=dict(record))


def _is_object_path(path: Any, organization_id: UUID, twin_version: UUID, twin: str, name: str) -> bool:
    parts = path.split("/") if isinstance(path, str) else []
    if len(parts) != 6:
        return False
    org, version, segment, digest, generation, leaf = parts
    return (org == str(organization_id) and version == str(twin_version) and segment == CAD_BUNDLE_STORAGE_SEGMENT
            and digest == twin and leaf == name and _is_uuid(generation))


def _is_uuid(value: str) -> bool:
    try:
        return str(UUID(value)) == value
    except ValueError:
        return False


def copy_twin(storage: Any, hint: ReuseHint, *, organization_id: UUID, destination: str,
              basis: Mapping[str, Any], clock: Callable[[], float] = monotonic) -> ReuseResult:
    """Copy the twin's objects inside the bucket to `destination/{name}` and check each copy's size against the
    twin's recorded one, else ReuseFallback with the reason. A hint the worker's own basis treats as stale is
    refused before any storage call (Deviation 6). A destination already there (`exists`, a repeated request)
    passes the same size check. Nothing is read back (design Decision 5); the caller removes a partial copy."""
    if identity.is_stale(hint.record["digest_inputs"], basis):
        raise ReuseFallback("stale_hint")
    started = clock()
    paths: dict[str, str] = {}
    sizes: dict[str, int] = {}
    for name, original in hint.objects.items():
        if clock() - started > COPY_BUDGET_SECONDS:
            raise ReuseFallback("budget_exceeded")
        target = f"{destination}/{name}"
        try:
            storage.copy_within_bucket(PROCESSING_ARTIFACTS_BUCKET, original.path, target,
                                       organization_id=organization_id)
        except ProcessingError as error:
            missing = error.code == ErrorCode.SOURCE_FILE_NOT_FOUND
            raise ReuseFallback("missing_original" if missing else "copy_failed") from error
        except Exception as error:  # noqa: BLE001 - any other storage failure
            raise ReuseFallback("copy_failed") from error
        try:
            size = storage.object_size(PROCESSING_ARTIFACTS_BUCKET, target, organization_id=organization_id)
        except Exception as error:  # noqa: BLE001
            raise ReuseFallback("copy_failed") from error
        if size != original.bytes:
            raise ReuseFallback("size_mismatch")
        paths[name], sizes[name] = target, size
    return ReuseResult(hint=hint, paths=paths, sizes=sizes, copy_ms=round((clock() - started) * 1000))
