"""One-shot authenticated toldem HTTP transport; never retries an uncertain submission.

The Idempotency-Key is a correlation identifier in toldem v1, not server-side deduplication.
Durable caller jobs must treat unknown outcomes as requiring investigation.
"""

from __future__ import annotations

import asyncio
import re
from ipaddress import ip_address
from typing import Any
from urllib.parse import urlsplit

import httpx

from app.core.smtp_recipients import normalize_mailbox
from app.services.email_job_rendering import (
    normalize_username,
    validate_email_html,
    validate_email_text,
)

_USER_AGENT = "kyumi-restapi/toldem-email-jobs"


class ToldemTransportError(Exception):
    """Errors contain only fixed operational codes, never provider data or credentials."""

    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__(code)


class ToldemRejectedError(ToldemTransportError):
    """Definite permanent failure before acceptance."""


class ToldemTemporaryError(ToldemTransportError):
    """Definite pre-submission or explicitly rejected transient failure."""


class ToldemDeliveryUnknownError(ToldemTransportError):
    """Delivery may have been accepted; it must not be automatically retried."""


def _base_url(value: str) -> str:
    try:
        if any(ord(char) <= 32 or ord(char) == 127 for char in value) or "\\" in value:
            raise ValueError()
        parsed = urlsplit(value)
        host = parsed.hostname
        loopback = host == "localhost"
        if host:
            try:
                loopback = loopback or ip_address(host).is_loopback
            except ValueError:
                pass
        valid = (
            (parsed.scheme == "https" or (parsed.scheme == "http" and loopback)) and host
            and not parsed.username and not parsed.password and not parsed.query and not parsed.fragment
            and parsed.path in {"", "/"} and parsed.port != 0
        )
        if not valid:
            raise ValueError()
    except ValueError:
        raise ToldemRejectedError("toldem_configuration") from None
    return value.rstrip("/")


def _headers(api_key: str, idempotency_key: str | None = None) -> dict[str, str]:
    if hasattr(api_key, "get_secret_value"):
        api_key = api_key.get_secret_value()
    if not api_key or any(ord(char) <= 32 or ord(char) == 127 for char in api_key):
        raise ToldemRejectedError("toldem_configuration")
    headers = {"Authorization": f"Bearer {api_key}", "User-Agent": _USER_AGENT}
    if idempotency_key:
        if not re.fullmatch(r"[A-Za-z0-9_.:-]{1,128}", str(idempotency_key)):
            raise ToldemRejectedError("invalid_delivery_id")
        headers["Idempotency-Key"] = str(idempotency_key)
    return headers


def _safe_code(value: Any, fallback: str) -> str:
    if isinstance(value, str) and (
        re.fullmatch(r"smtp_(?:recipient_)?[245][0-9]{2}", value)
        or value in {"smtp_auth", "smtp_disconnected", "smtp_recipient", "timeout", "network", "tls",
                     "unauthorized", "invalid_json", "invalid_request", "invalid_template_data", "unknown_sender",
                     "unknown_template", "suppressed"}
    ):
        return value
    return fallback


async def _request(
    method: str,
    url: str,
    *,
    headers: dict[str, str],
    payload: dict[str, Any] | None,
    timeout_seconds: float,
    delivery: bool,
) -> dict[str, Any]:
    try:
        # Do not forward a caller key through redirects or inherited proxy configuration.
        # httpx's timeout is per connect/read/write operation, not a total deadline.
        # Bound the whole request so durable worker leases cannot expire during a
        # provider that keeps trickling response bytes.
        async with asyncio.timeout(timeout_seconds):
            async with httpx.AsyncClient(timeout=timeout_seconds, follow_redirects=False, trust_env=False) as client:
                response = await client.request(method, url, headers=headers, json=payload)
    except (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout):
        raise ToldemTemporaryError("toldem_connect") from None
    except (httpx.RequestError, TimeoutError):
        error_class = ToldemDeliveryUnknownError if delivery else ToldemTemporaryError
        raise error_class("toldem_transport_unknown" if delivery else "toldem_read") from None
    try:
        body = response.json()
        if not isinstance(body, dict):
            body = {}
    except ValueError:
        body = {}
    status = response.status_code
    if status == 200:
        return body
    code = _safe_code(body.get("error_code"), f"toldem_http_{status}")
    if status in {400, 401, 403, 404, 422} or 300 <= status < 400:
        raise ToldemRejectedError(code)
    # A 503 from older toldem or a reverse proxy does not prove that SMTP rejected mail.
    if status == 429 or (status == 503 and body.get("delivery_status") == "not_accepted"):
        raise ToldemTemporaryError(code)
    if delivery:
        raise ToldemDeliveryUnknownError(code)
    raise ToldemTemporaryError(code)


