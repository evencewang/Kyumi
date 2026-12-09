"""Backend owner of email subscriptions and notification preferences (OpenSpec changes
email-notifications and activity-inbox).

Only explicit choices are stored. A person topic (email only) resolves to the stored choice, else,
for product updates, the sign-up checkbox kept on the account (read from Supabase Auth), else the
catalog default. An organization topic is chosen per channel (email, in-app): on one channel it
resolves to the project override, else the organization-wide choice, else the topic's default for
that channel, and a choice on one channel never changes another. A channel the topic does not use
is off. A topic that cannot be unsubscribed always resolves on and refuses changes. Choices stored
before channels existed, and requests that name no channel, are email. Every read and write is the
caller's own rows: the person tables have no tenant wall, so this service filters by the
principal's user id itself.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Iterable, Mapping, Sequence
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.repositories.organization_project import OrganizationProjectRepository
from app.schemas.notification_preferences import (
    EmailSubscription,
    EmailSubscriptions,
    NotificationChannelSetting,
    NotificationPreferences,
    NotificationTopicSetting,
    ProjectNotificationOverride,
    SetEmailSubscriptionCommand,
    SetNotificationPreferenceCommand,
)
from app.services.notification_topics import (
    PRODUCT_FEATURES,
    Channel,
    Scope,
    Topic,
    get_topic,
    require_topic,
    topics_for,
)

SignUpOptIn = Callable[[UUID], Awaitable[bool | None]]  # None: unknown, so the default applies

_SELECT_SUBSCRIPTIONS = text(
    "select topic, subscribed from public.email_subscriptions where user_id = cast(:user_id as uuid)"
)
_UPSERT_SUBSCRIPTION = text(
    """
    insert into public.email_subscriptions (user_id, topic, subscribed, source)
    values (cast(:user_id as uuid), :topic, :subscribed, :source)
    on conflict (user_id, topic)
    do update set subscribed = excluded.subscribed,
                  source = excluded.source,
                  updated_at = clock_timestamp()
    """
)
_SELECT_PREFERENCES = text(
    """
    select channel, topic, project_id, subscribed
    from public.notification_preferences
    where org_id = cast(:org_id as uuid) and user_id = cast(:user_id as uuid)
    order by topic, project_id nulls first, channel
    """
)
# The conflict update never sets `channel` (part of the key; the request executor has no update
# grant on it).
_UPSERT_PREFERENCE = text(
    """
    insert into public.notification_preferences (org_id, user_id, project_id, channel, topic, subscribed, source)
    values (cast(:org_id as uuid), cast(:user_id as uuid), cast(:project_id as uuid), :channel, :topic, :subscribed, :source)
    on conflict on constraint notification_preferences_scope_key
    do update set subscribed = excluded.subscribed,
                  source = excluded.source,
                  updated_at = clock_timestamp()
    """
)
_DELETE_PREFERENCE = text(
    """
    delete from public.notification_preferences
    where org_id = cast(:org_id as uuid)
      and user_id = cast(:user_id as uuid)
      and channel = :channel
      and topic = :topic
      and project_id is not distinct from cast(:project_id as uuid)
    """
)
# Everyone's choices for one topic on one channel that apply in one project: organization-wide
# rows and that project's overrides, for the given people (or everyone with `user_ids` null).
_SELECT_MEMBER_CHOICES = text(
    """
    select user_id, channel, topic, project_id, subscribed
    from public.notification_preferences
    where org_id = cast(:org_id as uuid)
      and channel = :channel
      and topic = :topic
      and (project_id is null or project_id = cast(:project_id as uuid))
      and (cast(:user_ids as uuid[]) is null or user_id = any(cast(:user_ids as uuid[])))
    """
)


def person_subscribed(topic: Topic, stored: bool | None, sign_up_opt_in: bool | None) -> bool:
    """The person topic's effective value."""
    if not topic.unsubscribable:
        return True
    if stored is not None:
        return stored
    if topic.name == PRODUCT_FEATURES and sign_up_opt_in is not None:
        return sign_up_opt_in
    return topic.default_subscribed


