"""Login-free unsubscribe from email links (OpenSpec change email-notifications).

The signed token names the person, the topic and its scope. `resolve` says what a link would
turn off and changes nothing (mail scanners open links before people do); `unsubscribe` stores
the email choice as off and leaves the in-app one (the Inbox) alone. Both act as the token's
person: a person topic in a bootstrap transaction, an organization topic in that organization's
own tenant transaction. Someone who has since left the organization gets no more of its email
anyway, so their link answers success and stores nothing. Every bad token reads the same 404.
"""

from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal, TenantContextMode
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import TenantContextError, activate_app_request_executor, principal_transaction
from app.services.email_unsubscribe_tokens import (
    EmailUnsubscribeToken,
    EmailUnsubscribeTokenCodec,
    EmailUnsubscribeTokenError,
)
from app.services.notification_preferences import set_member_preference, set_person_subscription
from app.services.notification_topics import Channel, Scope, Topic, get_topic

_SELECT_SCOPE_NAMES = text(
    """
    select organization.name as organization_name,
           (select project.name from public.projects as project
            where project.org_id = organization.id and project.id = cast(:project_id as uuid)) as project_name
    from public.organizations as organization
    where organization.id = cast(:org_id as uuid)
    """
)


@dataclass(frozen=True)
class UnsubscribeTarget:
    topic: str
    label: str
    scope: str  # person, organization or project
    organization_name: str | None
    project_name: str | None


def _not_found() -> VersionedApiError:
    return VersionedApiError(404, "UNSUBSCRIBE_LINK_INVALID", "This unsubscribe link is not valid.")


class EmailUnsubscribeService:
    def __init__(self, database: RuntimeDatabase, codec: EmailUnsubscribeTokenCodec | None) -> None:
        self._database = database
        self._codec = codec

    def _decode(self, token: str) -> tuple[EmailUnsubscribeToken, Topic]:
        if self._codec is None:
            raise _not_found()
        try:
            decoded = self._codec.decode(token)
        except EmailUnsubscribeTokenError:
            raise _not_found() from None
        topic = get_topic(decoded.topic)
        if topic is None or not topic.unsubscribable:
            raise _not_found()
        organization_scoped = decoded.organization_id is not None
        if organization_scoped != (topic.scope is Scope.ORGANIZATION):
            raise _not_found()
        return decoded, topic

    @staticmethod
    def _principal(token: EmailUnsubscribeToken) -> InteractiveUserPrincipal:
        if token.organization_id is None:
            return InteractiveUserPrincipal(user_id=token.user_id, tenant_context_mode=TenantContextMode.BOOTSTRAP)
        return InteractiveUserPrincipal(
            user_id=token.user_id,
            requested_org_id=token.organization_id,
            tenant_context_mode=TenantContextMode.REQUIRED,
        )

    async def _run(self, token: str, *, store: bool) -> UnsubscribeTarget:
        decoded, topic = self._decode(token)
        scope = "person" if decoded.organization_id is None else ("project" if decoded.project_id else "organization")
        target = UnsubscribeTarget(topic.name, topic.label, scope, None, None)
        try:
            async with principal_transaction(self._database, self._principal(decoded)) as session:
                if decoded.organization_id is None:
                    if store:
                        await activate_app_request_executor(session)
                        await set_person_subscription(
                            session, user_id=decoded.user_id, topic=topic.name, subscribed=False, source="unsubscribe_link"
                        )
                    return target
                names = (await session.execute(
                    _SELECT_SCOPE_NAMES,
                    {"org_id": str(decoded.organization_id), "project_id": str(decoded.project_id) if decoded.project_id else None},
                )).one_or_none()
                if names is None or (decoded.project_id is not None and names.project_name is None):
                    return target  # the organization or project is gone: nothing left to send
                target = UnsubscribeTarget(topic.name, topic.label, scope, names.organization_name, names.project_name)
                if store:
                    await activate_app_request_executor(session)
                    await set_member_preference(
                        session,
                        org_id=decoded.organization_id,
                        user_id=decoded.user_id,
                        project_id=decoded.project_id,
                        topic=topic.name,
                        channel=Channel.EMAIL,
                        subscribed=False,
                        source="unsubscribe_link",
                    )
                return target
        except TenantContextError:
            return target  # no longer a member: no more of this organization's email
        except VersionedApiError:
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise VersionedApiError(
                503, "UNSUBSCRIBE_UNAVAILABLE", "We could not update your email settings right now. Please try again."
            ) from error

    async def resolve(self, token: str) -> UnsubscribeTarget:
        return await self._run(token, store=False)

    async def unsubscribe(self, token: str) -> UnsubscribeTarget:
        return await self._run(token, store=True)


def unsubscribe_codec(secret: str) -> EmailUnsubscribeTokenCodec | None:
    """The codec, or None while EMAIL_UNSUBSCRIBE_SECRET is unset (every link then reads invalid)."""
    return EmailUnsubscribeTokenCodec(secret) if secret else None