async def send_toldem_message(
    *,
    base_url: str,
    api_key: str,
    recipient: str,
    subject: str,
    html_body: str,
    text_body: str,
    reason_footer: str,
    preferences_url: str,
    content_format: str = "fragment",
    username: str | None = None,
    unsubscribe_url: str | None = None,
    unsubscribe_label: str = "product updates",
    one_click_url: str | None = None,
    idempotency_key: str | None = None,
    allowed_recipients: frozenset[str] | None = None,
    sender: str = "updates",
    timeout_seconds: float = 15.0,
) -> str:
    """Forward one recipient. SMTP fallback, retries and recipient expansion are never performed."""
    try:
        normalized = normalize_mailbox(recipient)
        if allowed_recipients is not None and normalized not in {
            normalize_mailbox(address) for address in allowed_recipients
        }:
            raise ValueError()
    except ValueError:
        raise ToldemRejectedError("smtp_recipient_policy") from None
    if content_format not in {"fragment", "document", "rendered"}:
        raise ToldemRejectedError("invalid_content_format")
    try:
        validate_email_html(html_body, "document" if content_format == "rendered" else content_format)
        validate_email_text(text_body)
        username = normalize_username(username)
    except ValueError:
        raise ToldemRejectedError("invalid_template_data") from None
    payload: dict[str, Any] = {
        "template": "broadcast",
        "sender": sender,
        "to": recipient,
        "data": {
            "subject": subject,
            "html": html_body,
            "text": text_body,
            "content_format": content_format,
            "reason_footer": reason_footer,
            "preferences_url": preferences_url,
        },
    }
    if username is not None:
        payload["data"]["username"] = username
    if unsubscribe_url:
        payload["unsubscribe"] = {"url": unsubscribe_url, "label": unsubscribe_label}
        if one_click_url:
            payload["unsubscribe"]["one_click_url"] = one_click_url
    body = await _request(
        "POST", _base_url(base_url) + "/v1/messages",
        headers=_headers(api_key, idempotency_key), payload=payload,
        timeout_seconds=timeout_seconds, delivery=True,
    )
    message_id = body.get("message_id")
    if not isinstance(message_id, str) or not message_id.startswith("<") or not message_id.endswith(">"):
        raise ToldemDeliveryUnknownError("toldem_invalid_receipt")
    return message_id


async def list_toldem_templates(
    *, base_url: str, api_key: str, timeout_seconds: float = 15.0,
) -> list[dict[str, Any]]:
    body = await _request(
        "GET", _base_url(base_url) + "/v1/templates", headers=_headers(api_key),
        payload=None, timeout_seconds=timeout_seconds, delivery=False,
    )
    templates = body.get("templates")
    if not isinstance(templates, list) or not all(isinstance(item, dict) for item in templates):
        raise ToldemTemporaryError("toldem_invalid_catalog")
    return templates


async def preview_toldem_template(
    template_id: str,
    data: dict[str, Any] | None = None,
    *,
    base_url: str,
    api_key: str,
    timeout_seconds: float = 15.0,
) -> dict[str, Any]:
    if not re.fullmatch(r"[a-z][a-z0-9_]{0,63}", template_id):
        raise ToldemRejectedError("unknown_template")
    body = await _request(
        "POST", _base_url(base_url) + f"/v1/templates/{template_id}/preview",
        headers=_headers(api_key), payload={"data": data or {}}, timeout_seconds=timeout_seconds, delivery=False,
    )
    if not all(isinstance(body.get(key), str) for key in ("subject", "html_body", "text_body", "sender")):
        raise ToldemTemporaryError("toldem_invalid_preview")
    return body
