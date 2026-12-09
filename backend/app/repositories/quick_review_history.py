"""Assigned Quick Review history is a pinned snapshot, never an access grant."""
from sqlalchemy import select

from app.auth import InteractiveUserPrincipal
from app.models.files import FileVersion, Node, Part, ProjectFile
from app.models.quick_review import QuickReviewItem
from app.models.quick_review_assignment import QuickReviewAssignment
from app.models.tenancy import Project
from app.repositories.files import FileRepository
from app.repositories.organization_project import OrganizationProjectRepository
from app.repositories.project_catalog import ProjectCatalogRepository
from app.schemas.quick_review import QuickReviewAssignmentContext, QuickReviewCapabilities, QuickReviewFile, QuickReviewProjection


def assigned_review_scope(principal: InteractiveUserPrincipal):
    """Reuse the catalogue's current project/file policy for rows AND counts."""
    visible = OrganizationProjectRepository().visible_projects_statement(principal).subquery()
    return select(QuickReviewItem, QuickReviewAssignment, ProjectFile, FileVersion,
                  Node.promoted_checkin_id, Part.name, Project.name).select_from(QuickReviewItem).join(
        QuickReviewAssignment, QuickReviewAssignment.quick_review_item_id == QuickReviewItem.id,
    ).join(ProjectFile, ProjectFile.id == QuickReviewAssignment.file_id).join(
        FileVersion, FileVersion.id == QuickReviewAssignment.file_version_id,
    ).join(Node, Node.id == QuickReviewAssignment.part_release_id).join(
        Part, Part.id == QuickReviewAssignment.part_id,
    ).join(Project, Project.id == QuickReviewAssignment.project_id).where(
        QuickReviewItem.org_id == principal.requested_org_id,
        QuickReviewItem.state == "assigned",
        ProjectFile.org_id == QuickReviewItem.org_id,
        ProjectFile.project_id == QuickReviewAssignment.project_id,
        ProjectFile.deleted_at.is_(None),
        Project.id.in_(select(visible.c.id)),
        ProjectCatalogRepository()._file_readable_clause(principal, ProjectFile.id, Project.id),
    )


def assigned_review_projection(row) -> QuickReviewProjection:
    item, assignment, file, version, checkin_id, part_name, project_name = row
    files = FileRepository()
    return QuickReviewProjection(
        id=item.id, org_id=item.org_id, state="assigned", readiness="ready",
        last_activity_at=item.last_activity_at, expires_at=item.expires_at,
        created_at=item.created_at, updated_at=item.updated_at,
        file=QuickReviewFile.model_validate({**files.file_payload(file),
            "current_version_id": version.id, "versions": [files.version_payload(version)]}),
        capabilities=QuickReviewCapabilities(can_open=True),
        assignment=QuickReviewAssignmentContext(
            project_id=assignment.project_id, project_name=project_name,
            part_id=assignment.part_id, part_name=part_name,
            part_release_id=assignment.part_release_id, part_checkin_id=checkin_id,
            file_version_id=assignment.file_version_id,
            created_root_release_id=assignment.created_root_release_id,
            placement="placed" if assignment.created_root_release_id else "unplaced",
            assigned_at=assignment.assigned_at,
        ),
    )
