"""Terminal Quick Review cleanup, run by the operational admin process.

The existing cleanup rows are the retry ledger. A complete path inventory is
committed before any bytes are removed. Failed attempts use the existing
exact version-scoped inventory; inventory failures retain the terminal item.
"""
from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime
from typing import Literal
from uuid import UUID, uuid4

from sqlalchemy import delete, or_, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.constants import DRAWINGS_BUCKET, PROCESSING_ARTIFACTS_BUCKET
from app.models.files import FileUploadCleanupWork, FileUploadReservation, FileVersion, ProjectFile
from app.models.model_structure import ModelStructureExtraction
from app.models.quick_review import QuickReviewItem
from app.services.file_uploads import SupabaseFileUploadStorage
from app.services.supabase_storage import SupabaseStorageService


async def retire_quick_review(
    session: AsyncSession, item: QuickReviewItem,
    *, state: Literal["deleted", "expired"] = "deleted",
) -> bool:
    """Caller holds the item row lock; terminal/assigned states never transition."""
    if state not in {"deleted", "expired"}:
        raise ValueError("Quick Review retirement must be deleted or expired")
    now = datetime.now(UTC)
    if item.state != "unassigned" or (state == "expired" and item.expires_at > now):
        return False
    item.state, item.updated_at = state, now
    await session.flush()
    return True


async def _queue_terminal_paths(
    session: AsyncSession, item: QuickReviewItem, manifests: SupabaseStorageService,
) -> bool:
    reservations = list((await session.execute(select(FileUploadReservation).where(
        FileUploadReservation.org_id == item.org_id,
        FileUploadReservation.quick_review_item_id == item.id,
    ))).scalars())
    if any(row.expires_at > datetime.now(UTC) for row in reservations):
        return False
    jobs = (await session.execute(text("""
        select file_version_id, status from public.processing_jobs
        where org_id=:org_id and quick_review_item_id=:item_id
    """), {"org_id": item.org_id, "item_id": item.id})).mappings().all()
    if any(row["status"] not in {"ready", "failed"} for row in jobs):
        return False
    extractions = list((await session.execute(select(ModelStructureExtraction).where(
        ModelStructureExtraction.org_id == item.org_id,
        ModelStructureExtraction.quick_review_item_id == item.id,
    ))).scalars())
    if any(row.status in {"pending", "running"} for row in extractions):
        return False

    # Once this atomic inventory exists, do not re-read a manifest that may
    # already have been removed successfully by a previous cleanup attempt.
    queued = (await session.execute(select(FileUploadCleanupWork.id).where(
        FileUploadCleanupWork.quick_review_item_id == item.id,
        FileUploadCleanupWork.org_id == item.org_id,
    ).limit(1))).scalar_one_or_none()
    if queued is not None:
        return True
    versions = list((await session.execute(select(FileVersion).join(
        ProjectFile, ProjectFile.id == FileVersion.file_id,
    ).where(ProjectFile.org_id == item.org_id,
            ProjectFile.quick_review_item_id == item.id,
            ProjectFile.project_id.is_(None)))).scalars())
    paths = {(DRAWINGS_BUCKET, row.storage_path) for row in versions if row.storage_path}
    for reservation in reservations:
        paths.add((reservation.staging_bucket, reservation.staging_path))
        paths.add((reservation.committed_bucket, reservation.committed_path))
    artifacts = (await session.execute(text("""
        select a.storage_path from public.processing_artifacts a
        join public.file_versions v on v.id=a.file_version_id and v.org_id=a.org_id
        join public.files f on f.id=v.file_id and f.org_id=v.org_id
        where f.org_id=:org_id and f.quick_review_item_id=:item_id and f.project_id is null
    """), {"org_id": item.org_id, "item_id": item.id})).scalars().all()
    paths.update((PROCESSING_ARTIFACTS_BUCKET, path) for path in artifacts)
    for job in jobs:
        if job["status"] == "failed":
            paths.update(await _listed_artifact_paths(manifests, f"{item.org_id}/{job['file_version_id']}"))
    for extraction in extractions:
        if extraction.status.startswith("skipped_"):
            continue
        path = extraction.manifest_path
        # The provider writes immutable generations beneath this exact version.
        prefix = f"{item.org_id}/assemblies/{extraction.file_version_id}/"
        if extraction.status == "failed" or not path:
            paths.update(await _listed_artifact_paths(manifests, prefix.rstrip("/")))
            continue
        if not path.startswith(prefix) or ".." in path.split("/"):
            return False
        manifest = json.loads(await asyncio.to_thread(
            manifests.download_from_bucket, PROCESSING_ARTIFACTS_BUCKET, path,
        ))
        geometries = manifest.get("geometries")
        if not isinstance(geometries, list):
            return False
        paths.add((PROCESSING_ARTIFACTS_BUCKET, path))
        generation_prefix = path.rsplit("/", 1)[0] + "/"
        for geometry in geometries:
            if not isinstance(geometry, dict):
                return False
            for key in ("source_step", "display_glb", "proxy_glb"):
                child = geometry.get(key)
                if child is None:
                    continue
                if not isinstance(child, str) or not child.startswith(generation_prefix) or ".." in child.split("/"):
                    return False
                paths.add((PROCESSING_ARTIFACTS_BUCKET, child))
    for bucket, path in sorted(paths):
        result = await session.execute(insert(FileUploadCleanupWork).values(
            id=uuid4(), org_id=item.org_id, actor_user_id=None,
            quick_review_item_id=item.id, bucket_id=bucket, storage_path=path,
        ).on_conflict_do_update(
            index_elements=["bucket_id", "storage_path"],
            set_={"actor_user_id": None, "quick_review_item_id": item.id,
                  "reservation_id": None, "completed_at": None},
            where=(FileUploadCleanupWork.org_id == item.org_id) & or_(
                FileUploadCleanupWork.quick_review_item_id.is_(None),
                FileUploadCleanupWork.quick_review_item_id == item.id,
            ),
        ).returning(FileUploadCleanupWork.id))
        if result.scalar_one_or_none() is None:
            raise ValueError("Cleanup path belongs to another owner")
    return True


