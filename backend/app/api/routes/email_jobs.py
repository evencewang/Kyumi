"""Staff-only job API and public per-address unsubscribe landing page."""
from functools import lru_cache
from html import escape
from typing import Annotated
from uuid import UUID

import httpx
from fastapi import APIRouter, Depends, Query, Response
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, ConfigDict, Field, StrictStr, field_validator

from app.api.contracts import VersionedApiError
from app.api.routes.email_broadcasts import require_staff_user
from app.auth import InteractiveUserPrincipal
from app.core.config import get_settings
from app.core.runtime_database import get_runtime_database
from app.schemas.email_jobs import (
    EmailJobPreview,
    EmailJobStatus,
    PrepareEmailJob,
    RetryEmailJob,
    SubmitEmailJob,
    TestEmailJob,
)
from app.services.email_job_recipients import job_account_lookup, list_job_accounts
from app.services.email_jobs import EmailJobService
from app.services.email_recipients import supabase_admin_page_fetcher

router = APIRouter()


@lru_cache(maxsize=1)
def get_email_job_service():
    settings = get_settings()
    async def accounts():
        async with httpx.AsyncClient() as client:
            return await list_job_accounts(supabase_admin_page_fetcher(supabase_url=settings.supabase_url,
                service_role_key=settings.supabase_service_role_key, client=client))
    return EmailJobService(get_runtime_database(), settings=settings, list_accounts=accounts,
        lookup_account=job_account_lookup(supabase_url=settings.supabase_url, service_role_key=settings.supabase_service_role_key))


Staff = Annotated[InteractiveUserPrincipal, Depends(require_staff_user)]
Service = Annotated[EmailJobService, Depends(get_email_job_service)]


async def template_operation(operation):
    from app.services.toldem_transport import ToldemTransportError
    try:
        return await operation
    except ToldemTransportError as error:
        if error.code == "unknown_template":
            raise VersionedApiError(404, "EMAIL_TEMPLATE_NOT_FOUND", "That email template does not exist.") from error
        if error.code in {"invalid_template_data", "invalid_request"}:
            raise VersionedApiError(422, "EMAIL_TEMPLATE_INVALID", "The template data is not valid.") from error
        raise VersionedApiError(503, "EMAIL_TEMPLATES_UNAVAILABLE", "Email templates are unavailable right now.") from error


def private_headers(response: Response):
    response.headers["Cache-Control"] = "no-store"


@router.get("/admin/email-jobs/capabilities")
async def capabilities(response: Response, principal: Staff, service: Service):
    private_headers(response)
    return {"version": 1, "configured": service.settings.email_jobs_enabled,
            "features": ["prepare_submit", "file_audience", "html_document", "status", "retry", "cancel", "templates"],
            "max_file_recipients": 10000, "plan_ttl_seconds": 900, "allowed_recipient_count": len(service.settings.smtp_allowed_recipients or ())}


@router.post("/admin/email-jobs/prepare", response_model=EmailJobPreview)
async def prepare(command: PrepareEmailJob, response: Response, principal: Staff, service: Service):
    private_headers(response)
    return await service.prepare(principal, command)


@router.post("/admin/email-jobs/test")
async def send_test(command: TestEmailJob, response: Response, principal: Staff, service: Service):
    private_headers(response)
    return await service.send_test(command)


@router.get("/admin/email-jobs/by-campaign/{campaign}", response_model=EmailJobStatus)
async def by_campaign(campaign: str, response: Response, principal: Staff, service: Service):
    private_headers(response)
    return await service.by_campaign(principal, campaign)


class TemplateData(BaseModel):
    model_config = ConfigDict(extra="forbid")
    data: dict = Field(default_factory=dict)


class TemplateTest(TemplateData):
    to: list[StrictStr] = Field(min_length=1, max_length=5, strict=True)

    @field_validator("to")
    @classmethod
    def addresses(cls, values):
        return TestEmailJob.addresses(values)


