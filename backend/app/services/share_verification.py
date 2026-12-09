"""Email-only visitor proof: hashed, expiring, single-use codes; no auth account."""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import secrets
from datetime import UTC, datetime, timedelta
from uuid import uuid4

from sqlalchemy import text

from app.api.contracts import VersionedApiError
from app.core.unit_of_work import activate_app_request_executor
from app.services.mailer import SmtpSettings, build_message, deliver_once
from app.services.share_access import ShareIdentity, evaluate_share_access
from app.services.share_links import token_digest


class ShareEmailVerificationService:
    def __init__(self, shares, settings, *, sender=None):
        self._shares = shares
        self._settings = settings
        self._sender = sender or self._send

    def _digest(self, challenge_id, code):
        return hmac.new(self._settings.event_cursor_secret.encode(),
                        f"kyumi.share-email.v1:{challenge_id}:{code}".encode(), hashlib.sha256).hexdigest()

    async def request(self, command):
        challenge_id, code = uuid4(), f"{secrets.randbelow(1000000):06}"
        expires = datetime.now(UTC)+timedelta(minutes=10)
        send = False
        async with self._shares.capability_transaction(command.capability) as (session, link):
            if link.get("access_mode") == "project_guest":
                raise VersionedApiError(401, "SHARE_ACCOUNT_REQUIRED", "Sign in or create an account to accept this invitation.")
            await activate_app_request_executor(session)
            link = await self._shares.lock_link(session, link)
            await session.execute(text("select pg_advisory_xact_lock(hashtextextended(:key,0))"),
                                  {"key": f"share-email:{link['id']}"})
            params = {"org": str(link["org_id"]), "link": str(link["id"]), "email": command.email}
            counts = (await session.execute(text("""select count(*) as total,
                count(*) filter (where email=:email and created_at>clock_timestamp()-interval '15 minutes') as recipient
                from public.share_email_challenges where org_id=cast(:org as uuid)
                  and share_link_id=cast(:link as uuid) and created_at>clock_timestamp()-interval '1 hour'"""), params)).mappings().one()
            if counts["total"] >= 30 or counts["recipient"] >= 3:
                raise VersionedApiError(429, "SHARE_EMAIL_RATE_LIMITED", "Please wait before requesting another code.")
            # Same response for an uninvited address; never reveal the recipient list.
            send = link["audience"] == "anyone" or any(g["email"] == command.email for g in link["recipient_grants"])
            expires = min(expires, link["expires_at"])
            if send:
                await session.execute(text("""insert into public.share_email_challenges
                    (id,org_id,share_link_id,email,display_name,code_digest,expires_at)
                    values (cast(:id as uuid),cast(:org as uuid),cast(:link as uuid),:email,:name,:digest,:expires)"""),
                    {**params, "id": str(challenge_id), "name": command.display_name,
                     "digest": self._digest(challenge_id, code), "expires": expires})
        if send:
            try:
                await self._sender(command.email, code)
            except Exception as error:
                raise VersionedApiError(503, "SHARE_EMAIL_UNAVAILABLE", "The verification email could not be sent. Try again later.") from error
        return {"challenge_id": challenge_id, "expires_at": expires}

    async def confirm(self, command):
        error = None
        answer = None
        async with self._shares.capability_transaction(command.capability) as (session, link):
            if link.get("access_mode") == "project_guest":
                raise VersionedApiError(401, "SHARE_ACCOUNT_REQUIRED", "Sign in or create an account to accept this invitation.")
            await activate_app_request_executor(session)
            link = await self._shares.lock_link(session, link)
            params = {"org": str(link["org_id"]), "link": str(link["id"]), "id": str(command.challenge_id)}
            challenge = (await session.execute(text("""select * from public.share_email_challenges
                where org_id=cast(:org as uuid) and share_link_id=cast(:link as uuid) and id=cast(:id as uuid) for update"""), params)).mappings().one_or_none()
            valid = challenge is not None and challenge["consumed_at"] is None and challenge["expires_at"] > datetime.now(UTC) and challenge["attempts"] < 5
            if valid:
                await session.execute(text("""update public.share_email_challenges set attempts=attempts+1
                    where org_id=cast(:org as uuid) and id=cast(:id as uuid)"""), params)
                valid = hmac.compare_digest(challenge["code_digest"], self._digest(command.challenge_id, command.code))
            if not valid:
                error = VersionedApiError(400, "SHARE_EMAIL_CODE_INVALID", "This code is invalid or expired.")
            else:
                identity = ShareIdentity(email=challenge["email"], email_verified=True, display_name=challenge["display_name"])
                # Re-check current grants after the code was sent; removed grants cannot be recovered by an old code.
                evaluate_share_access(link, identity, is_member=False)
                await session.execute(text("""update public.share_email_challenges set consumed_at=clock_timestamp()
                    where org_id=cast(:org as uuid) and id=cast(:id as uuid)"""), params)
                visitor_token = secrets.token_urlsafe(48)
                expires = min(link["expires_at"], datetime.now(UTC)+timedelta(days=7))
                await session.execute(text("""insert into public.share_link_visitors
                    (org_id,share_link_id,display_name,email,email_verified_at,session_digest,session_expires_at)
                    values (cast(:org as uuid),cast(:link as uuid),:name,:email,clock_timestamp(),:digest,:expires)"""),
                    {**params, "name": identity.display_name, "email": identity.email,
                     "digest": token_digest(visitor_token), "expires": expires})
                answer = {"visitor_token": visitor_token, "expires_at": expires}
        # Raising outside the transaction commits a failed attempt; brute-force limits cannot be rolled back.
        if error:
            raise error
        return answer

    async def _send(self, email, code):
        if not self._settings.invite_email_enabled:
            raise RuntimeError("Email delivery is disabled.")
        message = build_message(sender=self._settings.mail_from, to=email,
            subject="Your Kyumi share verification code",
            text_body=f"Your code is {code}. It expires in 10 minutes. This verifies access to one shared link and does not create an account or join an organization.",
            html_body=f"<p>Your Kyumi verification code is <strong>{code}</strong>.</p><p>It expires in 10 minutes. This does not create an account or join an organization.</p>")
        settings = SmtpSettings(host=self._settings.smtp_host, port=self._settings.smtp_port,
            security=self._settings.smtp_security, username=self._settings.smtp_username, password=self._settings.smtp_password)
        await asyncio.to_thread(deliver_once, settings, message)
