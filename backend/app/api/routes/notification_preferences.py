"""Email subscriptions and notification preferences (OpenSpec changes email-notifications and
activity-inbox).

`/v1/me/email-subscriptions` holds the caller's person topics (email only: product updates;
service notices are always on). `/v1/notification-preferences/current` holds their organization
topics in the active organization, per channel (email, in-app), organization-wide or per project.
The person and the organization come from the authenticated principal, never the payload.
"""

from __future__ import annotations

from functools import lru_cache

from fastapi import APIRouter, Depends, Response

from app.api.dependencies import require_bootstrap_user, require_supabase_user
from app.auth import InteractiveUserPrincipal
from app.core.config import get_settings
from app.core.runtime_database import get_runtime_database
from app.schemas.notification_preferences import (
    EmailSubscriptions,
    NotificationPreferences,
    SetEmailSubscriptionCommand,
    SetNotificationPreferenceCommand,
)
from app.services.email_recipients import sign_up_opt_in_reader
from app.services.notification_preferences import NotificationPreferencesService

router = APIRouter()


@lru_cache(maxsize=1)
def get_notification_preferences_service() -> NotificationPreferencesService:
    settings = get_settings()
    return NotificationPreferencesService(
        get_runtime_database(),
        sign_up_opt_in=sign_up_opt_in_reader(
            supabase_url=settings.supabase_url,
            service_role_key=settings.supabase_service_role_key,
        ),
    )


@router.get("/me/email-subscriptions", response_model=EmailSubscriptions)
async def get_my_email_subscriptions(
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_bootstrap_user),
    service: NotificationPreferencesService = Depends(get_notification_preferences_service),
) -> EmailSubscriptions:
    """The caller's person topics and whether each reaches them."""
    result = await service.get_email_subscriptions(principal)
    response.headers["Cache-Control"] = "private, no-store"
    return result


@router.put("/me/email-subscriptions", response_model=EmailSubscriptions)
async def set_my_email_subscription(
    command: SetEmailSubscriptionCommand,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_bootstrap_user),
    service: NotificationPreferencesService = Depends(get_notification_preferences_service),
) -> EmailSubscriptions:
    """Turn one person topic on or off; a topic that cannot be turned off answers 409."""
    result = await service.set_email_subscription(principal, command)
    response.headers["Cache-Control"] = "private, no-store"
    return result


@router.get("/notification-preferences/current", response_model=NotificationPreferences)
async def get_current_notification_preferences(
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: NotificationPreferencesService = Depends(get_notification_preferences_service),
) -> NotificationPreferences:
    """The caller's Issue notification choices in the active organization, on every channel each
    topic uses; a topic's top-level values are its email channel's."""
    result = await service.get_notification_preferences(principal)
    response.headers["Cache-Control"] = "private, no-store"
    return result


@router.put("/notification-preferences/current", response_model=NotificationPreferences)
async def set_current_notification_preference(
    command: SetNotificationPreferenceCommand,
    response: Response,
    principal: InteractiveUserPrincipal = Depends(require_supabase_user),
    service: NotificationPreferencesService = Depends(get_notification_preferences_service),
) -> NotificationPreferences:
    """Set or clear one Issue notification choice on one channel (email when none is named),
    organization-wide or for one readable project; a channel the topic does not use answers 422."""
    result = await service.set_notification_preference(principal, command)
    response.headers["Cache-Control"] = "private, no-store"
    return result