@router.get("/admin/email-jobs/templates")
async def templates(response: Response, principal: Staff, service: Service):
    from app.services.toldem_transport import list_toldem_templates
    private_headers(response)
    service.require_delivery()
    return {"templates": await template_operation(list_toldem_templates(base_url=service.settings.toldem_base_url, api_key=service.settings.toldem_api_key, timeout_seconds=service.settings.toldem_timeout_seconds))}


@router.post("/admin/email-jobs/templates/{template_id}/preview")
async def preview_template(template_id: str, command: TemplateData, response: Response, principal: Staff, service: Service):
    from app.services.toldem_transport import preview_toldem_template
    private_headers(response)
    service.require_delivery()
    return await template_operation(preview_toldem_template(template_id=template_id, data=command.data, base_url=service.settings.toldem_base_url, api_key=service.settings.toldem_api_key, timeout_seconds=service.settings.toldem_timeout_seconds))


@router.post("/admin/email-jobs/templates/{template_id}/test")
async def test_template(template_id: str, command: TemplateTest, response: Response, principal: Staff, service: Service):
    from app.services.toldem_transport import send_toldem_message
    preview = await preview_template(template_id, TemplateData(data=command.data), response, principal, service)
    validated = TestEmailJob(subject=preview["subject"], html_body=preview["html_body"], text_body=preview["text_body"], content_format="document", to=command.to)
    async def send(recipient):
        return await send_toldem_message(base_url=service.settings.toldem_base_url, api_key=service.settings.toldem_api_key,
            recipient=recipient, subject=validated.subject, html_body=validated.html_body,
            text_body=validated.text_body, content_format="rendered", reason_footer="This is a test email.",
            preferences_url="https://example.invalid/preferences", allowed_recipients=service.settings.smtp_allowed_recipients,
            sender=preview.get("sender", "notifications"), timeout_seconds=service.settings.toldem_timeout_seconds)
    return await service.send_tests(validated.to, send)


@router.post("/admin/email-jobs/{plan_id}/submit", response_model=EmailJobStatus, status_code=202)
async def submit(plan_id: UUID, command: SubmitEmailJob, response: Response, principal: Staff, service: Service):
    private_headers(response)
    return await service.submit(principal, plan_id, command)


@router.get("/admin/email-jobs/{job_id}", response_model=EmailJobStatus)
async def status(job_id: UUID, response: Response, principal: Staff, service: Service):
    private_headers(response)
    return await service.status(principal, job_id)


@router.post("/admin/email-jobs/{job_id}/retry", response_model=EmailJobPreview)
async def retry(job_id: UUID, command: RetryEmailJob, response: Response, principal: Staff, service: Service):
    private_headers(response)
    return await service.retry(principal, job_id, command.dry_run)


@router.post("/admin/email-jobs/{job_id}/cancel", response_model=EmailJobStatus)
async def cancel(job_id: UUID, response: Response, principal: Staff, service: Service):
    private_headers(response)
    return await service.cancel(principal, job_id)


@router.get("/public/email-jobs/unsubscribe", response_class=HTMLResponse)
async def unsubscribe_page(service: Service, token: str = Query(min_length=1, max_length=150)):
    label = await service.unsubscribe(token)
    body = f'<!doctype html><html lang="en"><meta charset="utf-8"><title>Unsubscribe</title><body><h1>Unsubscribe from {escape(label)}</h1><form method="post"><button type="submit">Unsubscribe</button></form></body></html>'
    return HTMLResponse(body, headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'none'; form-action 'self'; frame-ancestors 'none'"})


@router.post("/public/email-jobs/unsubscribe", response_class=HTMLResponse)
async def unsubscribe(service: Service, token: str = Query(min_length=1, max_length=150)):
    label = await service.unsubscribe(token, store=True)
    return HTMLResponse(f'<!doctype html><html lang="en"><meta charset="utf-8"><title>Unsubscribed</title><body><p>You are unsubscribed from {escape(label)}.</p></body></html>', headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})
