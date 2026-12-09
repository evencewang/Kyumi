"""Authoritative deletion snapshot under the existing aggregate row locks.

No new deletion engine: this guards the existing atomic SQL coordinator. An
incoming reference owned outside the selection fails closed instead of moving
ownership or destroying somebody else's history.
"""

from __future__ import annotations
import hashlib
import json
from uuid import UUID
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from app.api.contracts import VersionedApiError

P = "select id from public.parts where project_id = any(cast(:ids as uuid[]))"
F = "select id from public.files where project_id = any(cast(:ids as uuid[]))"
N = f"select id from public.nodes where part_id in ({P})"
V = f"select id from public.file_versions where file_id in ({F})"
C = f"select id from public.checkins where node_id in ({N})"
T = "select id from public.threads where project_id = any(cast(:ids as uuid[]))"
# Parent rows are locked first. Inserts referencing them must acquire FK key
# locks, so they cannot slip between the snapshot and the coordinator commit.
ROWS = [
    ("projects", "id = any(cast(:ids as uuid[]))", True),
    ("project_product_roots", "project_id = any(cast(:ids as uuid[]))", False),
    ("parts", "project_id = any(cast(:ids as uuid[]))", True),
    ("files", "project_id = any(cast(:ids as uuid[]))", True),
    ("nodes", f"part_id in ({P})", True),
    ("file_versions", f"file_id in ({F})", True),
    ("threads", "project_id = any(cast(:ids as uuid[]))", True),
    ("part_members", f"part_id in ({P})", True),
    ("assembly_usages", "project_id = any(cast(:ids as uuid[]))", True),
    ("assembly_revision_usages", "project_id = any(cast(:ids as uuid[]))", False),
    ("revision_children", f"parent_part_id in ({P})", False),
    ("checkins", f"node_id in ({N})", False),
    ("checkin_files", f"checkin_id in ({C})", False),
    ("related_file_associations", f"checkin_id in ({C})", True),
    ("version_snapshots", "project_id = any(cast(:ids as uuid[]))", False),
    ("documents", "project_id = any(cast(:ids as uuid[]))", True),
    ("thread_messages", f"thread_id in ({T})", True),
    ("thread_attachments", f"thread_id in ({T})", True),
]

FKS = text("""
select s.relname as source, t.relname as target,
 array(select a.attname from unnest(c.conkey) with ordinality k(num,ord)
       join pg_attribute a on a.attrelid=s.oid and a.attnum=k.num order by k.ord) as source_keys,
 array(select a.attname from unnest(c.confkey) with ordinality k(num,ord)
       join pg_attribute a on a.attrelid=t.oid and a.attnum=k.num order by k.ord) as target_keys,
 array(select a.attname from pg_attribute a where a.attrelid=s.oid and a.attnum>0 and not a.attisdropped) as columns
from pg_constraint c join pg_class s on s.oid=c.conrelid join pg_class t on t.oid=c.confrelid
where c.contype='f' and s.relnamespace='public'::regnamespace and t.relnamespace='public'::regnamespace
 and t.relname in ('parts','files','file_versions','nodes','checkins')
order by s.relname,c.conname
""")


def _owner(source: str, columns: set[str]) -> str | None:
    if source == "cad_annotations":
        # part_id identifies a body in the CAD file's topology, not a UUID
        # in public.parts. The annotation's tenant-composite file-version FK
        # and the same file-policy path used by its service own the row.
        if not {"org_id", "file_version_id"}.issubset(columns):
            return None
        return (
            "(select f.project_id from public.file_versions v "
            "join public.files f on f.org_id=v.org_id and f.id=v.file_id "
            "where v.org_id=r.org_id and v.id=r.file_version_id)"
        )
    # Prefer the referencing aggregate over the referenced file/Part. This is
    # essential for history rows which pin a file from another project.
    for col, sql in [
        ("project_id", "r.project_id"),
        ("thread_id", "(select project_id from public.threads where id=r.thread_id)"),
        (
            "parent_part_id",
            "(select project_id from public.parts where id=r.parent_part_id)",
        ),
        (
            "assembly_part_id",
            "(select project_id from public.parts where id=r.assembly_part_id)",
        ),
        ("part_id", "(select project_id from public.parts where id=r.part_id)"),
        (
            "node_id",
            "(select p.project_id from public.nodes n join public.parts p on p.id=n.part_id where n.id=r.node_id)",
        ),
        (
            "checkin_id",
            "(select p.project_id from public.checkins c join public.nodes n on n.id=c.node_id join public.parts p on p.id=n.part_id where c.id=r.checkin_id)",
        ),
        (
            "release_node_id",
            "(select p.project_id from public.nodes n join public.parts p on p.id=n.part_id where n.id=r.release_node_id)",
        ),
        ("file_id", "(select project_id from public.files where id=r.file_id)"),
        (
            "file_version_id",
            "(select f.project_id from public.file_versions v join public.files f on f.id=v.file_id where v.id=r.file_version_id)",
        ),
    ]:
        if col in columns:
            return sql
    return None