async def _listed_artifact_paths(manifests: SupabaseStorageService, prefix: str) -> set[tuple[str, str]]:
    """Enumerate exact keys only below a server-derived org/version prefix."""
    keys = await asyncio.to_thread(manifests.list_prefix_objects, PROCESSING_ARTIFACTS_BUCKET, prefix)
    if any(not isinstance(key, str) or not key.startswith(prefix + "/") or ".." in key.split("/") for key in keys):
        raise ValueError("Artifact inventory escaped its version scope")
    return {(PROCESSING_ARTIFACTS_BUCKET, key) for key in keys}


async def cleanup_quick_reviews(
    sessions: async_sessionmaker[AsyncSession], storage: SupabaseFileUploadStorage,
    manifests: SupabaseStorageService, *, item_ids: tuple[UUID, ...] | None = None,
    limit: int = 100,
) -> dict[str, int]:
    """One bounded operational batch; tests always pass their captured item IDs."""
    if not 1 <= limit <= 100:
        raise ValueError("Quick Review cleanup batch must contain 1 to 100 items")
    statement = select(QuickReviewItem.id).where(or_(
        QuickReviewItem.state.in_(("expired", "deleted")),
        (QuickReviewItem.state == "unassigned") & (QuickReviewItem.expires_at <= datetime.now(UTC)),
    )).order_by(QuickReviewItem.updated_at, QuickReviewItem.id).limit(limit)
    if item_ids is not None:
        statement = statement.where(QuickReviewItem.id.in_(item_ids))
    async with sessions() as session:
        candidates = (await session.execute(statement)).scalars().all()
    counts = {"erased": 0, "deferred": 0, "failed": 0}
    for item_id in candidates:
        try:
            # Commit retirement before any provider work; a later provider
            # failure cannot make the expired item readable again.
            async with sessions.begin() as session:
                item = (await session.execute(select(QuickReviewItem).where(
                    QuickReviewItem.id == item_id,
                ).with_for_update())).scalar_one_or_none()
                if item is None or item.state == "assigned":
                    continue
                await retire_quick_review(session, item, state="expired")
            async with sessions.begin() as session:
                item = (await session.execute(select(QuickReviewItem).where(
                    QuickReviewItem.id == item_id,
                ).with_for_update())).scalar_one_or_none()
                if item is None or item.state not in {"expired", "deleted"}:
                    continue
                if not await _queue_terminal_paths(session, item, manifests):
                    counts["deferred"] += 1
                    continue
                org_id = item.org_id
            async with sessions() as session:
                work_ids = (await session.execute(select(FileUploadCleanupWork.id).where(
                    FileUploadCleanupWork.quick_review_item_id == item_id,
                    FileUploadCleanupWork.completed_at.is_(None),
                ).order_by(FileUploadCleanupWork.id))).scalars().all()
            for work_id in work_ids:
                async with sessions.begin() as session:
                    work = (await session.execute(select(FileUploadCleanupWork).where(
                        FileUploadCleanupWork.id == work_id,
                    ).with_for_update())).scalar_one_or_none()
                    if work is not None and work.completed_at is None:
                        await storage.remove(bucket=work.bucket_id, path=work.storage_path)
                        work.completed_at = datetime.now(UTC)
            async with sessions.begin() as session:
                item = (await session.execute(select(QuickReviewItem).where(
                    QuickReviewItem.id == item_id,
                ).with_for_update())).scalar_one_or_none()
                if item is None or item.state not in {"expired", "deleted"}:
                    continue
                pending = (await session.execute(select(FileUploadCleanupWork.id).where(
                    FileUploadCleanupWork.quick_review_item_id == item_id,
                    FileUploadCleanupWork.completed_at.is_(None),
                ).limit(1))).scalar_one_or_none()
                if pending is not None:
                    counts["deferred"] += 1
                    continue
                await session.execute(delete(FileUploadCleanupWork).where(
                    FileUploadCleanupWork.org_id == org_id,
                    FileUploadCleanupWork.quick_review_item_id == item_id,
                    FileUploadCleanupWork.completed_at.is_not(None),
                ))
                await session.delete(item)
            counts["erased"] += 1
        except Exception:
            # The terminal row / unacknowledged queue stays durable for the
            # next operational batch; never print provider credentials/paths.
            counts["failed"] += 1
    return counts
