"""Staff email broadcasts (OpenSpec change email-notifications).

Staff create one broadcast per campaign. Recipients are the accounts Supabase Auth lists as
deliverable whose effective choice for the topic is on (`service.outage` reaches everyone). The
broadcast and one delivery per recipient are stored in one transaction; the notification worker
sends them. A campaign is created once: the same content again answers the existing broadcast, and
different content or a different requested audience under the same name is refused, so nobody is
ever mailed twice for one campaign. Feature updates can be limited to selected existing users.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
from collections import Counter
from collections.abc import Awaitable, Callable
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import activate_app_request_executor, principal_transaction
from app.schemas.email_broadcasts import (
    CreateEmailBroadcastCommand,
    EmailBroadcastContent,
    EmailBroadcastPreview,
    EmailBroadcastStatus,
    EmailBroadcastTestResult,
    TestEmailBroadcastCommand,
)
from app.services.email_recipients import Account, EmailRecipientsError
from app.services.mailer import SmtpSettings, deliver_once
from app.services.notification_email import NotificationEmailContext, broadcast_message
from app.services.notification_preferences import person_subscribed
from app.services.notification_topics import PRODUCT_FEATURES, Scope, Topic, Trigger, get_topic

ListAccounts = Callable[[], Awaitable[tuple[list[Account], Counter[str]]]]

_SELECT_CHOICES = text("select user_id, subscribed from public.email_subscriptions where topic = :topic")
_SELECT_BY_CAMPAIGN = text("select id, content_sha256 from public.email_broadcasts where campaign = :campaign")
_INSERT_BROADCAST = text(
    """
    insert into public.email_broadcasts (topic, campaign, subject, html_body, text_body, content_sha256, created_by)
    values (:topic, :campaign, :subject, :html_body, :text_body, :content_sha256, cast(:created_by as uuid))
    returning id
    """
)
_INSERT_DELIVERIES = text(
    """
    insert into public.email_broadcast_deliveries (broadcast_id, user_id)
    select cast(:broadcast_id as uuid), recipient
    from unnest(cast(:user_ids as uuid[])) as recipient
    """
)
_SELECT_STATUS = text(
    """
    select broadcast.id, broadcast.topic, broadcast.campaign, broadcast.subject,
           broadcast.created_at, broadcast.created_by,
           count(*) filter (where delivery.status = 'queued') as queued,
           count(*) filter (where delivery.status = 'sent') as sent,
           count(*) filter (where delivery.status = 'dropped') as dropped,
           count(*) filter (where delivery.status = 'failed') as failed
    from public.email_broadcasts as broadcast
    left join public.email_broadcast_deliveries as delivery on delivery.broadcast_id = broadcast.id
    where broadcast.id = cast(:id as uuid)
    group by broadcast.id
    """
)
_SELECT_FAILURE_CODES = text(
    """
    select last_error_code, count(*) as total
    from public.email_broadcast_deliveries
    where broadcast_id = cast(:id as uuid) and last_error_code is not null
    group by last_error_code
    """
)


def _manual_topic(name: str) -> Topic:
    topic = get_topic(name)
    if topic is None or topic.trigger is not Trigger.MANUAL or topic.scope is not Scope.USER:
        raise VersionedApiError(422, "EMAIL_TOPIC_NOT_BROADCAST", "Broadcasts go only to a manual Kyumi topic.")
    return topic


def content_sha256(content: EmailBroadcastContent) -> bytes:
    fields: list[object] = [content.topic, content.subject, content.html_body, content.text_body]
    if isinstance(content, CreateEmailBroadcastCommand) and content.recipient_emails is not None:
        # Bind the requested list, including unavailable/unsubscribed addresses:
        # account availability may change between attempts. Omitted selectors
        # retain the exact legacy fingerprint for already-created campaigns.
        fields.append(content.recipient_emails)
    payload = json.dumps(
        fields,
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(payload.encode("utf-8")).digest()


def select_recipients(
    topic: Topic, accounts: list[Account], stored: dict[UUID, bool], skipped: Counter[str],
    recipient_emails: list[str] | None = None,
) -> tuple[list[Account], dict[str, int]]:
    """The accounts reached, with exclusions scoped to the requested audience."""
    if recipient_emails is None:
        excluded = Counter(skipped)
    else:
        requested = set(recipient_emails)
        accounts = [account for account in accounts if account.email.strip().lower() in requested]
        # Auth returns global skip counts, not addresses for ineligible accounts.
        # Do not attribute those unrelated counts to this selected audience.
        unmatched = len(requested - {account.email.strip().lower() for account in accounts})
        excluded = Counter({"not found or ineligible": unmatched}) if unmatched else Counter()
    recipients = []
    for account in accounts:
        sign_up = account.marketing_email_opt_in if topic.name == PRODUCT_FEATURES else None
        if person_subscribed(topic, stored.get(account.id), sign_up):
            recipients.append(account)
        else:
            excluded["not subscribed"] += 1
    return recipients, dict(sorted(excluded.items()))


def _unavailable(error: Exception) -> VersionedApiError:
    return VersionedApiError(503, "EMAIL_BROADCAST_UNAVAILABLE", "Broadcasts are unavailable right now.")


class EmailBroadcastService:
    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        list_accounts: ListAccounts,
        context: NotificationEmailContext,
        smtp: SmtpSettings | None,
        deliver: Callable[..., None] = deliver_once,
    ) -> None:
        self._database = database
        self._list_accounts = list_accounts
        self._context = context
        self._smtp = smtp
        self._deliver = deliver

    async def _recipients(
        self, principal: InteractiveUserPrincipal, topic: Topic, recipient_emails: list[str] | None = None,
    ) -> tuple[list[Account], dict[str, int]]:
        try:
            accounts, skipped = await self._list_accounts()
        except EmailRecipientsError as error:
            raise VersionedApiError(503, "EMAIL_RECIPIENTS_UNAVAILABLE", "The account list could not be read.") from error
        async with principal_transaction(self._database, principal) as session:
            rows = (await session.execute(_SELECT_CHOICES, {"topic": topic.name})).all()
        stored = {UUID(str(row.user_id)): bool(row.subscribed) for row in rows}
        return select_recipients(topic, accounts, stored, skipped, recipient_emails)

    async def create(
        self, principal: InteractiveUserPrincipal, command: CreateEmailBroadcastCommand
    ) -> EmailBroadcastPreview | EmailBroadcastStatus:
        topic = _manual_topic(command.topic)
        digest = content_sha256(command)
        try:
            # An accepted campaign can be replayed even when Auth is unavailable;
            # its persisted audience must not be rebuilt from today's accounts.
            if not command.dry_run:
                async with principal_transaction(self._database, principal) as session:
                    existing = (await session.execute(_SELECT_BY_CAMPAIGN, {"campaign": command.campaign})).one_or_none()
                    if existing is not None:
                        return await self._existing(session, existing, digest)
            recipients, excluded = await self._recipients(principal, topic, command.recipient_emails)
            if command.dry_run:
                return EmailBroadcastPreview(
                    topic=topic.name, campaign=command.campaign, recipients=len(recipients), excluded=excluded
                )
            async with principal_transaction(self._database, principal) as session:
                existing = (await session.execute(_SELECT_BY_CAMPAIGN, {"campaign": command.campaign})).one_or_none()
                if existing is not None:
                    return await self._existing(session, existing, digest)
                await activate_app_request_executor(session)
                broadcast_id = (await session.execute(_INSERT_BROADCAST, {
                    "topic": topic.name,
                    "campaign": command.campaign,
                    "subject": command.subject,
                    "html_body": command.html_body,
                    "text_body": command.text_body,
                    "content_sha256": digest,
                    "created_by": str(principal.user_id),
                })).scalar_one()
                if recipients:
                    await session.execute(_INSERT_DELIVERIES, {
                        "broadcast_id": str(broadcast_id),
                        "user_ids": [str(account.id) for account in recipients],
                    })
            return await self.status(principal, broadcast_id)
        except IntegrityError:
            # A concurrent create of the same campaign won; answer it.
            async with principal_transaction(self._database, principal) as session:
                existing = (await session.execute(_SELECT_BY_CAMPAIGN, {"campaign": command.campaign})).one()
                return await self._existing(session, existing, digest)
        except VersionedApiError:
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise _unavailable(error) from error

    async def _existing(self, session, existing, digest: bytes) -> EmailBroadcastStatus:
        if bytes(existing.content_sha256) != digest:
            raise VersionedApiError(
                409, "EMAIL_CAMPAIGN_EXISTS", "That campaign name was already used for different content or recipients."
            )
        return await self._status(session, existing.id)

    async def _status(self, session, broadcast_id: UUID) -> EmailBroadcastStatus:
        row = (await session.execute(_SELECT_STATUS, {"id": str(broadcast_id)})).one_or_none()
        if row is None:
            raise VersionedApiError(404, "EMAIL_BROADCAST_NOT_FOUND", "That broadcast does not exist.")
        codes = {
            str(code.last_error_code): int(code.total)
            for code in (await session.execute(_SELECT_FAILURE_CODES, {"id": str(broadcast_id)})).all()
        }
        return EmailBroadcastStatus(
            id=row.id,
            topic=row.topic,
            campaign=row.campaign,
            subject=row.subject,
            created_at=row.created_at,
            created_by=row.created_by,
            queued=int(row.queued),
            sent=int(row.sent),
            dropped=int(row.dropped),
            failed=int(row.failed),
            failure_codes=codes,
            finished=int(row.queued) == 0,
        )

    async def status(self, principal: InteractiveUserPrincipal, broadcast_id: UUID) -> EmailBroadcastStatus:
        try:
            async with principal_transaction(self._database, principal) as session:
                return await self._status(session, broadcast_id)
        except VersionedApiError:
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise _unavailable(error) from error

    async def send_test(
        self, principal: InteractiveUserPrincipal, command: TestEmailBroadcastCommand
    ) -> EmailBroadcastTestResult:
        """Send the email exactly as recipients get it, to the given addresses only; nothing is
        stored. The unsubscribe link in it is the sending staff member's own."""
        topic = _manual_topic(command.topic)
        if self._smtp is None or not self._context.app_url:
            raise VersionedApiError(503, "EMAIL_NOT_CONFIGURED", "Email sending is not configured on this API.")
        addresses = list(dict.fromkeys(address.strip() for address in command.to))
        if any("@" not in address or any(c.isspace() for c in address) for address in addresses):
            raise VersionedApiError(422, "EMAIL_ADDRESS_INVALID", "Every test address must be an email address.")
        for address in addresses:
            message = broadcast_message(
                self._context,
                topic=topic,
                to=address,
                user_id=principal.user_id,
                subject=command.subject,
                html_body=command.html_body,
                text_body=command.text_body,
            )
            try:
                await asyncio.to_thread(self._deliver, self._smtp, message)
            except OSError as error:
                raise VersionedApiError(502, "EMAIL_TEST_FAILED", f"The test email to {address} could not be sent.") from error
        return EmailBroadcastTestResult(sent=addresses)
