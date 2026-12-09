"""Email subscriptions and notification preferences (OpenSpec changes email-notifications and
activity-inbox).

Person topics (product updates, service notices) have one email choice per person; organization
topics (Issue activity) have one per channel (email, in-app) per organization, with optional
per-project overrides. The person and the organization come from the authenticated principal,
never the payload.
"""

from __future__ import annotations

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictStr

# The catalog's channels (app/services/notification_topics.Channel); in-app is the Inbox.
NotificationChannelName = Literal["email", "in_app"]


class EmailSubscription(BaseModel):
    model_config = ConfigDict(extra="forbid")

    topic: str
    label: str
    description: str
    subscribed: bool
    # True for a topic that cannot be turned off (service notices).
    locked: bool


class EmailSubscriptions(BaseModel):
    model_config = ConfigDict(extra="forbid")

    subscriptions: list[EmailSubscription]


class SetEmailSubscriptionCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")

    topic: StrictStr = Field(min_length=1, max_length=64)
    subscribed: StrictBool


class NotificationChannelSetting(BaseModel):
    """One organization topic on one channel: the channel's default, the caller's
    organization-wide choice on it (null when they never made one) and what applies across the
    organization."""

    model_config = ConfigDict(extra="forbid")

    channel: NotificationChannelName
    default_subscribed: bool
    organization_subscribed: bool | None
    subscribed: bool


class NotificationTopicSetting(BaseModel):
    """One organization topic. The top-level values are the email channel's (the catalog default,
    the caller's organization-wide choice, null when they never made one, and what applies across
    the organization); `channels` has every channel the topic uses, email first."""

    model_config = ConfigDict(extra="forbid")

    topic: str
    label: str
    description: str
    default_subscribed: bool
    organization_subscribed: bool | None
    subscribed: bool
    channels: list[NotificationChannelSetting]


class ProjectNotificationOverride(BaseModel):
    model_config = ConfigDict(extra="forbid")

    project_id: UUID
    topic: str
    channel: NotificationChannelName
    subscribed: bool


class NotificationPreferences(BaseModel):
    model_config = ConfigDict(extra="forbid")

    topics: list[NotificationTopicSetting]
    project_overrides: list[ProjectNotificationOverride]


class SetNotificationPreferenceCommand(BaseModel):
    """Set the caller's choice for an organization topic on one channel (email when none is
    named), organization-wide (`project_id` null) or for one project. `subscribed: null` clears
    the choice, so the organization choice or the channel's default applies again. Other channels'
    choices are untouched."""

    model_config = ConfigDict(extra="forbid")

    topic: StrictStr = Field(min_length=1, max_length=64)
    project_id: UUID | None = None
    channel: NotificationChannelName = "email"
    subscribed: StrictBool | None
