"""Login-free unsubscribe (OpenSpec change email-notifications).

`resolve` describes what a link turns off without changing anything; the app's unsubscribe page
calls it, then `email-unsubscribe` when the reader presses the button. `one-click` is the RFC 8058
target of the `List-Unsubscribe` header: mail clients POST `List-Unsubscribe=One-Click` to it with
the token in the query. No GET changes anything, because mail scanners open links first.
"""

from __future__ import annotations

from functools import lru_cache

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel, ConfigDict, Field, StrictStr

from app.core.config import get_settings
from app.core.runtime_database import get_runtime_database
from app.services.email_unsubscribe import EmailUnsubscribeService, UnsubscribeTarget, unsubscribe_codec

router = APIRouter()

TOKEN_MAX_LENGTH = 512


class UnsubscribeCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    token: StrictStr = Field(min_length=1, max_length=TOKEN_MAX_LENGTH)


class UnsubscribeTargetProjection(BaseModel):
    model_config = ConfigDict(extra="forbid")

    topic: str
    label: str
    scope: str
    organization_name: str | None
    project_name: str | None


@lru_cache(maxsize=1)
def get_email_unsubscribe_service() -> EmailUnsubscribeService:
    return EmailUnsubscribeService(get_runtime_database(), unsubscribe_codec(get_settings().email_unsubscribe_secret))


def _public_headers(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"


def _projection(target: UnsubscribeTarget) -> UnsubscribeTargetProjection:
    return UnsubscribeTargetProjection(
        topic=target.topic,
        label=target.label,
        scope=target.scope,
        organization_name=target.organization_name,
        project_name=target.project_name,
    )


@router.post("/public/email-unsubscribe/resolve", response_model=UnsubscribeTargetProjection)
async def resolve_email_unsubscribe(
    command: UnsubscribeCommand,
    response: Response,
    service: EmailUnsubscribeService = Depends(get_email_unsubscribe_service),
) -> UnsubscribeTargetProjection:
    """What this link turns off; changes nothing."""
    _public_headers(response)
    return _projection(await service.resolve(command.token))


@router.post("/public/email-unsubscribe", response_model=UnsubscribeTargetProjection)
async def email_unsubscribe(
    command: UnsubscribeCommand,
    response: Response,
    service: EmailUnsubscribeService = Depends(get_email_unsubscribe_service),
) -> UnsubscribeTargetProjection:
    """Turn the link's topic off for its person and scope."""
    _public_headers(response)
    return _projection(await service.unsubscribe(command.token))


@router.post("/public/email-unsubscribe/one-click", response_model=UnsubscribeTargetProjection)
async def email_unsubscribe_one_click(
    response: Response,
    token: str = Query(min_length=1, max_length=TOKEN_MAX_LENGTH),
    service: EmailUnsubscribeService = Depends(get_email_unsubscribe_service),
) -> UnsubscribeTargetProjection:
    """RFC 8058 one-click: the token in the query; the form body says only `List-Unsubscribe=One-Click`."""
    _public_headers(response)
    return _projection(await service.unsubscribe(token))
