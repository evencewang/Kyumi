"""One recipient's notification email (OpenSpec change email-notifications): the topic's sender,
the Kyumi layout, the footer links and, for a topic that can be unsubscribed, a signed unsubscribe
link for that person and scope plus the one-click header when the API's public URL is known."""

from __future__ import annotations

from dataclasses import dataclass
from email.message import EmailMessage
from html import escape
from urllib.parse import quote
from uuid import UUID

from app.core.config import Settings
from app.services.email_layout import render_email
from app.services.email_unsubscribe_tokens import EmailUnsubscribeTokenCodec
from app.services.mailer import SmtpSettings, build_message
from app.services.notification_topics import Sender, Topic


@dataclass(frozen=True)
class NotificationEmailContext:
    app_url: str
    api_url: str  # "" when KYUMI_API_PUBLIC_URL is unset
    updates_sender: str
    no_reply_sender: str
    codec: EmailUnsubscribeTokenCodec | None

    @classmethod
    def from_settings(cls, settings: Settings) -> NotificationEmailContext:
        secret = settings.email_unsubscribe_secret
        return cls(
            app_url=settings.app_url,
            api_url=f"{settings.api_public_url}{settings.api_prefix}" if settings.api_public_url else "",
            updates_sender=settings.updates_mail_from,
            no_reply_sender=settings.mail_from,
            codec=EmailUnsubscribeTokenCodec(secret) if secret else None,
        )

    def sender(self, topic: Topic) -> str:
        return self.updates_sender if topic.sender is Sender.UPDATES else self.no_reply_sender

    def preferences_url(self) -> str:
        return f"{self.app_url}/settings?tab=notifications"

    def unsubscribe_links(
        self,
        topic: Topic,
        *,
        user_id: UUID,
        organization_id: UUID | None = None,
        project_id: UUID | None = None,
    ) -> tuple[str | None, str | None]:
        """(the app's unsubscribe page, the API's one-click URL); both None when the topic cannot
        be unsubscribed or no secret is configured."""
        if not topic.unsubscribable or self.codec is None:
            return None, None
        token = quote(
            self.codec.encode(user_id=user_id, topic=topic.name, organization_id=organization_id, project_id=project_id),
            safe="",
        )
        page = f"{self.app_url}/email/unsubscribe?token={token}"
        one_click = f"{self.api_url}/public/email-unsubscribe/one-click?token={token}" if self.api_url else None
        return page, one_click


def smtp_settings(settings: Settings) -> SmtpSettings:
    return SmtpSettings(
        host=settings.smtp_host,
        port=settings.smtp_port,
        security=settings.smtp_security,
        username=settings.smtp_username,
        password=settings.smtp_password,
        allowed_recipients=settings.smtp_allowed_recipients,
    )


_REASON_VERBS = {
    "mentioned": ("mentioned you", "mentioned you on"),
    "task_assigned": ("gave you a task", "gave you a task on"),
    "raised": ("raised this Issue", "raised"),
    "commented": ("commented", "commented on"),
    "closed": ("closed this Issue", "closed"),
    "reopened": ("reopened this Issue", "reopened"),
}


@dataclass(frozen=True)
class IssueReason:
    topic: str
    kind: str
    actor_name: str


def issue_link(app_url: str, *, project_id: UUID, thread_id: UUID, part_id: UUID | None) -> str:
    """The workspace deep link (kyumi-app src/lib/workspace-deep-link.ts): it needs the part."""
    if part_id is None:
        return f"{app_url}/project/{project_id}"
    return f"{app_url}/project/{project_id}?node={quote(str(part_id), safe='')}&window=issue:{quote(str(thread_id), safe='')}"


def issue_subject(reasons: list[IssueReason], issue_title: str) -> str:
    if len(reasons) == 1 and reasons[0].kind in _REASON_VERBS:
        return f"{reasons[0].actor_name} {_REASON_VERBS[reasons[0].kind][1]} “{issue_title}”"
    return f"New activity on “{issue_title}”"


def issue_message(
    context: NotificationEmailContext,
    *,
    topic: Topic,
    to: str,
    user_id: UUID,
    organization_id: UUID,
    project_id: UUID,
    project_name: str,
    thread_id: UUID,
    issue_title: str,
    part_id: UUID | None,
    reasons: list[IssueReason],
) -> EmailMessage:
    """One email for every reason this person has about one Issue. `topic` (the first reason's)
    sets the footer, the sender and the organization-wide unsubscribe link."""
    link = issue_link(context.app_url, project_id=project_id, thread_id=thread_id, part_id=part_id)
    lines = [f"{reason.actor_name} {_REASON_VERBS.get(reason.kind, ('updated this Issue', ''))[0]}." for reason in reasons]
    text_body = "\n".join([*lines, "", f"Issue: {issue_title}", f"Project: {project_name}", f"Open the Issue: {link}"])
    html_body = (
        "".join(f"<p style=\"margin:0 0 8px;\">{escape(line)}</p>" for line in lines)
        + f"<p style=\"margin:16px 0 4px;font-weight:600;\">{escape(issue_title)}</p>"
        + f"<p style=\"margin:0 0 20px;color:#57606a;\">{escape(project_name)}</p>"
        + f"<p style=\"margin:0;\"><a href=\"{escape(link, quote=True)}\" style=\"display:inline-block;background:#0d9488;"
        "color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:8px;font-weight:600;\">Open the Issue</a></p>"
    )
    page, one_click = context.unsubscribe_links(topic, user_id=user_id, organization_id=organization_id)
    subject = issue_subject(reasons, issue_title)
    html, text = render_email(
        topic=topic,
        subject=subject,
        content_html=html_body,
        content_text=text_body,
        preferences_url=context.preferences_url(),
        unsubscribe_url=page,
    )
    return build_message(
        sender=context.sender(topic),
        to=to,
        subject=subject,
        text_body=text,
        html_body=html,
        list_unsubscribe=one_click,
    )


def broadcast_message(
    context: NotificationEmailContext,
    *,
    topic: Topic,
    to: str,
    user_id: UUID,
    subject: str,
    html_body: str,
    text_body: str,
) -> EmailMessage:
    page, one_click = context.unsubscribe_links(topic, user_id=user_id)
    html, text = render_email(
        topic=topic,
        subject=subject,
        content_html=html_body,
        content_text=text_body,
        preferences_url=context.preferences_url(),
        unsubscribe_url=page,
    )
    return build_message(
        sender=context.sender(topic),
        to=to,
        subject=subject,
        text_body=text,
        html_body=html,
        list_unsubscribe=one_click,
    )
