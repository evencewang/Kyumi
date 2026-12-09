"""Capture one subtree once, preserving repeated placements and exact files."""
from __future__ import annotations

from collections import defaultdict
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.schemas.share_links import CreateShareLinkCommand
from app.repositories.structure_captures import load_capture, snapshot_states

MAX_OCCURRENCES = 2000


async def _rows(session: AsyncSession, sql: str, params: dict[str, Any]):
    return (await session.execute(text(sql), params)).mappings().all()


async def capture_share(session: AsyncSession, organization_id: UUID, project_id: UUID,
                        command: CreateShareLinkCommand) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    params = {"org": str(organization_id), "project": str(project_id)}
    definitions = {str(row["id"]): dict(row) for row in await _rows(session, """
        select p.*, project.name as project_name from public.parts p
        join public.projects project on project.org_id=p.org_id and project.id=p.project_id
        where p.org_id=cast(:org as uuid) and p.project_id=cast(:project as uuid)
        order by p.id limit 10001
    """, params)}
    selected = definitions.get(str(command.part_id))
    if selected is None or (selected["deleted_at"] is not None and command.structure_mode != "historical"):
        raise VersionedApiError(404, "PART_NOT_FOUND", "The node was not found.")
    if len(definitions) > 10000:
        raise VersionedApiError(422, "SHARE_TOO_LARGE", "Share a smaller project.")
    usages = await _rows(session, """
        select * from public.assembly_usages where org_id=cast(:org as uuid)
          and project_id=cast(:project as uuid) and retired_at is null
        order by sort_order,id limit 20001
    """, params)
    if len(usages) > 20000:
        raise VersionedApiError(422, "SHARE_TOO_LARGE", "Share a smaller project.")
    by_parent: dict[str, list[Any]] = defaultdict(list)
    by_id = {}
    for usage in usages:
        by_parent[str(usage["parent_assembly_part_id"])].append(usage)
        by_id[str(usage["id"])] = usage
    draft = None
    if command.draft_id:
        found = await _rows(session, """select * from public.drafts where org_id=cast(:org as uuid)
            and project_id=cast(:project as uuid) and id=cast(:draft as uuid)
            and part_id=cast(:part as uuid) and deleted_at is null""",
            {**params, "draft": str(command.draft_id), "part": str(command.part_id)})
        if not found:
            raise VersionedApiError(404, "DRAFT_NOT_FOUND", "The draft was not found.")
        draft = found[0]
    selected_release = (draft["from_release_node_id"] if draft else command.release_node_id)
    if selected_release is None and command.occurrence_path:
        selected_release = by_id.get(str(command.occurrence_path[-1]), {}).get("pinned_release_node_id")
    selected_release = selected_release or selected["current_release_id"]
    if command.structure_mode == "historical":
        context_part = command.context_root_part_id or command.part_id
        context_release = command.context_release_node_id or UUID(str(selected_release))
        context_rows = await _rows(session, """select p.kind from public.parts p
            join public.nodes n on n.org_id=p.org_id and n.part_id=p.id
            where p.org_id=cast(:org as uuid) and p.project_id=cast(:project as uuid)
              and p.id=cast(:part as uuid) and n.id=cast(:release as uuid) and n.kind='release'""",
            {**params, "part": str(context_part), "release": str(context_release)})
        if not context_rows:
            raise VersionedApiError(404, "REVISION_NOT_FOUND", "The inspection revision was not found.")
        states = await snapshot_states(session, organization_id=organization_id,
                                       release_ids=[context_release])
        state = states.get(context_release)
        if state == "captured":
            _header, captured, captured_parts = await load_capture(session,
                organization_id=organization_id, project_id=project_id,
                part_id=context_part, release_id=context_release)
            # A revision captures topology, not child revisions. Resolve the captured
            # definitions at share creation, then freeze those exact revisions below.
            by_parent.clear()
            by_id.clear()
            for edge in captured:
                usage = {
                    "id": edge.usage_id, "child_part_id": edge.child_part_id,
                    "parent_assembly_part_id": edge.parent_assembly_part_id,
                    "pinned_release_node_id": None}
                by_parent[str(edge.parent_assembly_part_id)].append(usage)
                by_id[str(edge.usage_id)] = usage
            for part in captured_parts:
                definitions[str(part.id)] = {column.name: getattr(part, column.name)
                                             for column in part.__table__.columns}
        elif state == "not_applicable":
            by_parent.clear()
            by_id.clear()
        elif state != "initial_open":
            raise VersionedApiError(409, "SHARE_STRUCTURE_UNAVAILABLE",
                                    "This revision has no captured structure to share.")
    if command.occurrence_path or command.structure_mode == "historical":
        if command.structure_mode == "historical":
            current = str(command.context_root_part_id or command.part_id)
        else:
            roots = await _rows(session, """select root_part_id from public.project_product_roots
                where org_id=cast(:org as uuid) and project_id=cast(:project as uuid)""", params)
            current = str(roots[0]["root_part_id"]) if roots else None
        for usage_id in command.occurrence_path:
            usage = by_id.get(str(usage_id))
            if usage is None or str(usage["parent_assembly_part_id"]) != current:
                raise VersionedApiError(409, "SHARE_TARGET_MOVED", "The selected placement changed. Select it again.")
            current = str(usage["child_part_id"])
        if current != str(command.part_id):
            raise VersionedApiError(409, "SHARE_TARGET_MOVED", "The selected placement changed. Select it again.")
    releases: dict[str, Any] = {}
    file_cache: dict[tuple[str, str | None], list[dict[str, Any]]] = {}
    unique_files: dict[str, dict[str, Any]] = {}
    occurrences: list[dict[str, Any]] = []

    async def visit(part_id: str, release_id: Any, parent: str | None, path: list[str],
                    ancestry: frozenset[str], subject_draft: Any = None) -> None:
        if part_id in ancestry or len(path) > 64 or len(occurrences) >= MAX_OCCURRENCES:
            raise VersionedApiError(422, "SHARE_TOO_LARGE", "Choose a smaller subtree to share.")
        definition = definitions.get(part_id)
        if definition is None or release_id is None:
            raise VersionedApiError(409, "SHARE_TARGET_UNAVAILABLE", "A shared node has no available revision.")
        release_key = str(release_id)
        if release_key not in releases:
            rows = await _rows(session, """select n.*,c.seq,c.note,c.tags,c.checked_in_at,c.node_id as checkin_owner_node_id
                from public.nodes n left join public.checkins c
                on c.org_id=n.org_id and c.id=n.promoted_checkin_id
                where n.org_id=cast(:org as uuid) and n.id=cast(:release as uuid)
                  and n.part_id=cast(:part as uuid) and n.kind='release'""",
                {"org": str(organization_id), "release": release_key, "part": part_id})
            if not rows:
                raise VersionedApiError(404, "REVISION_NOT_FOUND", "The revision was not found.")
            releases[release_key] = rows[0]
        release = releases[release_key]
        draft_key = str(subject_draft["id"]) if subject_draft else None
        cache_key = (release_key, draft_key)
        if cache_key not in file_cache:
            membership = ("select file_version_id, slot as role, classification from public.draft_files "
                          "where org_id=cast(:org as uuid) and draft_id=cast(:draft as uuid)"
                          if subject_draft else
                          "select file_version_id,role,null::text as classification from public.checkin_files "
                          "where org_id=cast(:org as uuid) and checkin_id=cast(:checkin as uuid) "
                          "union all select file_version_id,'related',classification from public.related_file_associations "
                          "where org_id=cast(:org as uuid) and checkin_id=cast(:checkin as uuid) and removed_at is null")
            rows = await _rows(session, f"""select fv.id as file_version_id, f.id as file_id,
                f.name as file_name,f.file_type::text,fv.version_number,fv.mime_type,
                fv.storage_path as source_storage_path,m.role,m.classification
                from ({membership}) m join public.file_versions fv
                on fv.org_id=cast(:org as uuid) and fv.id=m.file_version_id
                join public.files f on f.org_id=fv.org_id and f.id=fv.file_id
                where f.project_id=cast(:project as uuid) order by m.role,fv.id""",
                {**params, "draft": draft_key, "checkin": str(release["promoted_checkin_id"]) if release["promoted_checkin_id"] else None})
            file_cache[cache_key] = [dict(row) for row in rows]
        files = file_cache[cache_key]
        occurrence_id = str(uuid4())
        occurrence = {
            "id": occurrence_id, "parent_id": parent, "part_id": part_id,
            "release_node_id": release_key, "draft_id": draft_key,
            "name": definition["name"], "description": definition.get("description", ""),
            "identity_row_version": str(definition["identity_row_version"]),
            "part_number": definition["part_number"], "kind": definition["kind"],
            "revision_number": release["revision_number"], "occurrence_path": path,
            "draft_updated_at": subject_draft["updated_at"].isoformat() if subject_draft else None,
            "file_version_ids": [str(file["file_version_id"]) for file in files],
            "files": [{"file_version_id": str(file["file_version_id"]), "slot": file["role"],
                       "classification": file["classification"]} for file in files],
        }
        occurrences.append(occurrence)
        for file in files:
            unique_files.setdefault(str(file["file_version_id"]), {
                **file, "part_id": part_id, "release_node_id": release_key,
            })
        for usage in by_parent.get(part_id, []):
            child = definitions.get(str(usage["child_part_id"]))
            if child is None or (command.structure_mode == "live" and child["deleted_at"] is not None):
                continue
            await visit(str(child["id"]), usage["pinned_release_node_id"] or child["current_release_id"],
                        occurrence_id, [*path, str(usage["id"])], ancestry | {part_id})

    await visit(str(command.part_id), selected_release, None, [], frozenset(), draft)
    release = releases[str(selected_release)]
    payload = {
        "project": {"id": str(project_id), "name": selected["project_name"]},
        "part": {"id": str(command.part_id), "name": selected["name"]},
        "node": {"id": str(selected_release), "kind": "draft" if draft else "release",
                 "label": draft["name"] or "Draft" if draft else release["label"] or f"Revision {release['revision_number']}",
                 "state": draft["state"] if draft else None},
        "checkin": ({"id": str(release["promoted_checkin_id"]), "seq": release["seq"],
                     "note": release["note"], "tags": release["tags"],
                     "checked_in_at": release["checked_in_at"].isoformat()} if release["promoted_checkin_id"] else None),
        "checkin_owner_node_id": str(release["checkin_owner_node_id"]) if release["checkin_owner_node_id"] else None,
        "subject_kind": "draft" if draft else "revision", "draft_id": str(draft["id"]) if draft else None,
        "target_occurrence_id": occurrences[0]["id"], "occurrences": occurrences,
    }
    return payload, list(unique_files.values())
