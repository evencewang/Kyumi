from __future__ import annotations

from typing import Any, Mapping
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


_PUBLIC_VIEWER_ARTIFACT_KINDS = frozenset({"display", "proxy", "thumbnail"})


class SnapshotShareRepositoryError(RuntimeError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


class SnapshotSharingRepository:


    async def build_snapshot_payload(
        self,
        session: AsyncSession,
        link: Mapping[str, Any],
    ) -> tuple[dict[str, object], dict[str, object]]:
        rows = (
            await session.execute(
                text(
                    """
                    select member.role,
                           member.file_id,
                           member.file_name,
                           member.file_type,
                           member.file_version_id,
                           member.version_number,
                           member.mime_type,
                           member.source_storage_path,
                           fv.file_size_bytes,
                           latest_job.status::text as processing_status,
                           coalesce(artifacts.items, '[]'::jsonb) as artifacts,
                           bundle.thumbnail_path as bundle_thumbnail_path
                    from public.node_snapshot_share_files as member
                    join public.file_versions fv on fv.org_id=member.org_id and fv.id=member.file_version_id
                    left join lateral (
                      select bundle.thumbnail_path
                      from public.cad_bundles as bundle
                      where bundle.org_id = member.org_id
                        and bundle.file_version_id = member.file_version_id
                        and bundle.thumbnail_path is not null
                      limit 1
                    ) as bundle on true
                    left join lateral (
                      select job.status
                      from public.processing_jobs as job
                      where job.org_id = member.org_id
                        and job.file_version_id = member.file_version_id
                      order by job.created_at desc, job.id desc
                      limit 1
                    ) as latest_job on true
                    left join lateral (
                      select jsonb_agg(
                        jsonb_build_object(
                          'kind', artifact.kind,
                          'format', artifact.format,
                          'storage_path', artifact.storage_path
                        ) order by artifact.kind, artifact.id
                      ) as items
                      from public.processing_artifacts as artifact
                      where artifact.org_id = member.org_id
                        and artifact.file_version_id = member.file_version_id
                    ) as artifacts on true
                    where member.org_id = cast(:org_id as uuid)
                      and member.share_link_id = cast(:link_id as uuid)
                    order by member.ordinal
                    """
                ),
                {
                    "org_id": str(link["org_id"]),
                    "link_id": str(link["id"]),
                },
            )
        ).mappings().all()
        if not rows and not link.get("snapshot_payload"):
            raise SnapshotShareRepositoryError(
                "SNAPSHOT_SHARE_EMPTY",
                "Only a saved revision with files can be shared.",
            )

        public_files: list[dict[str, object]] = []
        private_files: list[dict[str, object]] = []
        for row in rows:
            artifacts = [
                item
                for item in list(row["artifacts"] or ())
                if isinstance(item, dict)
                and str(item.get("kind")) in _PUBLIC_VIEWER_ARTIFACT_KINDS
            ]
            # The lab bundle's thumbnail (cad-lab-port-v2 3.8) replaces the old processing
            # artifact's whenever the row holds one: a rebuild or a failed rebuild keeps the
            # previous picture served, so a guest sees what a member sees (3.8b fix round, CC88).
            bundle_thumbnail = row.get("bundle_thumbnail_path")
            if isinstance(bundle_thumbnail, str) and bundle_thumbnail:
                artifacts = [item for item in artifacts if str(item.get("kind")) != "thumbnail"]
                artifacts.append({"kind": "thumbnail", "format": "png", "storage_path": bundle_thumbnail})
            processing_status = (
                "ready"
                if artifacts
                else str(row["processing_status"] or "unavailable")
            )
            preview_source = str(row["mime_type"]) in {"application/pdf", "image/png", "image/jpeg", "image/webp"}
            public_files.append(
                {
                    "file_id": str(row["file_id"]),
                    "file_version_id": str(row["file_version_id"]),
                    "file_name": str(row["file_name"]),
                    "file_type": str(row["file_type"]),
                    "role": str(row["role"]),
                    "mime_type": str(row["mime_type"]),
                    "processing_status": processing_status,
                    "available_resources": (["display"] if preview_source else []) + [
                        str(item["kind"])
                        for item in artifacts
                        if item.get("kind")
                    ],
                }
            )
            private_files.append(
                {
                    "file_version_id": str(row["file_version_id"]),
                    "mime_type": str(row["mime_type"]),
                    "preview_source": preview_source,
                    "file_size_bytes": row["file_size_bytes"],
                    "source": {
                        "bucket": "drawings",
                        "storage_path": str(row["source_storage_path"]),
                    },
                    "artifacts": [
                        {
                            "kind": str(item["kind"]),
                            "format": str(item["format"]),
                            "bucket": "processing-artifacts",
                            "storage_path": str(item["storage_path"]),
                        }
                        for item in artifacts
                    ],
                }
            )
        if link.get("snapshot_payload"):
            projection = {key: value for key, value in link["snapshot_payload"].items()
                          if key != "checkin_owner_node_id"}
            projection["files"] = public_files
            return projection, {"files": private_files}
        projection: dict[str, object] = {
            "project": {"id": str(link["project_id"]), "name": str(link["project_name"])},
            "part": {"id": str(link["part_id"]), "name": str(link["part_name"])},
            "node": {
                "id": str(link["node_id"]),
                "kind": str(link["node_kind"]),
                "label": str(link["node_label"]),
                "state": (str(link["node_state"]) if link["node_state"] else None),
            },
            "checkin": {
                "id": str(link["checkin_id"]),
                "seq": int(link["checkin_seq"]),
                "note": str(link["checkin_note"]),
                "tags": list(link["checkin_tags"] or ()),
                "checked_in_at": link["checked_in_at"].isoformat(),
            },
            "files": public_files,
        }
        return projection, {"files": private_files}

    async def public_link(
        self,
        session: AsyncSession,
        *,
        organization_id: UUID,
        link_id: UUID,
        generation: int,
    ) -> Mapping[str, Any] | None:
        return (
            await session.execute(
                text(
                    """
                    select *
                    from public.node_snapshot_share_links
                    where org_id = cast(:org_id as uuid)
                      and id = cast(:link_id as uuid)
                      and generation = :generation
                      and revoked_at is null
                      and expires_at > clock_timestamp()
                    """
                ),
                {
                    "org_id": str(organization_id),
                    "link_id": str(link_id),
                    "generation": generation,
                },
            )
        ).mappings().one_or_none()
