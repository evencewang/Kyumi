"""Organization invite email (#94).

Creating or re-sending an org invite mails the invitee one Kyumi email, the same for new
and existing accounts: who invited them, to which organisation, and a link to the invite
page (`<KYUMI_APP_URL>/org/invite/<token>`), valid as long as the invite itself. The
invite page signs a signed-out reader in or up through the email-link flows (#93), which
carry the invite path back. Delivery is SMTP: Mailpit locally, the Cloudflare Email
Service hosted (the provider Supabase Auth uses too). The organization service sends
after its transaction commits, so a delivery failure never loses the invite.
"""

from __future__ import annotations

import asyncio
import html
import smtplib
from datetime import UTC, datetime
from email.message import EmailMessage
from typing import Protocol
from urllib.parse import quote

from app.core.config import Settings
from app.services.mailer import SMTP_TIMEOUT_SECONDS, SmtpSettings, build_message, deliver_once


class InviteMailer(Protocol):
    async def send_invite(
        self,
        *,
        to: str,
        org_name: str,
        inviter_name: str,
        token: str,
        expires_at: datetime,
    ) -> None: ...


def invite_url(app_url: str, token: str) -> str:
    return f"{app_url}/org/invite/{quote(token, safe='')}"


def _one_line(value: str) -> str:
    # Names go into the Subject header, which may not carry line breaks.
    return " ".join(value.split())


def _expiry_date(expires_at: datetime) -> str:
    # An invite can last hours, so the time too; in UTC, since the server does
    # not know the reader's time zone.
    moment = expires_at.astimezone(UTC) if expires_at.tzinfo else expires_at.replace(tzinfo=UTC)
    return f"{moment.day} {moment:%B %Y} at {moment:%H:%M} UTC"


def build_invite_message(
    *,
    sender: str,
    to: str,
    org_name: str,
    inviter_name: str,
    url: str,
    expires_at: datetime,
) -> EmailMessage:
    org = _one_line(org_name) or "an organization"
    inviter = _one_line(inviter_name) or "Someone"
    expires = _expiry_date(expires_at)

    # Mail apps that preview from the plain text show its opening lines, so those
    # name the inviter and the organization; the bare link comes later, under a
    # label that names the organization it joins.
    return build_message(
        sender=sender,
        to=to,
        subject=f"{inviter} invited you to {org} on Kyumi",
        text_body=(
            f"{inviter} invited you to join {org} on Kyumi.\n"
            "\n"
            "Not signed in yet? You can sign in, or create an account with this email address, "
            "and you will come back to the invite.\n"
            "\n"
            f"Invite link to {org}:\n"
            f"{url}\n"
            "\n"
            f"The invite expires on {expires}. If you were not expecting it, you can ignore this email.\n"
        ),
        html_body=_INVITE_HTML.format(
            inviter=html.escape(inviter),
            org=html.escape(org),
            url=html.escape(url, quote=True),
            expires=html.escape(expires),
        ),
    )


class SmtpInviteMailer:
    def __init__(
        self,
        *,
        host: str,
        port: int,
        security: str,
        username: str,
        password: str,
        sender: str,
        app_url: str,
        timeout: float = SMTP_TIMEOUT_SECONDS,
        allowed_recipients: frozenset[str] | None = None,
        smtp_class: type[smtplib.SMTP] = smtplib.SMTP,
        smtp_ssl_class: type[smtplib.SMTP_SSL] = smtplib.SMTP_SSL,
    ) -> None:
        self._host = host
        self._port = port
        self._security = security
        self._username = username
        self._password = password
        self._sender = sender
        self._app_url = app_url
        self._timeout = timeout
        self._allowed_recipients = allowed_recipients
        self._smtp_class = smtp_class
        self._smtp_ssl_class = smtp_ssl_class

    def __repr__(self) -> str:
        return (
            f"SmtpInviteMailer(host={self._host!r}, port={self._port!r}, "
            f"security={self._security!r})"
        )

    async def send_invite(
        self,
        *,
        to: str,
        org_name: str,
        inviter_name: str,
        token: str,
        expires_at: datetime,
    ) -> None:
        message = build_invite_message(
            sender=self._sender,
            to=to,
            org_name=org_name,
            inviter_name=inviter_name,
            url=invite_url(self._app_url, token),
            expires_at=expires_at,
        )
        await asyncio.to_thread(self._deliver, message)

    def _deliver(self, message: EmailMessage) -> None:
        deliver_once(
            SmtpSettings(
                host=self._host,
                port=self._port,
                security=self._security,
                username=self._username,
                password=self._password,
                timeout=self._timeout,
                allowed_recipients=self._allowed_recipients,
            ),
            message,
            smtp_class=self._smtp_class,
            smtp_ssl_class=self._smtp_ssl_class,
        )


def build_invite_mailer(settings: Settings) -> SmtpInviteMailer | None:
    if not settings.invite_email_enabled:
        return None
    return SmtpInviteMailer(
        host=settings.smtp_host,
        port=settings.smtp_port,
        security=settings.smtp_security,
        username=settings.smtp_username,
        password=settings.smtp_password,
        sender=settings.mail_from,
        app_url=settings.app_url,
        allowed_recipients=settings.smtp_allowed_recipients,
    )


# The look of kyumi-app's Supabase auth templates (supabase/templates/*.html). The hidden
# first line is the preview a mail app shows in the inbox.
_INVITE_HTML = """\
<!doctype html>
<html lang="en">
  <body style="margin:0;padding:0;background:#f7f6f3;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#1f2328;">
    <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">{inviter} invited you to join {org} on Kyumi.</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f7f6f3;padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border:1px solid #e6e3dc;border-radius:12px;padding:32px;">
            <tr>
              <td style="font-size:20px;font-weight:700;letter-spacing:-0.02em;padding-bottom:24px;">kyumi<span style="color:#0d9488;">.</span></td>
            </tr>
            <tr>
              <td style="font-size:18px;font-weight:600;padding-bottom:8px;">Join {org} on Kyumi</td>
            </tr>
            <tr>
              <td style="font-size:14px;line-height:22px;color:#57606a;padding-bottom:24px;">
                {inviter} invited you to join <strong style="color:#1f2328;">{org}</strong>.
                Not signed in yet? You can sign in, or create an account with this email address,
                and you will come back to the invite.
              </td>
            </tr>
            <tr>
              <td style="padding-bottom:24px;">
                <a href="{url}" style="display:inline-block;background:#2563eb;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;padding:12px 20px;border-radius:8px;">Join {org}</a>
              </td>
            </tr>
            <tr>
              <td style="font-size:12px;line-height:18px;color:#8c959f;border-top:1px solid #e6e3dc;padding-top:16px;">
                The invite expires on {expires}. If you were not expecting it, you can ignore this email.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
"""
