from fastapi import APIRouter

from app.api.routes.activity import router as activity_router
from app.api.routes.security_audit import router as security_audit_router
from app.api.routes.auth_logout import router as auth_logout_router
from app.api.routes.api_keys import router as api_keys_router
from app.api.routes.client_errors import router as client_errors_router
from app.api.routes.collaboration import router as collaboration_router
from app.api.routes.deletions import router as deletions_router
from app.api.routes.documents import router as documents_router
from app.api.routes.drafts import router as drafts_router
from app.api.routes.events import router as events_router
from app.api.routes.fai import router as fai_router
from app.api.routes.inbox import router as inbox_router
from app.api.routes.file_uploads import router as file_uploads_router
from app.api.routes.files import router as files_router
from app.api.routes.jobs import router as jobs_router
from app.api.routes.cad_annotations import router as cad_annotations_router
from app.api.routes.cad_kept_measurements import router as cad_kept_measurements_router
from app.api.routes.cad_viewer_preferences import router as cad_viewer_preferences_router
from app.api.routes.mnt_child_count_preferences import (
    router as mnt_child_count_preferences_router,
)
from app.api.routes.mnt_child_orders import router as mnt_child_orders_router
from app.api.routes.email_broadcasts import router as email_broadcasts_router
from app.api.routes.email_jobs import router as email_jobs_router
from app.api.routes.email_unsubscribe import router as email_unsubscribe_router
from app.api.routes.notification_preferences import router as notification_preferences_router
from app.api.routes.organizations import router as organizations_router
from app.api.routes.parts import router as parts_router
from app.api.routes.presence import router as presence_router
from app.api.routes.project_access import router as project_access_router
from app.api.routes.project_catalog import router as project_catalog_router
from app.api.routes.project_groups import router as project_groups_router
from app.api.routes.project_personal_state import router as project_personal_state_router
from app.api.routes.quick_review import router as quick_review_router
from app.api.routes.quick_review_assignment import router as quick_review_assignment_router
from app.api.routes.processing import router as processing_router
from app.api.routes.product_structure import router as product_structure_router
from app.api.routes.queue import router as queue_router
from app.api.routes.reports import router as reports_router
from app.api.routes.reviews import router as reviews_router
from app.api.routes.snapshot_sharing import router as snapshot_sharing_router
from app.api.routes.share_links import router as share_links_router
from app.api.routes.share_proposals import router as share_proposals_router
from app.api.routes.share_pins import router as share_pins_router
from app.api.routes.telemetry import router as telemetry_router
from app.api.routes.thread_attachments import router as thread_attachments_router
from app.api.routes.issue_uploads import router as issue_uploads_router
from app.api.routes.uprev import router as uprev_router
from app.api.routes.versions import router as versions_router


api_router = APIRouter()
api_router.include_router(activity_router, tags=["activity"])
api_router.include_router(security_audit_router, tags=["security-audit"])
api_router.include_router(auth_logout_router, tags=["authentication"])
api_router.include_router(client_errors_router, tags=["diagnostics"])
api_router.include_router(telemetry_router, tags=["diagnostics"])
api_router.include_router(cad_viewer_preferences_router, tags=["cad-viewer-preferences"])
api_router.include_router(cad_kept_measurements_router, tags=["cad-measurements"])
api_router.include_router(cad_annotations_router, tags=["cad-annotations"])
api_router.include_router(collaboration_router, tags=["collaboration"])
api_router.include_router(deletions_router, tags=["deletions"])
api_router.include_router(documents_router, tags=["documents"])
api_router.include_router(drafts_router, tags=["versions"])
api_router.include_router(uprev_router, tags=["versions"])
api_router.include_router(events_router, tags=["events"])
api_router.include_router(fai_router, tags=["fai"])
api_router.include_router(inbox_router, tags=["inbox"])
api_router.include_router(file_uploads_router, tags=["file-uploads"])
api_router.include_router(files_router, tags=["files"])
api_router.include_router(jobs_router, tags=["jobs"])
api_router.include_router(
    mnt_child_count_preferences_router,
    tags=["mnt-child-count-preferences"],
)
api_router.include_router(mnt_child_orders_router, tags=["mnt-child-orders"])
api_router.include_router(notification_preferences_router, tags=["notification-preferences"])
api_router.include_router(email_unsubscribe_router, tags=["email-unsubscribe"])
api_router.include_router(email_broadcasts_router, tags=["email-broadcasts"])
api_router.include_router(email_jobs_router, tags=["email-jobs"])
api_router.include_router(organizations_router, tags=["organizations"])
api_router.include_router(api_keys_router, tags=["organizations"])
api_router.include_router(parts_router, tags=["parts"])
api_router.include_router(presence_router, tags=["presence"])
api_router.include_router(project_access_router, tags=["project-access"])
api_router.include_router(project_catalog_router)
api_router.include_router(project_groups_router)
api_router.include_router(project_personal_state_router)
api_router.include_router(quick_review_router)
api_router.include_router(quick_review_assignment_router, tags=["quick-review"])
api_router.include_router(processing_router, tags=["processing"])
api_router.include_router(queue_router, tags=["collaboration"])
api_router.include_router(
    product_structure_router,
    tags=["product-structure"],
)
api_router.include_router(reports_router, tags=["reports"])
api_router.include_router(reviews_router, tags=["reviews"])
api_router.include_router(snapshot_sharing_router, tags=["share-links"])
api_router.include_router(share_links_router, tags=["share-links"])
api_router.include_router(share_proposals_router, tags=["share-links"])
api_router.include_router(share_pins_router, tags=["share-links"])
api_router.include_router(thread_attachments_router, tags=["thread-attachments"])
api_router.include_router(issue_uploads_router, tags=["thread-attachments"])
api_router.include_router(versions_router, tags=["versions"])
