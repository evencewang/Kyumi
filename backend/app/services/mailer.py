"""SMTP delivery shared by every Kyumi email the API sends (OpenSpec change email-notifications).

Mailpit locally, the Cloudflare Email Service hosted. `deliver_once` opens a connection for one
message (organization invites); `SmtpConnection` keeps one open across a worker's batch and
reopens it when the server drops it. Callers select recipients; an optional transport allowlist
also checks the exact SMTP envelope before connecting or sending.
"""

from __future__ import annotations

import contextlib
import email.policy
import os
import smtplib
import ssl
from dataclasses import dataclass, field
from email.message import EmailMessage
from email.parser import Parser
from email.utils import formatdate, make_msgid

from app.core.smtp_recipients import normalize_mailbox, parse_smtp_recipients

SMTP_TIMEOUT_SECONDS = 10.0
MESSAGE_ID_DOMAIN = "trykyumi.com"
# RFC 5322 allows 998-character lines. The default policy folds at 78, and a header with nowhere to
# fold (a one-click unsubscribe URL) is then written as RFC 2047 encoded words, which mail clients
# do not read as a URL.
MESSAGE_POLICY = email.policy.SMTP.clone(max_line_length=998)


@dataclass(frozen=True)
class SmtpSettings:
    host: str
    port: int
    security: str  # none, starttls or ssl (validated by app.core.config)
    username: str
    password: str = field(repr=False)
    timeout: float = SMTP_TIMEOUT_SECONDS
    allowed_recipients: frozenset[str] | None = field(default=None, repr=False)

    def __repr__(self) -> str:
        return f"SmtpSettings(host={self.host!r}, port={self.port!r}, security={self.security!r})"


def smtp_settings_from_env() -> SmtpSettings:
    host = os.environ["KYUMI_SMTP_HOST"]
    port = int(os.environ.get("KYUMI_SMTP_PORT", "587"))
    security = os.environ.get("KYUMI_SMTP_SECURITY", "starttls")
    if not host.strip() or not 1 <= port <= 65535:
        raise ValueError("SMTP requires a relay hostname and a valid port")
    if security not in {"ssl", "starttls", "none"}:
        raise RuntimeError("Invalid SMTP security setting")
    return SmtpSettings(
        host=host,
        port=port,
        security=security,
        username=os.environ.get("KYUMI_SMTP_USERNAME", ""),
        password=os.environ.get("KYUMI_SMTP_PASSWORD", ""),
        allowed_recipients=parse_smtp_recipients(os.environ.get("KYUMI_SMTP_ALLOWED_RECIPIENTS", "")),
    )


class SmtpRecipientPolicyError(smtplib.SMTPDataError):
    """Permanent local rejection; never include an address or message content."""

    def __init__(self) -> None:
        super().__init__(550, b"SMTP recipient policy rejected the message")


def restricted_envelope(settings: SmtpSettings, message: EmailMessage) -> dict[str, object]:
    """Validate the whole envelope, then pass it explicitly to smtplib.

    None keeps existing production behavior. A configured empty set denies all.
    Reject extra recipient/resent headers rather than letting smtplib infer them.
    """
    if settings.allowed_recipients is None:
        return {}
    if any(name.lower() in {"cc", "bcc", "sender"} or name.lower().startswith("resent-") for name in message.keys()):
        raise SmtpRecipientPolicyError()
    mailboxes = []
    try:
        for name in ("From", "To"):
            values = message.get_all(name, [])
            if len(values) != 1:
                raise ValueError()
            if getattr(values[0], "defects", ()):
                raise ValueError()
            raw_values = [value for key, value in message.raw_items() if key.lower() == name.lower()]
            if any(any(ord(char) < 32 or ord(char) == 127 for char in str(value)) for value in raw_values):
                raise ValueError()
            value = str(values[0])
            if any(ord(char) < 32 or ord(char) == 127 for char in value):
                raise ValueError()
            header = Parser(policy=email.policy.default).parsestr(name + ": " + value + "\n\n")[name]
            if header.defects or len(header.addresses) != 1 or any(group.display_name is not None for group in header.groups):
                raise ValueError()
            mailboxes.append(normalize_mailbox(header.addresses[0].addr_spec))
        allowed = frozenset(normalize_mailbox(value) for value in settings.allowed_recipients)
        if mailboxes[1] not in allowed:
            raise ValueError()
    except (ValueError, IndexError):
        raise SmtpRecipientPolicyError() from None
    return {"from_addr": mailboxes[0], "to_addrs": [mailboxes[1]]}


def one_line(value: str) -> str:
    # Header values may not carry line breaks.
    return " ".join(value.split())


