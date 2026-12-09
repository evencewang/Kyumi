"""Staff email jobs. Plans freeze an audience; submissions never expand it."""
from __future__ import annotations

import hashlib
import json
from collections import Counter
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal, TenantContextMode
from app.core.unit_of_work import (
    activate_app_request_executor,
    apply_transaction_principal,
    principal_transaction,
)
from app.schemas.email_jobs import (
    EmailJobPreview,
    EmailJobStatus,
    PrepareEmailJob,
    SubmitEmailJob,
)
from app.services.email_broadcasts import _manual_topic
from app.services.email_job_tokens import EmailJobTokenCodec
from app.services.email_recipients import EmailRecipientsError
from app.services.notification_preferences import person_subscribed


def fingerprint(command: PrepareEmailJob) -> bytes:
    data = command.model_dump(exclude={"dry_run", "campaign"})
    # Preserve campaign identity for jobs prepared before personalization existed.
    if not data["recipient_usernames"]:
        del data["recipient_usernames"]
    return hashlib.sha256(json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).digest()


def select_job_recipients(command, accounts, skipped, blocked, choices, suppressions, allowlist=None):
    """A file is explicit selection, but never overrides registered opt-out or suppression."""
    topic = _manual_topic(command.topic)
    by_email = {account.email.lower(): account for account in accounts}
    requested = command.recipient_emails if command.audience_source == "file" else sorted(by_email)
    excluded = Counter(skipped if command.audience_source == "subscribers" else {})
    selected = []
    for email in requested:
        account = by_email.get(email)
        reason = None
        if email in blocked:
            reason = "account_ineligible"
        elif email in suppressions:
            reason = "suppressed"
        elif allowlist is not None and email not in allowlist:
            reason = "recipient_not_allowed"
        elif account and not person_subscribed(topic, choices.get(account.id), account.marketing_email_opt_in):
            reason = "not_subscribed"
        if reason:
            excluded[reason] += 1
        else:
            selected.append({"email": email, "user_id": str(account.id) if account else None})
    return selected, dict(sorted(excluded.items()))


