"""Guest projections built from authorized subtrees, never the project graph."""
from uuid import UUID

from sqlalchemy import select

from app.api.contracts import VersionedApiError
from app.models.files import AssemblyUsage, Node, Part
from app.models.structure_captures import AssemblyStructureCaptureUsage
from app.repositories.guest_node_scope import guest_scope
from app.repositories.node_state import open_issue_counts, revision_files, NO_FILES, NO_OPEN_ISSUES
from app.schemas.parts import PartProjection, PartTree
from app.schemas.product_structure import ProductStructureProjection


def scoped(session, project_id):
    scope = guest_scope(session).for_project(project_id)
    if not scope.active_grants:
        raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "The shared node was not found.")
    return scope


async def structure(session, principal, project_id, *, include_revisions=False, scope_override=None):
    scope = scope_override or scoped(session, project_id)
    occurrences = scope.occurrences
    unique = {}
    for item in occurrences:
        unique.setdefault(UUID(item["part_id"]), item)
    nodes = {node.id: node for node in (await session.execute(select(Node).where(Node.id.in_(scope.release_ids)))).scalars()}
    counts = await open_issue_counts(session, organization_id=principal.requested_org_id, project_id=project_id, release_ids=scope.release_ids)
    files = await revision_files(session, organization_id=principal.requested_org_id, project_id=project_id, release_ids=scope.release_ids)
    definitions = []
    for part_id, item in unique.items():
        release_id = UUID(item["release_node_id"])
        node = nodes.get(release_id)
        count = counts.get(release_id, NO_OPEN_ISSUES)
        held = files.get(release_id, NO_FILES)
        definitions.append({"part_id": part_id, "kind": item["kind"], "name": item["name"],
            "part_number": item.get("part_number"), "identity_version": item["identity_row_version"],
            "current_release_id": release_id, "revision_number": item.get("revision_number"),
            "released_at": node.released_at if node else None, "has_open_change": False,
            "archived": False, "unplaced": False, "member_file_count": len(item.get("file_version_ids", [])),
            "files_editable": False, "open_blocker_count": count.blockers, "open_issue_count": count.issues,
            "drafts": [], "revision_files": {"model": held.model, "drawing": held.drawing}})
    edge_pairs = {}
    for grant in scope.active_grants:
        by_id = {item["id"]: item for item in grant.payload["occurrences"]}
        for item in by_id.values():
            if item.get("parent_id") and item.get("occurrence_path"):
                edge_pairs.setdefault(UUID(item["occurrence_path"][-1]), (by_id[item["parent_id"]], item, grant))
    rows = {row.id: row for row in (await session.execute(select(AssemblyUsage).where(AssemblyUsage.id.in_(edge_pairs)))).scalars()}
    historical = {grant.link_id: (grant.payload.get("navigation") or {}).get("context_release_node_id")
                  for grant in scope.active_grants
                  if (grant.payload.get("navigation") or {}).get("structure_mode") == "historical"}
    captures = {(row.release_node_id, row.usage_id): row for row in
        (await session.execute(select(AssemblyStructureCaptureUsage).where(
            AssemblyStructureCaptureUsage.release_node_id.in_([UUID(str(value)) for value in historical.values() if value]),
            AssemblyStructureCaptureUsage.usage_id.in_(edge_pairs)))).scalars()}
    usages = []
    identity = [1.,0.,0.,0.,0.,1.,0.,0.,0.,0.,1.,0.,0.,0.,0.,1.]
    for usage_id, (parent, child, grant) in edge_pairs.items():
        capture_id = historical.get(grant.link_id)
        row = captures.get((UUID(str(capture_id)), usage_id)) if capture_id else rows.get(usage_id)
        # Older share captures may not have an immutable placement row. Keep
        # their authorized topology, without borrowing metadata from a moved
        # live placement outside the share.
        if row is not None and (str(row.parent_assembly_part_id) != parent["part_id"]
                                or str(row.child_part_id) != child["part_id"]):
            row = None
        release_id = UUID(child["release_node_id"])
        held = files.get(release_id, NO_FILES)
        count = counts.get(release_id, NO_OPEN_ISSUES)
        usages.append({"usage_id": usage_id, "parent_assembly_part_id": parent["part_id"],
            "child_part_id": child["part_id"], "quantity": row.quantity if row else 1, "occurrence_name": row.occurrence_name if row else None,
            "reference_designator": row.reference_designator if row else None, "local_transform": list(row.local_transform) if row else identity,
            "sort_order": row.sort_order if row else 0, "row_version": (getattr(row, "row_version", None) or getattr(row, "usage_row_version", 1)) if row else 1,
            "pinned_release_node_id": release_id, "shown_release_node_id": release_id,
            "shown_revision_number": child.get("revision_number"), "open_blocker_count": count.blockers,
            "open_issue_count": count.issues, "shown_revision_files": {"model": held.model, "drawing": held.drawing}})
    lanes = None
    if include_revisions:
        lanes = [{"part_id": part_id, "nodes": [{"id": node.id, "kind": "release", "parent_id": None,
            "structure_snapshot_state": "captured" if unique[part_id]["kind"] == "assembly" else "not_applicable",
            "label": node.label, "state": "current", "revision_number": node.revision_number,
            "created_at": node.created_at, "promoted_checkin_id": node.promoted_checkin_id, "checkins": []}
            for node in nodes.values() if node.part_id == part_id and scope.expiry(part_id=part_id, release_node_id=node.id)]} for part_id in unique]
    return ProductStructureProjection.model_validate({"guest_scope": True, "roots": scope.roots,
        "root_part_id": scope.roots[0]["part_id"], "structure_version": "guest-read-only",
        "definitions": definitions, "usages": usages, "pins": [], "revisions": lanes})


