"""Catalog projections built only from the caller's authorized shared subtrees.

The ordinary catalog queries aggregate whole projects. Guest collections use
the transaction's freshly resolved scope before searching, sorting or paging,
so hidden nodes cannot influence names, counts, destinations, or ordering.
"""
from datetime import datetime
from uuid import UUID

from sqlalchemy import select, tuple_

from app.models.collaboration import Thread
from app.models.files import Part, ProjectFile
from app.models.tenancy import Project
from app.schemas.project_access import ProjectProjection, ProjectSummaryProjection
from app.schemas.project_catalog import (
    CatalogKindFacets, CatalogProjectFacet, CatalogSearchItem, CatalogSearchPage,
    PartCatalogItem, PartCatalogPage, ProjectCatalogFacets, ProjectCatalogItem,
    ProjectCatalogPage, encode_catalog_cursor,
)
from app.schemas.versions import FileProjection


def current_guest_scope(session):
    return (getattr(session, "info", None) or {}).get("kyumi.guest_node_scope")


def scope_permissions(scope):
    return sorted({permission for item in scope.permissions for permission in item["permissions"]})


def _parts(scope):
    # Repeated placements do not multiply catalog counts. Each destination
    # below still carries the exact subtree-relative occurrence path.
    return {UUID(item["part_id"]): item for item in reversed(scope.occurrences)}


def _root_name(scope):
    parts = _parts(scope)
    roots = scope.roots
    return parts.get(roots[0]["part_id"], {}).get("name", "Shared node") if len(roots) == 1 else "Shared nodes"


async def project_projection(session, project, scope):
    """Project identity is a container; never project its original root or stats."""
    session.info.setdefault("kyumi.guest_node_checks", []).append((project.id, {}, "project.read"))
    parts = list((await session.execute(select(Part).where(
        Part.org_id == project.org_id, Part.project_id == project.id,
        Part.id.in_(scope.part_ids),
    ))).scalars())
    created = min((part.created_at for part in parts), default=project.created_at)
    updated = max((part.updated_at for part in parts), default=created)
    return ProjectProjection(
        id=project.id, org_id=project.org_id, name=_root_name(scope),
        description=None, project_number=None, status=project.status,
        created_by=None, created_at=created.isoformat(), updated_at=updated.isoformat(),
        root_part_id=scope.roots[0]["part_id"] if scope.roots else None,
        import_state=None, current_user_role_key="org.guest",
        current_user_permissions=scope_permissions(scope), guest_scope=True,
        roots=scope.roots, guest_permissions=scope.permissions,
    )


async def project_summary(session, project, scope):
    projection = await project_projection(session, project, scope)
    pairs = {(UUID(item["part_id"]), UUID(item["release_node_id"])) for item in scope.occurrences}
    threads = list((await session.execute(select(Thread).where(
        Thread.org_id == project.org_id, Thread.project_id == project.id,
        tuple_(Thread.part_id, Thread.release_node_id).in_(pairs),
        Thread.review_session_id.is_(None), Thread.archived_at.is_(None),
        Thread.status.in_(("open", "in_progress")),
    ))).scalars()) if pairs else []
    return ProjectSummaryProjection(**projection.model_dump(),
        file_count=len(scope.file_ids), open_threads=len(threads),
        last_activity_at=max([projection.updated_at, *(row.updated_at.isoformat() for row in threads)]),
        latest_review_id=None, latest_review_title=None, latest_review_status=None,
        latest_review_due_at=None, latest_review_decision_outcome=None,
        latest_review_decision_note=None, latest_review_decided_at=None,
        latest_decision_review_id=None, latest_decision_review_title=None,
        current_user_review_role=None,
    )


