"""Shadow-convert stored STEP sources with this image's converter and compare their exact digests with the served
bundles' (per-definition-work-units, design Decision 22; plan S3.2, decision 19).

Operational, read-only: it connects with the admin DSN (`DATABASE_URL`) for selects inside a read-only transaction
and downloads with the service-role Storage key; it writes no row and no object, and is NEVER wired into application
startup. The user runs it before the cut-over, on the branch image, in an isolated one-off ECS task (task definition
family `kyumi-cad-shadow-run`), never in the API or the conversion service.

Population: served bundles (a bundle id, a display file and a pack) of project STEP file versions whose
`counts.exactDigest` is set: all of them, or a sample of at least 50 (`--sample`), minus the organisations named
with `--exclude-org` (Kyumi's own; required).

Per source: download it into a temporary directory under the name a build gives it, convert it with the image's
converter through `run_in_occ_subprocess` and the worker's own child entry (`convert_in_child`, which takes the
exact digest with decouple-cad-bundle-identity's `exact_digest`) under a build's timeout and memory cap, compare
that digest with the served one, and remove the directory. For a difference, the served manifest is read from the
head of the served `retained.pack` to name the part ids whose records differ and the first differing field.

Report (one JSON line, the last on stdout): counts of equal, different, failed and skipped sources; for each
difference the file version id, the differing part ids and the first differing field; for each failure the file
version id and its error code. No geometry, file name or object path. Exit status 1 when any source differs or
fails.

Usage (inside the branch image, from its working directory; `DATABASE_URL` and the storage settings come from the
task's environment, as a one-off task of design Decision 22 sets them):
    python -m scripts.shadow_convert_step_sources --exclude-org <uuid> [--sample 50]
"""

from __future__ import annotations

import argparse
import asyncio
import io
import json
import os
import random
import shutil
import sys
import tempfile
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from time import monotonic
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

MIN_SAMPLE = 50
STEP_SUFFIXES = (".step", ".stp")
PART_IDS_REPORTED = 20  # per difference; the count of differing parts is always given

# Served bundles with an exact digest, as decouple-cad-bundle-identity's backfill selects served bundles.
_SOURCES = text(
    """
    select bundle.file_version_id, bundle.retained_path, bundle.counts ->> 'exactDigest' as exact_digest,
           coalesce(bundle.input_manifest -> 'source_object' ->> 'bucket', 'drawings') as source_bucket,
           coalesce(bundle.input_manifest -> 'source_object' ->> 'path', bundle.source_storage_path) as source_path
    from public.cad_bundles as bundle
    where bundle.bundle_digest is not null and bundle.display_path is not null and bundle.retained_path is not null
      and (bundle.counts ->> 'exactDigest') is not null
      and not (bundle.org_id = any(cast(:excluded as uuid[])))
      and (cast(:only as uuid[]) is null or bundle.org_id = any(cast(:only as uuid[])))
    order by bundle.file_version_id
    """
)

Converter = Callable[[Path, Path], dict[str, Any]]
ReadObject = Callable[[str, str], bytes]  # (bucket, path) -> bytes


@dataclass
class Report:
    sources: int = 0
    equal: int = 0
    different: list[dict[str, Any]] = field(default_factory=list)
    failed: list[dict[str, Any]] = field(default_factory=list)
    skipped: list[dict[str, Any]] = field(default_factory=list)
    seconds: float = 0.0

    def as_dict(self) -> dict[str, Any]:
        return {"sources": self.sources, "equal": self.equal, "different": len(self.different),
                "failed": len(self.failed), "skipped": len(self.skipped), "seconds": round(self.seconds, 1),
                "differences": self.different, "failures": self.failed, "skips": self.skipped}