async def tree(session, principal, project_id, *, include_revisions=False):
    projection = await structure(session, principal, project_id, include_revisions=include_revisions)
    scope = scoped(session, project_id)
    parent = {}
    depth = {}
    for grant in scope.active_grants:
        by_id = {item["id"]: item for item in grant.payload["occurrences"]}
        for item in by_id.values():
            part_id = UUID(item["part_id"])
            parent.setdefault(part_id, UUID(by_id[item["parent_id"]]["part_id"]) if item.get("parent_id") else None)
            depth.setdefault(part_id, len(item["occurrence_path"]))
    return PartTree.model_validate({"nodes": [{"id": item.part_id, "parent_part_id": parent[item.part_id],
        "depth": depth[item.part_id], **item.model_dump(exclude={"part_id"})} for item in projection.definitions],
        "revisions": projection.revisions})


def sanitize_part(session, projection):
    result = PartProjection.model_validate(projection)
    scope = scoped(session, result.project_id)
    occurrences = [item for item in scope.occurrences if str(item["part_id"]) == str(result.id)]
    if not occurrences:
        raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "The shared node was not found.")
    result.parent_part_id = None
    result.current_release_id = UUID(occurrences[0]["release_node_id"])
    result.members = [item for item in result.members if item.file_id in scope.file_ids]
    for item in result.members:
        if item.current_version_id not in scope.file_version_ids:
            item.current_version_id = None
    result.nodes = [node for node in result.nodes if scope.expiry(part_id=result.id, release_node_id=node.id)]
    for node in result.nodes:
        node.parent_id = node.based_on_release_id = node.incorporates_node_id = None
        permitted_children = set()
        for grant in scope.active_grants:
            by_id = {item["id"]: item for item in grant.payload["occurrences"]}
            for child in by_id.values():
                parent = by_id.get(child.get("parent_id"))
                if parent and str(parent["part_id"]) == str(result.id) and str(parent["release_node_id"]) == str(node.id):
                    permitted_children.add((str(child["part_id"]), str(child["release_node_id"]),
                                            str(child["occurrence_path"][-1])))
        node.pinned_children = [pin for pin in node.pinned_children
            if any(str(pin.child_part_id) == part and str(pin.child_release_node_id) == release
                   and (pin.usage_id is None or str(pin.usage_id) == usage)
                   for part, release, usage in permitted_children)]
        for checkin in node.checkins:
            checkin.files = [item for item in checkin.files if scope.expiry(part_id=result.id, release_node_id=node.id, file_version_id=item.file_version_id)]
            checkin.related_files = [item for item in checkin.related_files if scope.expiry(part_id=result.id, release_node_id=node.id, file_version_id=item.file_version_id)]
            checkin.review_summary = None
            for item in (*checkin.files, *checkin.related_files):
                item.can_download = True
    if result.current_release is not None and (result.current_release.id != result.current_release_id
            or not scope.expiry(part_id=result.id, release_node_id=result.current_release.id)):
        result.current_release = None
    return result


async def release_snapshot(session, principal, project_id, part_id, release):
    """Rebase the permitted occurrence subtree at the requested revision."""
    from dataclasses import replace
    from datetime import UTC, datetime
    from app.repositories.guest_node_scope import GuestNodeScope
    scope = scoped(session, project_id)
    if scope.expiry(part_id=part_id, release_node_id=release.id) is None:
        raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "The shared revision was not found.")
    grants = []
    for grant in scope.active_grants:
        by_id = {item["id"]: item for item in grant.payload["occurrences"]}
        roots = [item for item in by_id.values() if str(item["part_id"]) == str(part_id)
                 and str(item["release_node_id"]) == str(release.id)]
        for root in roots:
            chosen = {root["id"]}
            while True:
                expanded = chosen | {item["id"] for item in by_id.values() if item.get("parent_id") in chosen}
                if expanded == chosen:
                    break
                chosen = expanded
            occurrences = [{**item, "parent_id": None if item["id"] == root["id"] else item["parent_id"]}
                           for item in by_id.values() if item["id"] in chosen]
            grants.append(replace(grant, part_id=part_id, release_node_id=release.id,
                payload={**grant.payload, "occurrences": occurrences}))
    if not grants:
        raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "The shared revision was not found.")
    projection = await structure(session, principal, project_id, scope_override=GuestNodeScope(tuple(grants)))
    return {"state": "captured", "release_node_id": release.id, "root_part_id": part_id,
        "captured_at": max((grant.captured_at for grant in grants if grant.captured_at), default=release.created_at), "usages": [{
            "usage_id": item.usage_id, "parent_assembly_part_id": item.parent_assembly_part_id,
            "child_part_id": item.child_part_id, "quantity": item.quantity, "usage_row_version": item.row_version,
            "occurrence_name": item.occurrence_name, "reference_designator": item.reference_designator,
            "local_transform": item.local_transform, "sort_order": item.sort_order} for item in projection.usages],
        "definitions": [{"part_id": item.part_id, "kind": item.kind, "name": item.name,
                         "part_number": item.part_number, "deleted": False} for item in projection.definitions]}