async def project_deletion_impact(session: AsyncSession, ids: list[UUID]) -> dict:
    params = {"ids": ids}
    for table, where, lock in ROWS:
        if lock:
            # Stable ordering avoids concurrent overlapping selections reversing
            # aggregate locks. All identifiers are constants above.
            await session.execute(
                text(
                    f"SELECT 1 FROM public.{table} WHERE {where} ORDER BY ctid FOR UPDATE"
                ),
                params,
            )
    missing_root = await session.scalar(
        text(
            "SELECT EXISTS(SELECT 1 FROM public.parts p WHERE p.project_id=any(cast(:ids as uuid[])) AND NOT EXISTS(SELECT 1 FROM public.project_product_roots r WHERE r.project_id=p.project_id))"
        ),
        params,
    )
    if missing_root:
        raise VersionedApiError(
            503,
            "PROJECT_DELETE_STRUCTURE_UNAVAILABLE",
            "The project root could not be verified. Deletion preview is unavailable.",
        )
    target_ids = {"parts": P, "files": F, "file_versions": V, "nodes": N, "checkins": C}
    for fk in (await session.execute(FKS)).mappings():
        source = fk["source"]
        target = fk["target"]
        # Names come only from the database catalog; quote every identifier.
        quote = lambda value: '"' + value.replace('"', '""') + '"'
        join = " AND ".join(
            f"r.{quote(a)}=t.{quote(b)}"
            for a, b in zip(fk["source_keys"], fk["target_keys"])
        )
        owner = _owner(source, set(fk["columns"]))
        outside = (
            f"({owner} is null or not ({owner}=any(cast(:ids as uuid[]))))"
            if owner
            else "true"
        )
        exists = await session.scalar(
            text(
                f"SELECT EXISTS(SELECT 1 FROM public.{quote(source)} r JOIN public.{quote(target)} t ON {join} WHERE t.id IN ({target_ids[target]}) AND {outside})"
            ),
            params,
        )
        if exists:
            raise VersionedApiError(
                409,
                "PROJECT_DELETE_SHARED_CONTENT",
                "Some content is still referenced outside this selection. Remove those references or archive the projects instead.",
            )
    digest = hashlib.sha256()
    for table, where, _ in ROWS:
        values = (
            await session.execute(
                text(
                    f"SELECT to_jsonb(r)::text FROM public.{table} r WHERE {where} ORDER BY to_jsonb(r)::text"
                ),
                params,
            )
        ).scalars()
        digest.update(table.encode())
        for value in values:
            digest.update(value.encode())
            digest.update(b"\n")
    counts = (
        (
            await session.execute(
                text(f"""SELECT
       (select count(*) from public.parts p where p.project_id=any(cast(:ids as uuid[])) and p.deleted_at is null
        and not exists(select 1 from public.project_product_roots root where root.root_part_id=p.id)) as parts,
       (select count(*) from public.files where project_id=any(cast(:ids as uuid[])) and deleted_at is null) as files,
       (select count(*) from public.threads where project_id=any(cast(:ids as uuid[])) and status in ('open','in_progress') and archived_at is null) as open_threads
    """),
                params,
            )
        )
        .mappings()
        .one()
    )
    return {
        "project_ids": ids,
        "impact_token": digest.hexdigest(),
        "project_count": len(ids),
        **dict(counts),
    }
