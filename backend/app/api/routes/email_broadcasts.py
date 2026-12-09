"""Staff email broadcasts (OpenSpec change email-notifications).

Staff are the Kyumi accounts listed in KYUMI_STAFF_USER_IDS. Everyone else, signed in or not,
gets the same 404 as an unknown route, so the routes do not advertise themselves.
"""

from __future__ import annotations

from functools import lru_cache
from uuid import UUID

import httpx
from fastapi import APIRouter, Depends, Response

from app.api.contracts import VersionedApiError
from app.api.dependencies import optional_supabase_user
from app.auth import InteractiveUserPrincipal
from app.core.config import get_settings
from app.core.runtime_database import get_runtime_database
from app.schemas.email_broadcasts import (
    CreateEmailBroadcastCommand,
    EmailBroadcastPreview,
    EmailBroadcastStatus,
    EmailBroadcastTestResult,
    TestEmailBroadcastCommand,
)
from app.services.email_broadcasts import EmailBroadcastService
from app.services.email_recipients import list_accounts, supabase_admin_page_fetcher
from app.services.notification_email import NotificationEmailContext, smtp_settings

router = APIRouter()


def require_staff_user(
    principal: InteractiveUserPrincipal | None = Depends(optional_supabase_user),
) -> InteractiveUserPrincipal:
    if principal is None or principal.credential is not None or principal.user_id not in get_settings().staff_user_ids:
        raise VersionedApiError(404, "NOT_FOUND", "Not Found")
    return principal


@lru_cache(maxsize=1)
def get_email_broadcast_service() -> EmailBroadcastService:
    settings = get_settings()

    async def accounts():
        async with httpx.AsyncClient() as client:
            return await list_accounts(supabase_admin_page_fetcher(
                supabase_url=settings.supabase_url,
                service_role_key=settings.supabase_service_role_key,
                client=client,
            ))

    return EmailBroadcastService(
        get_runtime_database(),
        list_accounts=accounts,
        context=NotificationEmailContext.from_settings(settings),
        smtp=smtp_settings(settings) if settings.smtp_host else None,
    )


@router.post("/admin/email-broadcasts", response_model=EmailBroadcastStatus | EmailBroadcastPreview, status_code=202)
async def create_email_broadcast(
    command: CreateEmailBroadcastCommand,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_staff_user),
    service: EmailBroadcastService = Depends(get_email_broadcast_service),
) -> EmailBroadcastStatus | EmailBroadcastPreview:
    """Queue eligible subscribers, optionally within recipient_emails (`dry_run` only counts)."""
    response.headers["Cache-Control"] = "no-store"
    result = await service.create(principal, command)
    if isinstance(result, EmailBroadcastPreview):
        response.status_code = 200
    return result


@router.get("/admin/email-broadcasts/{broadcast_id}", response_model=EmailBroadcastStatus)
async def get_email_broadcast(
    broadcast_id: UUID,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_staff_user),
    service: EmailBroadcastService = Depends(get_email_broadcast_service),
) -> EmailBroadcastStatus:
    """How far a broadcast has got."""
    response.headers["Cache-Control"] = "no-store"
    return await service.status(principal, broadcast_id)


@router.post("/admin/email-broadcasts/test", response_model=EmailBroadcastTestResult)
async def test_email_broadcast(
    command: TestEmailBroadcastCommand,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_staff_user),
    service: EmailBroadcastService = Depends(get_email_broadcast_service),
) -> EmailBroadcastTestResult:
    """Send the email to the given addresses only; nothing is stored."""
    response.headers["Cache-Control"] = "no-store"
    return await service.send_test(principal, command)
