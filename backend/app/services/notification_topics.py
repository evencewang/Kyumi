"""Notification topics (OpenSpec changes email-notifications and activity-inbox).

Every email Kyumi sends about product updates or Issue activity, and every
Inbox item, belongs to one topic in this catalog. A topic's name is permanent:
it is stored in preference rows and Inbox items and signed into unsubscribe
links, so it is never renamed. A topic declares the channels it uses (email
always, listed first; in-app, the Inbox, for Issue topics) with a default for
each. Defaults, channels and whether a topic can be unsubscribed are product
policy, so they live here and not in the database, which stores only the
choices people make, one per channel.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from enum import StrEnum
from types import MappingProxyType

TOPIC_NAME = re.compile(r"^[a-z]+(\.[a-z_]+)+$")
TOPIC_NAME_MAX_LENGTH = 64  # the columns' check constraint


class Trigger(StrEnum):
    MANUAL = "manual"  # sent by staff from the CLI
    AUTOMATIC = "automatic"  # queued by an Issue change


class Scope(StrEnum):
    USER = "user"  # one choice per person (email_subscriptions)
    ORGANIZATION = "organization"  # per organization, with project overrides (notification_preferences)


class Sender(StrEnum):
    UPDATES = "updates"  # KYUMI_UPDATES_MAIL_FROM
    NO_REPLY = "no_reply"  # KYUMI_MAIL_FROM


class Channel(StrEnum):
    """Where a topic reaches a person. The values are the database's
    `notification_preferences_channel_shape` check; Slack, WeChat or Teams would
    be new members here and new check values there."""

    EMAIL = "email"
    IN_APP = "in_app"  # the Inbox


def _channels(*, email: bool, in_app: bool | None = None) -> Mapping[Channel, bool]:
    """A topic's channels and their defaults, email first; `in_app=None` means
    the topic does not use the Inbox."""
    channels = {Channel.EMAIL: email}
    if in_app is not None:
        channels[Channel.IN_APP] = in_app
    return MappingProxyType(channels)


@dataclass(frozen=True)
class Topic:
    name: str
    label: str
    description: str
    trigger: Trigger
    scope: Scope
    # Channel -> default subscription, email first. Read-only: __post_init__
    # keeps its own MappingProxyType copy. Not hashable, so not in the hash.
    channels: Mapping[Channel, bool] = field(hash=False)
    unsubscribable: bool
    sender: Sender

    def __post_init__(self) -> None:
        channels = dict(self.channels)
        for channel, default in channels.items():
            if not isinstance(channel, Channel) or not isinstance(default, bool):
                raise TypeError(f"Topic {self.name!r}: channels map a Channel to a bool default")
        if not channels or next(iter(channels)) is not Channel.EMAIL:
            raise ValueError(f"Topic {self.name!r}: email must be the first channel")
        if self.scope is Scope.USER and list(channels) != [Channel.EMAIL]:
            raise ValueError(f"Topic {self.name!r}: a person topic is email only")
        object.__setattr__(self, "channels", MappingProxyType(channels))

    @property
    def default_subscribed(self) -> bool:
        """The email default (every reader before channels existed meant email)."""
        return self.channels[Channel.EMAIL]

    def uses(self, channel: Channel) -> bool:
        return channel in self.channels

    def default_for(self, channel: Channel) -> bool:
        """The default on one channel; a channel the topic does not use is off."""
        return self.channels.get(channel, False)


PRODUCT_FEATURES = "product.features"
SERVICE_OUTAGE = "service.outage"
ISSUE_MENTIONED = "issue.mentioned"
ISSUE_TASK_ASSIGNED = "issue.task_assigned"
ISSUE_RAISED = "issue.raised"
ISSUE_ACTIVITY = "issue.activity"

TOPICS: tuple[Topic, ...] = (
    Topic(
        name=PRODUCT_FEATURES,
        label="Product updates",
        description="New features and improvements to Kyumi.",
        trigger=Trigger.MANUAL,
        scope=Scope.USER,
        channels=_channels(email=False),
        unsubscribable=True,
        sender=Sender.UPDATES,
    ),
    Topic(
        name=SERVICE_OUTAGE,
        label="Service notices",
        description="Outages and incidents that affect your work in Kyumi.",
        trigger=Trigger.MANUAL,
        scope=Scope.USER,
        channels=_channels(email=True),
        unsubscribable=False,
        sender=Sender.UPDATES,
    ),
    Topic(
        name=ISSUE_MENTIONED,
        label="Mentions",
        description="Someone mentions you on an Issue or a comment.",
        trigger=Trigger.AUTOMATIC,
        scope=Scope.ORGANIZATION,
        channels=_channels(email=True, in_app=True),
        unsubscribable=True,
        sender=Sender.NO_REPLY,
    ),
    Topic(
        name=ISSUE_TASK_ASSIGNED,
        label="Tasks assigned to you",
        description="Someone gives you a task on an Issue.",
        trigger=Trigger.AUTOMATIC,
        scope=Scope.ORGANIZATION,
        channels=_channels(email=True, in_app=True),
        unsubscribable=True,
        sender=Sender.NO_REPLY,
    ),
    Topic(
        name=ISSUE_RAISED,
        label="New Issues",
        description="Someone raises an Issue in a project.",
        trigger=Trigger.AUTOMATIC,
        scope=Scope.ORGANIZATION,
        channels=_channels(email=False, in_app=False),
        unsubscribable=True,
        sender=Sender.NO_REPLY,
    ),
    Topic(
        name=ISSUE_ACTIVITY,
        label="Activity on your Issues",
        description="An Issue you raised gets a comment, or is closed or reopened.",
        trigger=Trigger.AUTOMATIC,
        scope=Scope.ORGANIZATION,
        channels=_channels(email=True, in_app=True),
        unsubscribable=True,
        sender=Sender.NO_REPLY,
    ),
)

_BY_NAME = {topic.name: topic for topic in TOPICS}


class UnknownTopic(ValueError):
    """A name that is not in the catalog."""


def get_topic(name: str) -> Topic | None:
    return _BY_NAME.get(name)


def require_topic(name: str) -> Topic:
    topic = _BY_NAME.get(name)
    if topic is None:
        raise UnknownTopic(f"Unknown email topic: {name!r}")
    return topic


def topics_for(scope: Scope) -> tuple[Topic, ...]:
    return tuple(topic for topic in TOPICS if topic.scope is scope)