class EmailJobService:
    def __init__(self, database, *, settings, list_accounts, transport=None, lookup_account=None):
        self.database, self.settings, self.list_accounts = database, settings, list_accounts
        self.transport = transport
        self.lookup_account = lookup_account

    def _validate(self, content):
        from app.services.email_job_rendering import (
            validate_email_html,
            validate_email_text,
        )
        _manual_topic(content.topic)
        try:
            validate_email_html(content.html_body, content.content_format)
            validate_email_text(content.text_body)
        except ValueError as error:
            raise VersionedApiError(422, "EMAIL_HTML_INVALID", str(error)) from error

    def require_delivery(self):
        if not self.settings.email_jobs_enabled:
            raise VersionedApiError(503, "EMAIL_JOBS_NOT_CONFIGURED", "The toldem transport, public API URL and unsubscribe secret must be configured.")

    async def recipients(self, command):
        try:
            accounts, skipped, blocked = await self.list_accounts()
        except EmailRecipientsError as error:
            raise VersionedApiError(503, "EMAIL_RECIPIENTS_UNAVAILABLE", "The account list could not be read.") from error
        async with self.database.session() as session, session.begin():
            choices = {row.user_id: row.subscribed for row in (await session.execute(text(
                "select user_id,subscribed from public.email_subscriptions where topic=:topic"
            ), {"topic": command.topic})).all()}
            suppressed = {row.email for row in (await session.execute(text(
                "select email from private.email_address_suppressions where topic in (:topic,'*')"
            ), {"topic": command.topic})).all()}
        return select_job_recipients(command, accounts, skipped, blocked, choices, suppressed, self.settings.smtp_allowed_recipients)

    async def revalidate_recipient(self, command, email, user_id):
        """Recheck one frozen recipient with bounded Auth and indexed preference queries."""
        if self.lookup_account is None:
            raise EmailRecipientsError("Targeted account lookup is not configured.")
        accounts, skipped, blocked = await self.lookup_account(user_id, email)
        if user_id is not None and not any(str(account.id) == str(user_id) and account.email.lower() == email for account in accounts):
            return [], {"account_ineligible" if email in blocked else "account_changed": 1}
        identities = [str(account.id) for account in accounts]
        async with self.database.session() as session, session.begin():
            choices = {row.user_id: row.subscribed for row in (await session.execute(text(
                "select user_id,subscribed from public.email_subscriptions where topic=:topic and user_id=any(cast(:ids as uuid[]))"
            ), {"topic": command.topic, "ids": identities})).all()}
            suppressed = {row.email for row in (await session.execute(text(
                "select email from private.email_address_suppressions where email=:email and topic in (:topic,'*')"
            ), {"topic": command.topic, "email": email})).all()}
        selection = command.model_copy(update={"audience_source": "file", "recipient_emails": [email]})
        return select_job_recipients(selection, accounts, skipped, blocked, choices, suppressed, self.settings.smtp_allowed_recipients)

    async def _existing(self, session, command):
        row = (await session.execute(text("select id,content_sha256 from private.email_jobs where campaign=:campaign"), {"campaign": command.campaign})).one_or_none()
        if row is None:
            return None
        if bytes(row.content_sha256) != fingerprint(command):
            raise VersionedApiError(409, "EMAIL_CAMPAIGN_EXISTS", "That campaign already identifies different content or recipients.")
        return await self._status(session, row.id)

    async def prepare(self, principal, command):
        self._validate(command)
        async with principal_transaction(self.database, principal) as session:
            existing = await self._existing(session, command)
            if existing:
                return EmailJobPreview(topic=command.topic, campaign=command.campaign, recipients=0, excluded={}, existing_job=existing)
        recipients, excluded = await self.recipients(command)
        if command.dry_run:
            return EmailJobPreview(topic=command.topic, campaign=command.campaign, recipients=len(recipients), excluded=excluded)
        self.require_delivery()
        return await self._save_plan(principal, command, recipients, excluded)

    async def _save_plan(self, principal, command, recipients, excluded, retry_job_id=None):
        expires = datetime.now(UTC) + timedelta(minutes=15)
        async with principal_transaction(self.database, principal) as session:
            await activate_app_request_executor(session)
            plan_id = (await session.execute(text("""
                insert into private.email_job_plans(campaign,content_sha256,content,audience_source,recipients,excluded,created_by,expires_at,retry_job_id)
                values(:campaign,:digest,cast(:content as jsonb),:source,cast(:recipients as jsonb),cast(:excluded as jsonb),cast(:creator as uuid),:expires,cast(:retry as uuid)) returning id
            """), {"campaign": command.campaign, "digest": fingerprint(command), "content": command.model_dump_json(exclude={"dry_run"}, exclude_none=True),
                    "source": command.audience_source, "recipients": json.dumps(recipients), "excluded": json.dumps(excluded),
                    "creator": str(principal.user_id), "expires": expires, "retry": str(retry_job_id) if retry_job_id else None})).scalar_one()
        return EmailJobPreview(plan_id=plan_id, topic=command.topic, campaign=command.campaign, recipients=len(recipients), excluded=excluded, expires_at=expires)

    async def submit(self, principal, plan_id: UUID, command: SubmitEmailJob):
        self.require_delivery()
        async with principal_transaction(self.database, principal) as session:
            await activate_app_request_executor(session)
            plan = (await session.execute(text("select * from private.email_job_plans where id=cast(:id as uuid) for update"), {"id": str(plan_id)})).mappings().one_or_none()
            if plan is None or plan["created_by"] != principal.user_id:
                raise VersionedApiError(404, "EMAIL_PLAN_NOT_FOUND", "That email plan does not exist.")
            if command.campaign != plan["campaign"] or command.expected_recipients != len(plan["recipients"]):
                raise VersionedApiError(409, "EMAIL_CONFIRMATION_MISMATCH", "Confirm the campaign and exact prepared recipient count.")
            if plan["submitted_job_id"]:
                return await self._status(session, plan["submitted_job_id"])
            if plan["expires_at"] <= datetime.now(UTC):
                raise VersionedApiError(409, "EMAIL_PLAN_EXPIRED", "The email plan expired; prepare and confirm it again.")
            await session.execute(text("select pg_advisory_xact_lock(hashtextextended(:campaign, 0))"), {"campaign": plan["campaign"]})
            if plan["retry_job_id"]:
                job_id = plan["retry_job_id"]
                job = (await session.execute(text("select cancelled_at from private.email_jobs where id=cast(:id as uuid) for update"), {"id": str(job_id)})).one()
                if job.cancelled_at:
                    raise VersionedApiError(409, "EMAIL_JOB_CANCELLED", "A cancelled job cannot be retried.")
                ids = [item["delivery_id"] for item in plan["recipients"]]
                await session.execute(text("""update private.email_job_deliveries set status='queued',retryable=false,last_error_code=null,updated_at=now()
                    where job_id=cast(:job as uuid) and id=any(cast(:ids as uuid[])) and status='failed' and retryable"""), {"job": str(job_id), "ids": ids})
            else:
                existing = await self._existing(session, PrepareEmailJob.model_validate(plan["content"]))
                if existing:
                    job_id = existing.id
                else:
                    job_id = (await session.execute(text("""insert into private.email_jobs(campaign,content_sha256,content,audience_source,created_by)
                        values(:campaign,:digest,cast(:content as jsonb),:source,cast(:creator as uuid)) returning id"""), {
                            "campaign": plan["campaign"], "digest": plan["content_sha256"], "content": json.dumps(plan["content"]),
                            "source": plan["audience_source"], "creator": str(principal.user_id)})).scalar_one()
                    if plan["recipients"]:
                        await session.execute(text("""insert into private.email_job_deliveries(job_id,email,user_id)
                            select cast(:job as uuid),item->>'email',cast(item->>'user_id' as uuid)
                            from jsonb_array_elements(cast(:recipients as jsonb)) item"""), {"job": str(job_id), "recipients": json.dumps(plan["recipients"])})
            await session.execute(text("update private.email_job_plans set submitted_job_id=cast(:job as uuid) where id=cast(:id as uuid)"), {"job": str(job_id), "id": str(plan_id)})
            return await self._status(session, job_id)

    async def _status(self, session, job_id):
        job = (await session.execute(text("select * from private.email_jobs where id=cast(:id as uuid)"), {"id": str(job_id)})).mappings().one_or_none()
        if job is None:
            raise VersionedApiError(404, "EMAIL_JOB_NOT_FOUND", "That email job does not exist.")
        counts = {row.status: row.total for row in (await session.execute(text("select status,count(*) as total from private.email_job_deliveries where job_id=cast(:id as uuid) group by status"), {"id": str(job_id)})).all()}
        failures = {row.last_error_code: row.total for row in (await session.execute(text("select last_error_code,count(*) as total from private.email_job_deliveries where job_id=cast(:id as uuid) and last_error_code is not null group by last_error_code"), {"id": str(job_id)})).all()}
        active = counts.get("queued", 0) + counts.get("sending", 0)
        state = "running" if active else ("cancelled" if job["cancelled_at"] else "finished")
        return EmailJobStatus(id=job["id"], topic=job["content"]["topic"], campaign=job["campaign"], subject=job["content"]["subject"], created_at=job["created_at"], state=state, finished=not active, failure_codes=failures, **counts)

    async def status(self, principal, job_id):
        async with principal_transaction(self.database, principal) as session:
            return await self._status(session, job_id)

    async def by_campaign(self, principal, campaign):
        async with principal_transaction(self.database, principal) as session:
            job_id = (await session.execute(text("select id from private.email_jobs where campaign=:campaign"), {"campaign": campaign})).scalar_one_or_none()
            if job_id is None:
                raise VersionedApiError(404, "EMAIL_JOB_NOT_FOUND", "That campaign does not exist.")
            return await self._status(session, job_id)

    async def retry(self, principal, job_id, dry_run):
        async with principal_transaction(self.database, principal) as session:
            job = (await session.execute(text("select * from private.email_jobs where id=cast(:id as uuid)"), {"id": str(job_id)})).mappings().one_or_none()
            if job is None:
                raise VersionedApiError(404, "EMAIL_JOB_NOT_FOUND", "That email job does not exist.")
            if job["cancelled_at"]:
                raise VersionedApiError(409, "EMAIL_JOB_CANCELLED", "A cancelled job cannot be retried.")
            rows = (await session.execute(text("select id,email,user_id from private.email_job_deliveries where job_id=cast(:id as uuid) and status='failed' and retryable"), {"id": str(job_id)})).all()
        command = PrepareEmailJob.model_validate(job["content"])
        # Recheck only the frozen failures. Eligibility can shrink but never expand.
        recipients = []
        excluded = {}
        if rows:
            selection = command.model_copy(update={"audience_source": "file", "recipient_emails": sorted(row.email for row in rows)})
            eligible, excluded = await self.recipients(selection)
            by_email = {row.email: row for row in rows}
            recipients = [{**item, "delivery_id": str(by_email[item["email"]].id)} for item in eligible]
        if dry_run:
            return EmailJobPreview(topic=command.topic, campaign=command.campaign, recipients=len(recipients), excluded=excluded)
        return await self._save_plan(principal, command, recipients, excluded, job_id)

    async def cancel(self, principal, job_id):
        async with principal_transaction(self.database, principal) as session:
            await activate_app_request_executor(session)
            await self._status(session, job_id)
            await session.execute(text("update private.email_jobs set cancelled_at=coalesce(cancelled_at,now()) where id=cast(:id as uuid)"), {"id": str(job_id)})
            await session.execute(text("update private.email_job_deliveries set status='cancelled',updated_at=now() where job_id=cast(:id as uuid) and status='queued'"), {"id": str(job_id)})
            return await self._status(session, job_id)

    async def deliver(self, content, recipient, *, delivery_id=None, test=False):
        from app.services.toldem_transport import send_toldem_message
        self.require_delivery()
        topic = _manual_topic(content.topic)
        unsubscribe = None
        if delivery_id and topic.unsubscribable:
            token = EmailJobTokenCodec(self.settings.email_unsubscribe_secret).encode(delivery_id)
            unsubscribe = f"{self.settings.api_public_url}{self.settings.api_prefix}/public/email-jobs/unsubscribe?token={token}"
        transport = self.transport or send_toldem_message
        return await transport(base_url=self.settings.toldem_base_url, api_key=self.settings.toldem_api_key,
            recipient=recipient, subject=f"[TEST] {content.subject}" if test else content.subject,
            html_body=content.html_body, text_body=content.text_body, content_format=content.content_format,
            username=content.recipient_usernames.get(recipient),
            reason_footer="This is a test email from Kyumi." if test else f"You are receiving {topic.label.lower()} from Kyumi.",
            preferences_url=f"{self.settings.app_url}/settings?tab=notifications",
            unsubscribe_url=unsubscribe, unsubscribe_label=topic.label.lower(),
            idempotency_key=str(delivery_id) if delivery_id else None,
            allowed_recipients=self.settings.smtp_allowed_recipients, sender=topic.sender.value,
            one_click_url=unsubscribe, timeout_seconds=self.settings.toldem_timeout_seconds)

    async def send_tests(self, recipients, send):
        """Validate the complete test list before the first send, retaining partial outcomes."""
        from app.services.toldem_transport import (
            ToldemDeliveryUnknownError,
            ToldemTransportError,
        )
        allowed = self.settings.smtp_allowed_recipients
        if allowed is not None and any(email not in allowed for email in recipients):
            raise VersionedApiError(422, "EMAIL_RECIPIENT_NOT_ALLOWED", "A test recipient is outside the configured allowlist.")
        accepted = []
        for email in recipients:
            try:
                await send(email)
            except ToldemTransportError as error:
                unknown = isinstance(error, ToldemDeliveryUnknownError)
                code = "EMAIL_TEST_UNKNOWN" if unknown else "EMAIL_TEST_FAILED"
                raise VersionedApiError(503, code,
                    f"Test sending stopped ({error.code}); accepted before this failure: {len(accepted)}. "
                    + ("This delivery may have been accepted; do not repeat it without checking." if unknown else "This recipient was not accepted."),
                    {"accepted_count": len(accepted), "delivery_status": "unknown" if unknown else "not_accepted", "transport_code": error.code}) from error
            accepted.append(email)
        return {"accepted": accepted}

    async def send_test(self, command):
        self._validate(command)
        async def send(email):
            return await self.deliver(command, email, test=True)
        return await self.send_tests(command.to, send)

    async def unsubscribe(self, token, *, store=False):
        try:
            delivery_id = EmailJobTokenCodec(self.settings.email_unsubscribe_secret).decode(token)
        except ValueError as error:
            raise VersionedApiError(400, "EMAIL_UNSUBSCRIBE_INVALID", "This unsubscribe link is not valid.") from error
        async with self.database.session() as session, session.begin():
            row = (await session.execute(text("""select d.email,d.user_id,j.content->>'topic' as topic from private.email_job_deliveries d
                join private.email_jobs j on j.id=d.job_id where d.id=cast(:id as uuid)"""), {"id": str(delivery_id)})).one_or_none()
            if row is None or not _manual_topic(row.topic).unsubscribable:
                raise VersionedApiError(400, "EMAIL_UNSUBSCRIBE_INVALID", "This unsubscribe link is not valid.")
            if store:
                if row.user_id is not None:
                    await apply_transaction_principal(session, InteractiveUserPrincipal(
                        user_id=row.user_id, tenant_context_mode=TenantContextMode.BOOTSTRAP))
                await activate_app_request_executor(session)
                await session.execute(text("""insert into private.email_address_suppressions(email,topic,reason)
                    values(:email,:topic,'unsubscribe') on conflict(email,topic) do nothing"""), {"email": row.email, "topic": row.topic})
                if row.user_id is not None:
                    # Also honor the link in the existing user-based subscription
                    # path. Deleted account identities cannot be recreated here.
                    try:
                        async with session.begin_nested():
                            await session.execute(text("""insert into public.email_subscriptions(user_id,topic,subscribed,source)
                                values(cast(:user as uuid),:topic,false,'unsubscribe_link')
                                on conflict(user_id,topic) do update set subscribed=false,source='unsubscribe_link',updated_at=now()"""),
                                {"user": str(row.user_id), "topic": row.topic})
                    except IntegrityError as error:
                        if getattr(error.orig, "sqlstate", None) != "23503":
                            raise
                        # The account was deleted. Address suppression remains
                        # durable; an unsubscribe never recreates an account.
            return _manual_topic(row.topic).label