def build_message(
    *,
    sender: str,
    to: str,
    subject: str,
    text_body: str,
    html_body: str,
    reply_to: str | None = None,
    list_unsubscribe: str | None = None,
) -> EmailMessage:
    """A plain-text message with an HTML alternative. `list_unsubscribe` is the one-click URL
    (RFC 8058); it is left out for email that cannot be unsubscribed."""

    message = EmailMessage(policy=MESSAGE_POLICY)
    message["Subject"] = one_line(subject)
    message["From"] = sender
    message["To"] = to
    if reply_to:
        message["Reply-To"] = reply_to
    message["Date"] = formatdate(usegmt=True)
    message["Message-ID"] = make_msgid(domain=MESSAGE_ID_DOMAIN)
    if list_unsubscribe:
        message["List-Unsubscribe"] = f"<{list_unsubscribe}>"
        message["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click"
    message.set_content(text_body)
    message.add_alternative(html_body, subtype="html")
    return message


def open_smtp(
    settings: SmtpSettings,
    *,
    smtp_class: type[smtplib.SMTP] = smtplib.SMTP,
    smtp_ssl_class: type[smtplib.SMTP_SSL] = smtplib.SMTP_SSL,
) -> smtplib.SMTP:
    """A connected, upgraded and signed-in client; the caller closes it."""

    if settings.security == "ssl":
        client: smtplib.SMTP = smtp_ssl_class(
            settings.host,
            settings.port,
            timeout=settings.timeout,
            context=ssl.create_default_context(),
        )
    else:
        client = smtp_class(settings.host, settings.port, timeout=settings.timeout)
    try:
        if settings.security == "starttls":
            client.starttls(context=ssl.create_default_context())
        if settings.username:
            client.login(settings.username, settings.password)
    except BaseException:
        with contextlib.suppress(Exception):
            client.close()
        raise
    return client


def deliver_once(
    settings: SmtpSettings,
    message: EmailMessage,
    *,
    smtp_class: type[smtplib.SMTP] = smtplib.SMTP,
    smtp_ssl_class: type[smtplib.SMTP_SSL] = smtplib.SMTP_SSL,
) -> None:
    envelope = restricted_envelope(settings, message)
    with open_smtp(settings, smtp_class=smtp_class, smtp_ssl_class=smtp_ssl_class) as client:
        client.send_message(message, **envelope)


def connection_lost(error: BaseException) -> bool:
    """Whether the connection, rather than this message, is what failed."""

    if isinstance(error, smtplib.SMTPServerDisconnected):
        return True
    if isinstance(error, smtplib.SMTPResponseException):
        return error.smtp_code == 421  # "closing transmission channel"
    return isinstance(error, OSError) and not isinstance(error, smtplib.SMTPException)


def refused_permanently(error: BaseException) -> bool:
    """A 5xx answer: sending the same message again will not help."""

    if isinstance(error, smtplib.SMTPRecipientsRefused):
        return all(500 <= code < 600 for code, _ in error.recipients.values())
    if isinstance(error, smtplib.SMTPResponseException):
        return 500 <= error.smtp_code < 600
    return False


def failure_code(error: BaseException) -> str:
    """A short, address-free code for a delivery failure (stored, so no message text)."""

    if isinstance(error, SmtpRecipientPolicyError):
        return "smtp_recipient_policy"
    if isinstance(error, smtplib.SMTPRecipientsRefused):
        codes = sorted({code for code, _ in error.recipients.values()})
        return f"smtp_recipient_{codes[0]}" if codes else "smtp_recipient"
    if isinstance(error, smtplib.SMTPAuthenticationError):
        return "smtp_auth"
    if isinstance(error, smtplib.SMTPResponseException):
        return f"smtp_{error.smtp_code}"
    if isinstance(error, smtplib.SMTPServerDisconnected):
        return "smtp_disconnected"
    if isinstance(error, ssl.SSLError):
        return "tls"
    if isinstance(error, TimeoutError):
        return "timeout"
    if isinstance(error, OSError):
        return "network"
    return type(error).__name__[:64]


class SmtpConnection:
    """One SMTP connection kept open across many messages and reopened when it drops."""

    def __init__(
        self,
        settings: SmtpSettings,
        *,
        smtp_class: type[smtplib.SMTP] = smtplib.SMTP,
        smtp_ssl_class: type[smtplib.SMTP_SSL] = smtplib.SMTP_SSL,
    ) -> None:
        self._settings = settings
        self._smtp_class = smtp_class
        self._smtp_ssl_class = smtp_ssl_class
        self._client: smtplib.SMTP | None = None

    def __repr__(self) -> str:
        return f"SmtpConnection({self._settings!r})"

    def send(self, message: EmailMessage) -> None:
        """Deliver one message; a dropped connection gets one more try on a new one."""

        envelope = restricted_envelope(self._settings, message)
        for attempt in (1, 2):
            try:
                if self._client is None:
                    self._client = open_smtp(
                        self._settings,
                        smtp_class=self._smtp_class,
                        smtp_ssl_class=self._smtp_ssl_class,
                    )
                self._client.send_message(message, **envelope)
                return
            except OSError as error:  # every smtplib error is an OSError
                if not connection_lost(error):
                    raise
                self._drop()
                if attempt == 2:
                    raise

    def _drop(self) -> None:
        client, self._client = self._client, None
        if client is not None:
            with contextlib.suppress(Exception):
                client.close()

    def close(self) -> None:
        client, self._client = self._client, None
        if client is None:
            return
        try:
            client.quit()
        except Exception:
            with contextlib.suppress(Exception):
                client.close()