class GuestCatalog:
    def __init__(self, projects, parts, files, scopes):
        self.projects = projects
        self.parts = parts
        self.files = files
        self.scopes = scopes

    @classmethod
    async def load(cls, session, principal):
        scope = current_guest_scope(session)
        project_ids = {grant.project_id for grant in scope.grants}
        projects = list((await session.execute(select(Project).where(
            Project.org_id == principal.requested_org_id, Project.id.in_(project_ids),
        ))).scalars())
        project_items, part_items, file_items, scopes = {}, {}, {}, {}
        for project in projects:
            allowed = scope.for_project(project.id)
            if not allowed.roots:
                continue
            scopes[project.id] = allowed
            summary = await project_summary(session, project, allowed)
            root = _parts(allowed).get(summary.root_part_id, {})
            project_items[project.id] = ProjectCatalogItem(
                id=project.id, name=summary.name, status=summary.status,
                created_at=summary.created_at, updated_at=summary.updated_at,
                content_updated_at=summary.updated_at, last_activity_at=summary.last_activity_at,
                part_count=len(allowed.part_ids), file_count=summary.file_count,
                open_threads=summary.open_threads, root_part_id=summary.root_part_id,
                root_current_release_id=UUID(root["release_node_id"]) if root else None,
                assembly_revision_number=root.get("revision_number"),
                current_user_role_key="org.guest", current_user_permissions=summary.current_user_permissions,
            )
            for part_id, item in _parts(allowed).items():
                part_items[part_id] = PartCatalogItem(
                    project_id=project.id, project_name=summary.name, part_id=part_id,
                    name=item["name"], kind=item["kind"], part_number=item.get("part_number"),
                    current_release_id=UUID(item["release_node_id"]), part_revision_number=item.get("revision_number"),
                    content_updated_at=summary.updated_at, status="placed",
                    current_user_role_key="org.guest",
                    current_user_permissions=sorted({permission for entry in allowed.permissions
                        if str(entry["part_id"]) == str(part_id) for permission in entry["permissions"]}),
                )
            files = list((await session.execute(select(ProjectFile).where(
                ProjectFile.org_id == project.org_id, ProjectFile.project_id == project.id,
                ProjectFile.id.in_(allowed.file_ids),
            ))).scalars()) if allowed.file_ids else []
            for file in files:
                versions = [item for item in allowed.files if str(item["file_id"]) == str(file.id)]
                newest = max(versions, key=lambda item: item.get("version_number", 0))
                file_items[file.id] = FileProjection(
                    id=file.id, project_id=project.id, name=newest["file_name"],
                    file_type=newest["file_type"], current_version_id=newest["file_version_id"],
                    created_at=file.created_at, updated_at=file.created_at,
                )
        return cls(project_items, part_items, file_items, scopes)

    @staticmethod
    def _page(items, page_type, *, limit, offset, page, binding, restarted=False, selection=False):
        total = len(items)
        if page is not None:
            offset = min(max(0, page - 1), max(0, (total - 1) // limit)) * limit
        if selection:
            offset = 0
        return page_type(items=items if selection else items[offset:offset + limit], total_count=total,
            offset=offset, restarted=restarted,
            next_cursor=encode_catalog_cursor(offset + limit, binding) if not selection and offset + limit < total else None,
            previous_cursor=encode_catalog_cursor(max(0, offset - limit), binding) if offset > 0 else None)

    def project_page(self, *, q, status, sort, direction, limit, offset, page, binding,
                     restarted=False, selection=False, project_ids=None, group_id=None,
                     group_ids=None, updated_since=None):
        items = list(self.projects.values()) if not group_id and not group_ids else []
        if project_ids is not None:
            items = [item for item in items if item.id in project_ids]
        if q:
            items = [item for item in items if q.strip().casefold() in (item.name or "").casefold()]
        if status:
            items = [item for item in items if item.status == status or status == "active" and item.status == "creating"]
        if updated_since:
            items = [item for item in items if datetime.fromisoformat(item.updated_at) >= updated_since]
        field = {"last_activity": "last_activity_at", "assembly_revision": "assembly_revision_number", "updated": "updated_at", "created": "created_at"}.get(sort, sort)
        items.sort(key=lambda item: (getattr(item, field) or (0 if sort == "assembly_revision" else ""), str(item.id)), reverse=direction == "desc")
        return self._page(items, ProjectCatalogPage, limit=limit, offset=offset, page=page,
            binding=binding, restarted=restarted, selection=selection)

    def part_page(self, *, q, status, sort, direction, limit, offset, page, binding,
                  restarted=False, project_lens=None, kinds=None, updated_since=None,
                  project_status=None, project_ids=None, group_id=None):
        items = list(self.parts.values()) if group_id is None else []
        if q:
            items = [item for item in items if q.strip().casefold() in item.name.casefold()]
        if status:
            items = [item for item in items if item.status == status]
        if project_ids is not None:
            items = [item for item in items if item.project_id in project_ids]
        if kinds:
            items = [item for item in items if item.kind in kinds]
        if project_lens is not None and not q:
            items = [item for item in items if item.project_id == project_lens]
        if project_status:
            items = [item for item in items if self.projects[item.project_id].status == project_status]
        if updated_since:
            items = [item for item in items if item.content_updated_at and datetime.fromisoformat(item.content_updated_at) >= updated_since]
        field = {"part_revision": "part_revision_number", "updated": "content_updated_at"}.get(sort, sort)
        items.sort(key=lambda item: (getattr(item, field) or (0 if sort == "part_revision" else ""), str(item.part_id)), reverse=direction == "desc")
        items = [item.model_copy(update={"out_of_lens": project_lens is not None and item.project_id != project_lens}) for item in items]
        return self._page(items, PartCatalogPage, limit=limit, offset=offset, page=page, binding=binding, restarted=restarted)

    def facets(self):
        return ProjectCatalogFacets(projects=[CatalogProjectFacet(id=item.id, name=item.name,
            count=sum(part.project_id == item.id for part in self.parts.values())) for item in self.projects.values()],
            kinds=CatalogKindFacets(part=sum(item.kind == "part" for item in self.parts.values()),
                subassembly=sum(item.kind == "assembly" for item in self.parts.values())))

    def search(self, q, page, limit):
        needle = q.strip().casefold()
        items = []
        for project in self.projects.values():
            if needle in (project.name or "").casefold():
                items.append(CatalogSearchItem(kind="project", key=f"project:{project.id}", project=project))
        for project_id, scope in self.scopes.items():
            for item in scope.occurrences:
                part = self.parts[UUID(item["part_id"])]
                if needle not in part.name.casefold():
                    continue
                path = item.get("occurrence_path") or []
                items.append(CatalogSearchItem(kind="part", key=f"part:{project_id}:{part.part_id}:{'.'.join(path)}",
                    project=self.projects[project_id], part=part, usage_path=path, parent_path=path[:-1],
                    parent_part_id=UUID(item["parent_part_id"]) if item.get("parent_part_id") else None))
        for file in self.files.values():
            if needle in file.name.casefold():
                items.append(CatalogSearchItem(kind="file", key=f"file:{file.id}", project=self.projects[file.project_id], file=file))
        items = list({item.key: item for item in items}.values())
        items.sort(key=lambda item: (item.kind, item.key))
        actual_page = min(max(1, page), max(1, (len(items) + limit - 1) // limit))
        offset = (actual_page - 1) * limit
        return CatalogSearchPage(items=items[offset:offset + limit], total_count=len(items), offset=offset, page=actual_page)
