from datetime import datetime
from functools import lru_cache
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response

from app.api.dependencies import require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.core.runtime_database import get_runtime_database
from app.schemas.security_audit import AuditCategory, SecurityAuditPage
from app.services.security_audit_catalog import SecurityAuditService


router = APIRouter()


@lru_cache(maxsize=1)
def get_security_audit_service() -> SecurityAuditService:
    return SecurityAuditService(get_runtime_database())


@router.get("/organizations/{organization_id}/audit-events", response_model=SecurityAuditPage)
async def get_security_audit(
    organization_id: UUID, response: Response,
    category: AuditCategory | None = None, actor_user_id: UUID | None = None,
    target_user_id: UUID | None = None, project_id: UUID | None = None,
    start: datetime | None = Query(default=None, alias="from"),
    end: datetime | None = Query(default=None, alias="to"),
    cursor: str | None = Query(default=None, max_length=1024),
    limit: int = Query(default=50, ge=1, le=100),
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: SecurityAuditService = Depends(get_security_audit_service),
) -> SecurityAuditPage:
    response.headers["Cache-Control"] = "private, no-store"
    return await service.page(principal, organization_id, category=category, actor_user_id=actor_user_id,
                              target_user_id=target_user_id, project_id=project_id, start=start, end=end,
                              cursor=cursor, limit=limit)