def organization_subscribed(
    topic: Topic, organization: bool | None, project: bool | None, *, channel: Channel
) -> bool:
    """The organization topic's effective value on one channel in one project: project,
    organization, the channel's default. A channel the topic does not use is off."""
    if not topic.uses(channel):
        return False
    if not topic.unsubscribable:
        return True
    if project is not None:
        return project
    if organization is not None:
        return organization
    return topic.default_for(channel)


def row_channel(row: Mapping[str, object]) -> str:
    """A stored choice's channel. A row without one is an email choice: rows stored before
    channels existed, and the worker's claim, which carries email choices only."""
    return str(row.get("channel") or Channel.EMAIL)


def preference_lookup(
    rows: Iterable[Mapping[str, object]], *, channel: Channel
) -> dict[tuple[str, UUID | None], bool]:
    """The stored rows on one channel, keyed by (topic, project_id or None)."""
    return {
        (str(row["topic"]), UUID(str(row["project_id"])) if row.get("project_id") else None): bool(row["subscribed"])
        for row in rows
        if row_channel(row) == channel
    }


def preferences_view(rows: Iterable[Mapping[str, object]]) -> NotificationPreferences:
    """Every organization topic on each channel it uses (email first), and the project overrides.
    The topic's top-level values are email's, as before channels existed, so a client that reads
    only those keeps reading email. Rows on a channel or topic that is unknown, or a channel the
    topic does not use, are left out."""
    rows = list(rows)
    lookups = {channel: preference_lookup(rows, channel=channel) for channel in Channel}
    topics = []
    for topic in topics_for(Scope.ORGANIZATION):
        channels = []
        for channel in topic.channels:
            organization = lookups[channel].get((topic.name, None))
            channels.append(
                NotificationChannelSetting(
                    channel=channel.value,
                    default_subscribed=topic.default_for(channel),
                    organization_subscribed=organization,
                    subscribed=organization_subscribed(topic, organization, None, channel=channel),
                )
            )
        email = channels[0]
        topics.append(
            NotificationTopicSetting(
                topic=topic.name,
                label=topic.label,
                description=topic.description,
                default_subscribed=email.default_subscribed,
                organization_subscribed=email.organization_subscribed,
                subscribed=email.subscribed,
                channels=channels,
            )
        )
    order = list(Channel)
    overrides = sorted(
        (
            ProjectNotificationOverride(project_id=project_id, topic=name, channel=channel.value, subscribed=value)
            for channel, stored in lookups.items()
            for (name, project_id), value in stored.items()
            if project_id is not None and (known := get_topic(name)) is not None and known.uses(channel)
        ),
        key=lambda override: (override.topic, override.project_id, order.index(Channel(override.channel))),
    )
    return NotificationPreferences(topics=topics, project_overrides=overrides)


async def subscribed_members(
    session: AsyncSession,
    *,
    org_id: UUID,
    project_id: UUID,
    topic: str,
    channel: Channel,
    user_ids: Sequence[UUID] | None,
) -> list[UUID]:
    """Those of `user_ids` whose choice for `topic` on `channel` in this project is on, in the
    given order. With `user_ids=None`, everyone who explicitly turned it on: only meaningful for a
    topic that is off by default on that channel, so any other topic raises ValueError rather than
    silently missing everyone who kept the default."""
    definition = require_topic(topic)
    if user_ids is None and organization_subscribed(definition, None, None, channel=channel):
        raise ValueError(f"{topic} is on by default on {channel}: name the people to check")
    if not definition.uses(channel) or (user_ids is not None and not user_ids):
        return []
    rows = (await session.execute(_SELECT_MEMBER_CHOICES, {
        "org_id": str(org_id),
        "project_id": str(project_id),
        "channel": channel.value,
        "topic": topic,
        "user_ids": None if user_ids is None else [str(user) for user in user_ids],
    })).mappings().all()
    by_user: dict[UUID, list[Mapping[str, object]]] = {}
    for row in rows:
        by_user.setdefault(UUID(str(row["user_id"])), []).append(row)
    candidates = list(by_user) if user_ids is None else list(user_ids)
    kept = []
    for user in candidates:
        stored = preference_lookup(by_user.get(user, []), channel=channel)
        if organization_subscribed(
            definition, stored.get((topic, None)), stored.get((topic, project_id)), channel=channel
        ):
            kept.append(user)
    return kept


