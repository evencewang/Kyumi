"""Service surface for the additive project/part catalog read model.

Thin transaction wrapper around the set-wise repository reads, following
the `ProjectAccessService` conventions. Authorization stays backend-owned
end to end: the repository loads batched facts, the pure policy engine
decides, and no catalog row is ever computed outside the caller's current
authorized scope.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import select, func
from sqlalchemy.exc import DBAPIError

from app.models.files import Part, Node, ProjectFile
from app.models.tenancy import Project
from app.services.part_catalog import RepositoryPartService
from app.services.guest_catalog import GuestCatalog, current_guest_scope
from app.schemas.versions import FileProjection
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import principal_transaction
from app.repositories.project_catalog import ProjectCatalogRepository
from app.repositories.project_groups import ProjectGroupRepository
from app.schemas.project_catalog import (
    CatalogSearchItem, CatalogSearchPage,
    ProjectCatalogFacets, ProjectCatalogDetailsPage, ProjectCatalogDetail,
    ProjectCatalogDetailSuccess, ProjectCatalogDetailFailure,
    PartCatalogItem,
    PartCatalogPage,
    ProjectCatalogItem,
    ProjectCatalogPage,
    catalog_cursor_binding,
    decode_catalog_cursor,
    encode_catalog_cursor,
)


class RepositoryProjectCatalogService:
    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        repository: ProjectCatalogRepository | None = None,
    ) -> None:
        self._database = database
        self._repository = repository or ProjectCatalogRepository()

    @staticmethod
    def _active_org_id(principal: InteractiveUserPrincipal) -> UUID:
        organization_id = principal.requested_org_id
        if organization_id is None:
            raise VersionedApiError(
                400,
                "ORGANIZATION_CONTEXT_REQUIRED",
                "An active organization is required.",
            )
        return organization_id

    async def _run(
        self,
        principal: InteractiveUserPrincipal,
        operation: Any,
    ) -> Any:
        try:
            async with principal_transaction(self._database, principal, repeatable_read=True) as session:
                return await operation(session)
        except VersionedApiError:
            raise
        except RuntimeDatabaseError as error:
            raise VersionedApiError(
                503,
                "PROJECT_CATALOG_UNAVAILABLE",
                "Project catalog services are temporarily unavailable.",
            ) from error
        except DBAPIError as error:
            raise VersionedApiError(
                503,
                "PROJECT_CATALOG_UNAVAILABLE",
                "Project catalog services are temporarily unavailable.",
            ) from error

    @staticmethod
    def _iso(value: datetime | None) -> str | None:
        return value.isoformat() if value is not None else None

    async def project_catalog(
        self,
        principal: InteractiveUserPrincipal,
        *,
        q: str | None = None,
        status: str | None = None,
        sort: str = "name",
        direction: str = "asc",
        limit: int = 50,
        cursor: str | None = None,
        group_id: UUID | None = None,
        ungrouped: bool = False,
        group_ids: list[UUID] | None = None,
        updated_within_days: int | None = None,
        page: int | None = None,
        project_ids: list[UUID] | None = None,
        selection: bool = False,
    ) -> ProjectCatalogPage:
        if updated_within_days not in (None, 7, 30):
            raise VersionedApiError(422, "INVALID_DATE_WINDOW", "Choose a 7 or 30 day window.")
        if group_id is not None and group_ids:
            group_ids = list(set(group_ids) | {group_id})
            group_id = None
        # A single UTC rolling boundary feeds both rows and total.
        updated_since = datetime.now(UTC) - timedelta(days=updated_within_days) if updated_within_days else None
        if (group_id is not None or group_ids) and ungrouped:
            raise VersionedApiError(400, "INVALID_GROUP_SCOPE", "Choose a group or Ungrouped projects, not both.")
        binding = catalog_cursor_binding(
            user_id=principal.user_id,
            org_id=self._active_org_id(principal),
            scope="project-catalog",
            q=q,
            status=status,
            sort=sort,
            direction=direction,
            group_id=group_id,
            ungrouped=ungrouped,
            group_ids=group_ids, updated_within_days=updated_within_days, project_ids=project_ids,
        )
        offset, restarted = decode_catalog_cursor(cursor, binding)

        async def operation(session: AsyncSession) -> ProjectCatalogPage:
            nonlocal offset
            if current_guest_scope(session) is not None:
                return (await GuestCatalog.load(session, principal)).project_page(
                    q=q, status=status, sort=sort, direction=direction, limit=limit,
                    offset=offset, page=page, binding=binding, restarted=restarted,
                    selection=selection, project_ids=project_ids, group_id=group_id,
                    group_ids=group_ids, updated_since=updated_since)
            if group_id is not None and await ProjectGroupRepository().get_visible(session, principal, group_id) is None:
                raise VersionedApiError(404, "RESOURCE_NOT_FOUND", "The requested group was not found.")
            total = await self._repository.project_count(
                session, principal, q=q, status=status, group_id=group_id, ungrouped=ungrouped, group_ids=group_ids, updated_since=updated_since, project_ids=project_ids
            )
            statement = self._repository.project_page_statement(
                principal, q=q, status=status, sort=sort, direction=direction,
                group_id=group_id, ungrouped=ungrouped, group_ids=group_ids, updated_since=updated_since, project_ids=project_ids,
            )
            if page is not None:
                offset = min(max(0, page - 1), max(0, (total - 1) // limit)) * limit
            if selection:
                offset = 0
            projects = list(
                (
                    await session.execute(statement if selection else statement.offset(offset).limit(limit))
                ).scalars()
            )
            items = await self._project_items(session, principal, projects)
            next_cursor = (
                encode_catalog_cursor(offset + limit, binding)
                if not selection and offset + limit < total
                else None
            )
            previous_cursor = (
                encode_catalog_cursor(max(0, offset - limit), binding)
                if offset > 0
                else None
            )
            return ProjectCatalogPage(
                items=items,
                total_count=total,
                next_cursor=next_cursor,
                previous_cursor=previous_cursor,
                offset=offset,
                restarted=restarted,
            )

        return await self._run(principal, operation)

    async def _project_items(self, session: AsyncSession, principal: InteractiveUserPrincipal, projects: list[Project]) -> list[ProjectCatalogItem]:
        organization_id = self._active_org_id(principal)
        page_ids = [project.id for project in projects]
        facts = await self._repository.load_policy_facts(
            session, principal, page_ids
        )
        counts = await self._repository.project_counts(session, page_ids, principal)
        definition_counts = await self._repository.visible_definition_counts(session, principal, page_ids)
        roots = await self._repository.project_root_assemblies(
            session, organization_id, page_ids
        )
        processing, _ = await self._repository.processing_states(
            session, organization_id, page_ids
        )
        items: list[ProjectCatalogItem] = []
        for project in projects:
            metadata = counts.get(project.id, {})
            capability = self._repository.project_capability(
                facts, principal, project.id, "project.read"
            )
            activity_candidates = [
                project.updated_at,
                metadata.get("thread_activity"),
                metadata.get("audit_activity"),
                metadata.get("review_activity"),
            ]
            last_activity = max(
                (value for value in activity_candidates if value is not None),
                default=project.updated_at,
            )
            root_part_id, current_release_id, revision_number = roots.get(
                project.id, (None, None, None)
            )
            items.append(
                ProjectCatalogItem(
                    id=project.id,
                    name=project.name,
                    description=project.description,
                    status=project.status,
                    created_at=self._iso(project.created_at) or "",
                    updated_at=self._iso(project.updated_at) or "",
                    last_activity_at=self._iso(last_activity),
                    content_updated_at=self._iso(project.content_updated_at),
                    part_count=definition_counts.get(project.id, 0) if root_part_id is not None else None,
                    file_count=int(metadata.get("file_count", 0)),
                    open_threads=int(metadata.get("open_threads", 0)),
                    active_review_count=int(
                        metadata.get("active_review_count", 0)
                    ),
                    root_part_id=root_part_id,
                    root_current_release_id=current_release_id,
                    assembly_revision_number=revision_number,
                    current_user_role_key=capability.effective_role_key,
                    current_user_permissions=list(capability.capability_keys),
                    project_number=project.project_number,
                    processing_state=processing.get(project.id),
                )
            )
        return items

    async def part_catalog(
        self,
        principal: InteractiveUserPrincipal,
        *,
        q: str | None = None,
        status: str | None = None,
        sort: str = "name",
        direction: str = "asc",
        limit: int = 50,
        cursor: str | None = None,
        project_lens: UUID | None = None,
        kinds: list[str] | None = None,
        updated_within_days: int | None = None,
        project_status: str | None = None,
        page: int | None = None,
        project_ids: list[UUID] | None = None,
        group_id: UUID | None = None,
    ) -> PartCatalogPage:
        if updated_within_days not in (None, 7, 30) or any(kind not in ('part', 'assembly') for kind in (kinds or [])):
            raise VersionedApiError(422, "INVALID_PART_FILTER", "Choose valid Part filters.")
        updated_since = datetime.now(UTC) - timedelta(days=updated_within_days) if updated_within_days else None
        binding = catalog_cursor_binding(
            user_id=principal.user_id,
            org_id=self._active_org_id(principal),
            scope="part-catalog",
            q=q,
            status=status,
            sort=sort,
            direction=direction,
            project_lens=project_lens,
            kinds=kinds, updated_within_days=updated_within_days, project_status=project_status, project_ids=project_ids, group_id=group_id,
        )
        offset, restarted = decode_catalog_cursor(cursor, binding)

        async def operation(session: AsyncSession) -> PartCatalogPage:
            nonlocal offset
            if current_guest_scope(session) is not None:
                return (await GuestCatalog.load(session, principal)).part_page(
                    q=q, status=status, sort=sort, direction=direction, limit=limit,
                    offset=offset, page=page, binding=binding, restarted=restarted,
                    project_lens=project_lens, kinds=kinds, updated_since=updated_since,
                    project_status=project_status, project_ids=project_ids, group_id=group_id)
            organization_id = self._active_org_id(principal)
            # The one SQL scope carries project visibility and `files.read`
            # eligibility for both the page and the count — no Python
            # load-all step, and the same predicate for both.
            total = await self._repository.part_count(
                session,
                principal,
                q=q,
                status=status,
                project_lens=project_lens,
                kinds=kinds, updated_since=updated_since, project_status=project_status, project_ids=project_ids, group_id=group_id,
            )
            statement = self._repository.part_page_statement(
                principal,
                q=q,
                status=status,
                sort=sort,
                direction=direction,
                project_lens=project_lens,
                kinds=kinds, updated_since=updated_since, project_status=project_status, project_ids=project_ids, group_id=group_id,
            )
            if page is not None:
                offset = min(max(0, page - 1), max(0, (total - 1) // limit)) * limit
            rows = (
                await session.execute(statement.offset(offset).limit(limit))
            ).all()
            # Capability facts are loaded batched for exactly the projects
            # that returned rows — never for every visible project — and the
            # pure engine decides from those facts.
            page_project_ids = sorted({row[0].project_id for row in rows})
            facts = await self._repository.load_policy_facts(
                session, principal, page_project_ids
            )
            _, part_processing = await self._repository.processing_states(
                session, organization_id, page_project_ids
            )
            items: list[PartCatalogItem] = []
            for part, project_name, revision_number, status_value in rows:
                capability = self._repository.project_capability(
                    facts, principal, part.project_id, "project.read"
                )
                items.append(
                    PartCatalogItem(
                        project_id=part.project_id,
                        project_name=project_name,
                        part_id=part.id,
                        name=part.name,
                        kind=part.kind,
                        part_number=part.part_number,
                        content_updated_at=self._iso(part.content_updated_at),
                        current_release_id=part.current_release_id,
                        part_revision_number=revision_number,
                        status=status_value,
                        processing_state=part_processing.get(part.id),
                        out_of_lens=bool(
                            project_lens is not None
                            and part.project_id != project_lens
                        ),
                        current_user_role_key=capability.effective_role_key,
                        current_user_permissions=list(capability.capability_keys),
                    )
                )
            next_cursor = (
                encode_catalog_cursor(offset + limit, binding)
                if offset + limit < total
                else None
            )
            previous_cursor = (
                encode_catalog_cursor(max(0, offset - limit), binding)
                if offset > 0
                else None
            )
            return PartCatalogPage(
                items=items,
                total_count=total,
                next_cursor=next_cursor,
                previous_cursor=previous_cursor,
                offset=offset,
                restarted=restarted,
            )

        return await self._run(principal, operation)


    async def catalog_facets(self, principal: InteractiveUserPrincipal) -> ProjectCatalogFacets:
        async def operation(session):
            if current_guest_scope(session) is not None:
                return (await GuestCatalog.load(session, principal)).facets()
            return await self._repository.catalog_facets(session, principal)
        return await self._run(principal, operation)

    async def project_details(self, principal: InteractiveUserPrincipal, *, project_ids: list[UUID]) -> ProjectCatalogDetailsPage:
        if not 1 <= len(project_ids) <= 18 or len(set(project_ids)) != len(project_ids):
            raise VersionedApiError(422, "INVALID_DETAIL_BATCH", "Choose between 1 and 18 distinct projects.")
        parts_service = RepositoryPartService(self._database)

        async def operation(session: AsyncSession) -> ProjectCatalogDetailsPage:
            items = []
            for project_id in project_ids:
                try:
                    # Each failure rolls back its own reads, retaining successful
                    # outcomes. Same principal/snapshot for structure/files/dates.
                    async with session.begin_nested():
                        structure = await parts_service._get_product_structure_in_session(session, principal, project_id=project_id)
                        parts = await parts_service._list_project_parts_in_session(session, principal, project_id=project_id)
                        files = await parts_service._list_project_files_in_session(session, principal, project_id=project_id)
                        org = self._active_org_id(principal)
                        project_date = (await session.execute(select(Project.content_updated_at).where(Project.org_id == org, Project.id == project_id))).scalar_one()
                        dates = (await session.execute(select(Part.id, Part.content_updated_at).where(
                            Part.org_id == org, Part.project_id == project_id,
                            Part.id.in_([d.part_id for d in structure.definitions]),
                        ))).all()
                        project_processing, part_processing = await self._repository.processing_states(session, org, [project_id])
                        visible_part_ids = {d.part_id for d in structure.definitions}
                        if current_guest_scope(session) is not None:
                            # Whole-project timestamps and conversion state can
                            # reveal activity on an unshared parent or sibling.
                            project_date = max((date for _, date in dates if date), default=None)
                            project_processing = {}
                        items.append(ProjectCatalogDetailSuccess(project_id=project_id, detail=ProjectCatalogDetail(
                            structure=structure, parts=parts.root, files=files.root,
                            content_updated_at=self._iso(project_date),
                            part_content_updated_at={str(id_): self._iso(date) for id_, date in dates},
                            processing_state=project_processing.get(project_id),
                            part_processing_state={str(id_): state for id_, state in part_processing.items() if id_ in visible_part_ids},
                        )))
                except VersionedApiError as error:
                    # A client-supplied hidden ID and an unknown ID are identical.
                    code = "RESOURCE_NOT_AVAILABLE" if error.status_code in (403, 404) else "PROJECT_DETAIL_UNAVAILABLE"
                    items.append(ProjectCatalogDetailFailure(project_id=project_id, error_code=code))
                except DBAPIError:
                    items.append(ProjectCatalogDetailFailure(project_id=project_id, error_code="PROJECT_DETAIL_UNAVAILABLE"))
            return ProjectCatalogDetailsPage(items=items)

        return await self._run(principal, operation)


    async def search(self, principal: InteractiveUserPrincipal, *, q: str, page: int = 1, limit: int = 18) -> CatalogSearchPage:
        async def operation(session: AsyncSession) -> CatalogSearchPage:
            if current_guest_scope(session) is not None:
                return (await GuestCatalog.load(session, principal)).search(q, page, limit)
            hits = self._repository.search_statement(principal, q)
            total = int((await session.execute(select(func.count()).select_from(hits))).scalar_one())
            actual_page = min(max(1, page), max(1, (total + limit - 1) // limit))
            offset = (actual_page - 1) * limit
            rows = (await session.execute(select(hits).order_by(hits.c.kind, func.lower(hits.c.display_name), hits.c.key).offset(offset).limit(limit))).mappings().all()
            project_ids = list({row['project_id'] for row in rows})
            projects = list((await session.execute(self._repository._organization_projects.visible_projects_statement(principal).where(Project.id.in_(project_ids)))).scalars())
            project_items = {item.id: item for item in await self._project_items(session, principal, projects)}
            part_ids = {row['part_id'] for row in rows if row['part_id'] is not None}
            part_rows = (await session.execute(select(Part, Node.revision_number).outerjoin(Node, Node.id == Part.current_release_id).where(Part.id.in_(part_ids)))).all()
            part_items = {}
            for part, revision in part_rows:
                project = project_items[part.project_id]
                part_items[part.id] = PartCatalogItem(project_id=part.project_id, project_name=project.name,
                    part_id=part.id, name=part.name, kind=part.kind, part_number=part.part_number,
                    current_release_id=part.current_release_id, part_revision_number=revision,
                    content_updated_at=self._iso(part.content_updated_at), status='unplaced',
                    current_user_role_key=project.current_user_role_key,
                    current_user_permissions=project.current_user_permissions)
            files = list((await session.execute(select(ProjectFile).where(ProjectFile.id.in_([row['file_id'] for row in rows if row['file_id'] is not None])))).scalars())
            file_items = {file.id: FileProjection.model_validate(file, from_attributes=True) for file in files}
            items = []
            for row in rows:
                if len(row['usage_path']) > 64:
                    raise VersionedApiError(503, 'SEARCH_STRUCTURE_UNAVAILABLE', 'The project structure cannot provide a valid search destination.')
                part = part_items.get(row['part_id'])
                if part is not None:
                    part = part.model_copy(update={'status': 'placed' if row['usage_path'] else 'unplaced'})
                items.append(CatalogSearchItem(kind=row['kind'], key=row['key'], project=project_items[row['project_id']],
                    part=part, file=file_items.get(row['file_id']), usage_path=row['usage_path'],
                    parent_path=row['parent_path'], parent_part_id=row['parent_part_id']))
            return CatalogSearchPage(items=items, total_count=total, offset=offset, page=actual_page)
        if not q.strip():
            return CatalogSearchPage(items=[], total_count=0, offset=0, page=1)
        return await self._run(principal, operation)