def first_difference(served: dict[str, Any], converted: dict[str, Any]) -> tuple[list[str], str | None]:
    """(the part ids whose records differ, sorted; the first differing field of the first of them: a record key,
    or `absent` when one side has no such part)."""
    differing = sorted(part for part in set(served) | set(converted) if served.get(part) != converted.get(part))
    if not differing:
        return [], None
    first = differing[0]
    if first not in served or first not in converted:
        return differing, "absent"
    before, after = served[first], converted[first]
    if not (isinstance(before, dict) and isinstance(after, dict)):
        return differing, "record"
    return differing, next(key for key in sorted(set(before) | set(after)) if before.get(key) != after.get(key))


def served_parts(read_object: ReadObject, bucket: str, retained_path: str) -> dict[str, Any]:
    """The served manifest's parts, from the served pack (zstd, gzip or plain), whose second member is the manifest."""
    from app.services.cad_bundle.lab_converter import open_retained_tar

    with open_retained_tar(io.BytesIO(read_object(bucket, retained_path))) as archive:
        for member in archive:
            if member.name == "manifest.json":
                handle = archive.extractfile(member)
                assert handle is not None
                return json.loads(handle.read())["parts"]
    raise ValueError("the pack holds no manifest")


def compare_source(row: Any, read_object: ReadObject, convert: Converter, *, artifacts_bucket: str,
                   temp_root: Path | None, report: Report) -> None:
    """One source: download, convert, compare, always remove the temporary directory."""
    version = str(row["file_version_id"])
    name = PurePosixPath(str(row["source_path"] or "")).name
    if PurePosixPath(name).suffix.lower() not in STEP_SUFFIXES:
        report.skipped.append({"fileVersionId": version, "reason": "not_step"})
        return
    work = Path(tempfile.mkdtemp(prefix="cad-shadow-", dir=temp_root))
    try:
        try:
            data = read_object(str(row["source_bucket"]), str(row["source_path"]))
        except Exception:  # noqa: BLE001 - a source that cannot be read is skipped and the run goes on
            report.skipped.append({"fileVersionId": version, "reason": "source_unavailable"})
            return
        source = work / "source" / name
        source.parent.mkdir(parents=True)
        source.write_bytes(data)
        try:
            answer = convert(source, work)
        except Exception as error:  # noqa: BLE001 - a failed conversion is counted and the run goes on
            report.failed.append({"fileVersionId": version, "errorCode": _error_code(error)})
            return
        if answer["exactDigest"] == row["exact_digest"]:
            report.equal += 1
            return
        entry: dict[str, Any] = {"fileVersionId": version}
        try:
            converted = json.loads((Path(answer["bundleDir"]) / "manifest.json").read_text())["parts"]
            differing, field_name = first_difference(
                served_parts(read_object, artifacts_bucket, str(row["retained_path"])), converted)
            entry.update(partIds=differing[:PART_IDS_REPORTED], differingParts=len(differing), firstField=field_name)
        except Exception:  # noqa: BLE001 - the difference stands; only its detail is missing
            entry.update(partIds=None, differingParts=None, firstField="served_pack_unreadable")
        report.different.append(entry)
    finally:
        shutil.rmtree(work, ignore_errors=True)


def _error_code(error: Exception) -> str:
    code = getattr(error, "code", None)
    if code is not None:
        return str(code)
    return "cad_read_failed" if isinstance(error, ValueError) else type(error).__name__


def occ_converter(settings: Any) -> Converter:
    """The worker's conversion: `convert_in_child` in a spawned OCC child with a build's timeout and memory cap."""
    from app.core.constants import ErrorCode
    from app.services.cad_bundle.lab_converter import convert_in_child
    from app.services.occ_subprocess import run_in_occ_subprocess

    def convert(source: Path, work: Path) -> dict[str, Any]:
        return run_in_occ_subprocess(
            convert_in_child, str(source), str(work / "out"),
            timeout_s=float(settings.cad_bundle_timeout_seconds), work_dir=work,
            crash_error_code=ErrorCode.CAD_BUNDLE_BUILD_FAILED, label="cad shadow", kind="cad_bundle",
            max_rss_mb=float(settings.cad_bundle_max_rss_mb) or None,
            rss_error_code=ErrorCode.CAD_BUNDLE_TOO_LARGE, timeout_error_code=ErrorCode.CAD_BUNDLE_TIMEOUT)

    return convert