def _unknown(message: str = "That email topic does not exist.") -> VersionedApiError:
    return VersionedApiError(422, "EMAIL_TOPIC_UNKNOWN", message)


def _unavailable(error: Exception, action: str) -> VersionedApiError:
    return VersionedApiError(503, "NOTIFICATION_PREFERENCES_UNAVAILABLE", f"Your email settings could not be {action} right now.")


class NotificationPreferencesService:
    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        sign_up_opt_in: SignUpOptIn,
        organization_projects: OrganizationProjectRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
    ) -> None:
        self._database = database
        self._sign_up_opt_in = sign_up_opt_in
        self._organization_projects = organization_projects or OrganizationProjectRepository()
        self._authorizer = authorizer or TransactionPolicyAuthorizer()

    # -- person topics -------------------------------------------------------------------

    @staticmethod
    def _refuse_api_keys(principal: InteractiveUserPrincipal) -> None:
        if principal.credential is not None:
            raise VersionedApiError(403, "API_KEY_NOT_ALLOWED", "Email settings are not available to API keys.")

    async def _subscriptions(self, session: AsyncSession, user_id: UUID) -> EmailSubscriptions:
        stored = {
            row.topic: row.subscribed
            for row in (await session.execute(_SELECT_SUBSCRIPTIONS, {"user_id": str(user_id)})).all()
        }
        sign_up: bool | None = None
        if PRODUCT_FEATURES not in stored:
            sign_up = await self._sign_up_opt_in(user_id)
        return EmailSubscriptions(
            subscriptions=[
                EmailSubscription(
                    topic=topic.name,
                    label=topic.label,
                    description=topic.description,
                    subscribed=person_subscribed(topic, stored.get(topic.name), sign_up),
                    locked=not topic.unsubscribable,
                )
                for topic in topics_for(Scope.USER)
            ]
        )

    async def get_email_subscriptions(self, principal: InteractiveUserPrincipal) -> EmailSubscriptions:
        self._refuse_api_keys(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                return await self._subscriptions(session, principal.user_id)
        except VersionedApiError:
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise _unavailable(error, "loaded") from error

    async def set_email_subscription(
        self, principal: InteractiveUserPrincipal, command: SetEmailSubscriptionCommand
    ) -> EmailSubscriptions:
        self._refuse_api_keys(principal)
        topic = get_topic(command.topic)
        if topic is None or topic.scope is not Scope.USER:
            raise _unknown()
        if not topic.unsubscribable and not command.subscribed:
            raise VersionedApiError(409, "EMAIL_TOPIC_LOCKED", f"{topic.label} can't be turned off.")
        try:
            async with principal_transaction(self._database, principal) as session:
                await activate_app_request_executor(session)
                await set_person_subscription(
                    session, user_id=principal.user_id, topic=topic.name, subscribed=command.subscribed, source="settings"
                )
                return await self._subscriptions(session, principal.user_id)
        except VersionedApiError:
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise _unavailable(error, "saved") from error

    # -- organization topics --------------------------------------------------------------

    def _active_org(self, principal: InteractiveUserPrincipal) -> UUID:
        self._refuse_api_keys(principal)
        if principal.requested_org_id is None:
            raise VersionedApiError(400, "ORGANIZATION_CONTEXT_REQUIRED", "An active organization is required.")
        return principal.requested_org_id

    async def _authorize_org_read(self, session: AsyncSession, principal: InteractiveUserPrincipal, org_id: UUID) -> None:
        policy = await self._organization_projects.load_organization_policy(session, principal, org_id, "org.read")
        require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))

    async def _authorize_project_read(self, session: AsyncSession, principal: InteractiveUserPrincipal, project_id: UUID) -> None:
        loaded = await self._organization_projects.load_project_policy(session, principal, project_id, "project.read")
        decision = await self._authorizer.evaluate_in_transaction(session, loaded.request)
        if not decision.allowed or loaded.project is None:
            raise VersionedApiError(404, "PROJECT_NOT_FOUND", "That project is not available.")

    async def _preferences(self, session: AsyncSession, org_id: UUID, user_id: UUID) -> NotificationPreferences:
        rows = (await session.execute(_SELECT_PREFERENCES, {"org_id": str(org_id), "user_id": str(user_id)})).mappings().all()
        return preferences_view(rows)

    async def get_notification_preferences(self, principal: InteractiveUserPrincipal) -> NotificationPreferences:
        org_id = self._active_org(principal)
        try:
            async with principal_transaction(self._database, principal) as session:
                await self._authorize_org_read(session, principal, org_id)
                return await self._preferences(session, org_id, principal.user_id)
        except VersionedApiError:
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise _unavailable(error, "loaded") from error

    async def set_notification_preference(
        self, principal: InteractiveUserPrincipal, command: SetNotificationPreferenceCommand
    ) -> NotificationPreferences:
        org_id = self._active_org(principal)
        topic = get_topic(command.topic)
        if topic is None or topic.scope is not Scope.ORGANIZATION:
            raise _unknown()
        channel = Channel(command.channel)
        if not topic.uses(channel):
            raise VersionedApiError(
                422, "NOTIFICATION_CHANNEL_UNAVAILABLE", f"{topic.label} can't be chosen for that channel."
            )
        if not topic.unsubscribable and command.subscribed is False:
            raise VersionedApiError(409, "EMAIL_TOPIC_LOCKED", f"{topic.label} can't be turned off.")
        try:
            async with principal_transaction(self._database, principal) as session:
                await self._authorize_org_read(session, principal, org_id)
                if command.project_id is not None:
                    await self._authorize_project_read(session, principal, command.project_id)
                await activate_app_request_executor(session)
                await set_member_preference(
                    session,
                    org_id=org_id,
                    user_id=principal.user_id,
                    project_id=command.project_id,
                    topic=topic.name,
                    channel=channel,
                    subscribed=command.subscribed,
                    source="settings",
                )
                return await self._preferences(session, org_id, principal.user_id)
        except VersionedApiError:
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise _unavailable(error, "saved") from error


async def set_person_subscription(
    session: AsyncSession, *, user_id: UUID, topic: str, subscribed: bool, source: str
) -> None:
    """Store a person topic choice. The caller has activated the request executor."""
    await session.execute(
        _UPSERT_SUBSCRIPTION, {"user_id": str(user_id), "topic": topic, "subscribed": subscribed, "source": source}
    )


async def set_member_preference(
    session: AsyncSession,
    *,
    org_id: UUID,
    user_id: UUID,
    project_id: UUID | None,
    topic: str,
    channel: Channel,
    subscribed: bool | None,
    source: str,
) -> None:
    """Store, or with `subscribed=None` clear, an organization topic choice on one channel; the
    other channels' choices are untouched. The caller has activated the request executor inside the
    organization's tenant transaction."""
    params = {
        "org_id": str(org_id),
        "user_id": str(user_id),
        "project_id": str(project_id) if project_id else None,
        "channel": channel.value,
        "topic": topic,
    }
    if subscribed is None:
        await session.execute(_DELETE_PREFERENCE, params)
    else:
        await session.execute(_UPSERT_PREFERENCE, {**params, "subscribed": subscribed, "source": source})
