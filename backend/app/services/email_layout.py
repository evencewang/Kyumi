"""The Kyumi email layout and its per-topic footer (OpenSpec change email-notifications).

The same card as kyumi-app's Supabase auth templates and the invite email. The footer says
why the reader got the email, links to their email settings, and, only for a topic that can
be unsubscribed, links to a one-click unsubscribe.
"""

from __future__ import annotations

import html

from app.services.notification_topics import Scope, Topic, Trigger

PREVIEW_LENGTH = 140


def _reason(topic: Topic) -> str:
    if not topic.unsubscribable:
        return f"You get {topic.label.lower()} because you have a Kyumi account. They can't be turned off."
    if topic.trigger is Trigger.MANUAL:
        return f"You get this email because you chose to receive {topic.label.lower()} from Kyumi."
    if topic.scope is Scope.ORGANIZATION:
        return f"You get this email because {topic.label.lower()} are on in your Kyumi notification settings."
    return "You get this email because of your Kyumi notification settings."


def footer_lines(topic: Topic, *, preferences_url: str, unsubscribe_url: str | None) -> list[str]:
    """The plain-text footer, one line each."""

    lines = [_reason(topic), f"Email settings: {preferences_url}"]
    if topic.unsubscribable and unsubscribe_url:
        lines.append(f"Unsubscribe from {topic.label.lower()}: {unsubscribe_url}")
    return lines


def _footer_html(topic: Topic, *, preferences_url: str, unsubscribe_url: str | None) -> str:
    links = [f'<a href="{html.escape(preferences_url, quote=True)}" style="color:#8c959f;">Email settings</a>']
    if topic.unsubscribable and unsubscribe_url:
        links.append(
            f'<a href="{html.escape(unsubscribe_url, quote=True)}" style="color:#8c959f;">'
            f"Unsubscribe from {html.escape(topic.label.lower())}</a>"
        )
    return f"{html.escape(_reason(topic))}<br>\n                " + " &middot; ".join(links)


def render_email(
    *,
    topic: Topic,
    subject: str,
    content_html: str,
    content_text: str,
    preferences_url: str,
    unsubscribe_url: str | None,
) -> tuple[str, str]:
    """(html, text) for one recipient. `content_html` is a trusted fragment (staff-authored or
    rendered by the API); everything else is escaped here."""

    html_body = _EMAIL_HTML.format(
        subject=html.escape(subject),
        preview=html.escape(" ".join(content_text.split())[:PREVIEW_LENGTH]),
        content=content_html,
        footer=_footer_html(topic, preferences_url=preferences_url, unsubscribe_url=unsubscribe_url),
    )
    text_body = (
        content_text.strip()
        + "\n\n---\n"
        + "\n".join(footer_lines(topic, preferences_url=preferences_url, unsubscribe_url=unsubscribe_url))
        + "\n"
    )
    return html_body, text_body


_EMAIL_HTML = """\
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>{subject}</title>
  </head>
  <body style="margin:0;padding:0;background:#f7f6f3;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#1f2328;">
    <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">{preview}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f7f6f3;padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;background:#ffffff;border:1px solid #e6e3dc;border-radius:12px;padding:32px;">
            <tr>
              <td style="font-size:20px;font-weight:700;letter-spacing:-0.02em;padding-bottom:24px;border-bottom:1px solid #f0eeea;">
                kyumi<span style="color:#0d9488;">.</span>
              </td>
            </tr>
            <tr>
              <td style="padding-top:24px;padding-bottom:24px;font-size:15px;line-height:24px;color:#24292f;">
                {content}
              </td>
            </tr>
            <tr>
              <td style="font-size:12px;line-height:18px;color:#8c959f;border-top:1px solid #f0eeea;padding-top:20px;">
                {footer}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
"""