async def select_sources(sessions: Any, *, excluded: Sequence[UUID], only: Sequence[UUID] | None = None,
                         sample: int | None = None, seed: int = 0) -> list[Any]:
    """The population (read-only), or a seeded random sample of it in file version order."""
    async with sessions() as session, session.begin():
        await session.execute(text("set transaction read only"))
        rows = list((await session.execute(_SOURCES, {
            "excluded": [UUID(str(org)) for org in excluded],
            "only": [UUID(str(org)) for org in only] if only is not None else None,
        })).mappings().all())
    if sample is not None and sample < len(rows):
        chosen = set(random.Random(seed).sample(range(len(rows)), sample))
        rows = [row for index, row in enumerate(rows) if index in chosen]
    return rows


async def shadow(sessions: Any, read_object: ReadObject, convert: Converter, *, excluded: Sequence[UUID],
                 artifacts_bucket: str, only: Sequence[UUID] | None = None, sample: int | None = None,
                 seed: int = 0, temp_root: Path | None = None) -> Report:
    """The shadow run: the selected sources one at a time. `only` limits it to some organisations (tests)."""
    started = monotonic()
    report = Report()
    for row in await select_sources(sessions, excluded=excluded, only=only, sample=sample, seed=seed):
        report.sources += 1
        await asyncio.to_thread(compare_source, row, read_object, convert, artifacts_bucket=artifacts_bucket,
                                temp_root=temp_root, report=report)
    report.seconds = monotonic() - started
    return report


def _database_url() -> str:
    url = (os.getenv("DATABASE_URL") or "").strip()
    if not url:
        raise SystemExit("DATABASE_URL is required")
    if url.startswith("postgresql://"):
        url = url.replace("postgresql://", "postgresql+asyncpg://", 1)
    return url


async def _main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--exclude-org", action="append", type=UUID, required=True, metavar="UUID",
                        help="an organisation left out (Kyumi's own); repeat for several")
    parser.add_argument("--sample", type=int, default=None,
                        help=f"convert a random sample of this many sources (at least {MIN_SAMPLE}); default all")
    parser.add_argument("--seed", type=int, default=0, help="the sample's random seed")
    args = parser.parse_args(argv)
    if args.sample is not None and args.sample < MIN_SAMPLE:
        parser.error(f"--sample must be at least {MIN_SAMPLE}")
    from app.core.config import get_settings
    from app.core.constants import PROCESSING_ARTIFACTS_BUCKET
    from app.core.supabase import get_supabase_client
    from app.services.supabase_storage import SupabaseStorageService

    settings = get_settings()
    storage = SupabaseStorageService(get_supabase_client())
    engine = create_async_engine(_database_url(), pool_size=2, max_overflow=0, connect_args={
        "server_settings": {"lock_timeout": "5000", "statement_timeout": "60000"}})
    try:
        report = await shadow(async_sessionmaker(engine, expire_on_commit=False), storage.download_from_bucket,
                              occ_converter(settings), excluded=args.exclude_org,
                              artifacts_bucket=PROCESSING_ARTIFACTS_BUCKET, sample=args.sample, seed=args.seed,
                              temp_root=Path(settings.temp_dir))
    finally:
        await engine.dispose()
    try:
        from kyumi_cad_service.basis import CONVERTER_OUTPUT_VERSION
    except ImportError:
        CONVERTER_OUTPUT_VERSION = None
    # One line, last: the kernel's own parser messages share stdout (and a task's log stream) with the report.
    print(json.dumps({"converterOutputVersion": CONVERTER_OUTPUT_VERSION, **report.as_dict()},
                     separators=(",", ":")), flush=True)
    return 1 if report.different or report.failed else 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(_main(sys.argv[1:])))
