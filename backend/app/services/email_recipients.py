"""Who can receive a staff broadcast (OpenSpec change email-notifications).

The API's database roles cannot read auth.users, so accounts come from the Supabase Auth admin
API with the service-role key the API already holds. Only accounts with a confirmed address that
are not deleted, banned or anonymous are kept, once per address: sign-up stores choices before
the address is verified, so an unconfirmed account may carry somebody else's address.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import httpx

USERS_PER_PAGE = 200
ADMIN_TIMEOUT_SECONDS = 20.0


class EmailRecipientsError(RuntimeError):
    """The account list could not be read."""


@dataclass(frozen=True)
class Account:
    id: UUID
    email: str
    marketing_email_opt_in: bool  # the sign-up checkbox, stored on the account's metadata


def _banned(banned_until: object, now: datetime) -> bool:
    if not banned_until:
        return False
    try:
        until = datetime.fromisoformat(str(banned_until).replace("Z", "+00:00"))
    except ValueError:
        return True  # unreadable: do not mail
    if until.tzinfo is None:
        until = until.replace(tzinfo=UTC)
    return until > now


def skip_reason(user: Mapping[str, Any], now: datetime) -> str | None:
    """Why this account gets no broadcast, or None when it can."""

    email = user.get("email")
    if not isinstance(email, str) or "@" not in email.strip():
        return "no email address"
    try:
        UUID(str(user.get("id")))
    except ValueError:
        return "no account id"
    if user.get("deleted_at"):
        return "deleted"
    if user.get("is_anonymous"):
        return "anonymous"
    if not user.get("email_confirmed_at"):
        return "email not confirmed"
    if _banned(user.get("banned_until"), now):
        return "banned"
    return None


PageFetcher = Callable[[int], Awaitable[list[dict[str, Any]]]]


async def list_accounts(fetch_page: PageFetcher, *, now: datetime | None = None) -> tuple[list[Account], Counter[str]]:
    """Every account that can receive a broadcast, once per address, and the rest counted by reason."""

    moment = now or datetime.now(UTC)
    accounts: list[Account] = []
    skipped: Counter[str] = Counter()
    seen_ids: set[object] = set()
    seen_addresses: set[str] = set()
    page = 1
    while True:
        # Until a page brings nothing new, so a capped page size or an ignored `page` still ends.
        fresh = [user for user in await fetch_page(page) if user.get("id") not in seen_ids]
        if not fresh:
            break
        for user in fresh:
            seen_ids.add(user.get("id"))
            reason = skip_reason(user, moment)
            if reason is not None:
                skipped[reason] += 1
                continue
            email = str(user["email"]).strip()
            if email.lower() in seen_addresses:
                skipped["duplicate address"] += 1
                continue
            seen_addresses.add(email.lower())
            metadata = user.get("user_metadata")
            accounts.append(
                Account(
                    id=UUID(str(user["id"])),
                    email=email,
                    marketing_email_opt_in=isinstance(metadata, Mapping) and metadata.get("marketing_email_opt_in") is True,
                )
            )
        page += 1
    return accounts, skipped


def supabase_admin_page_fetcher(
    *,
    supabase_url: str,
    service_role_key: str,
    client: httpx.AsyncClient,
) -> PageFetcher:
    """Pages of the Supabase Auth admin user list."""

    url = f"{supabase_url.rstrip('/')}/auth/v1/admin/users"
    headers = {"Authorization": f"Bearer {service_role_key}", "apikey": service_role_key}

    async def fetch(page: int) -> list[dict[str, Any]]:
        try:
            response = await client.get(
                url,
                headers=headers,
                params={"page": page, "per_page": USERS_PER_PAGE},
                timeout=ADMIN_TIMEOUT_SECONDS,
            )
        except httpx.HTTPError as error:
            raise EmailRecipientsError("Supabase Auth could not be reached.") from error
        if response.status_code != 200:
            raise EmailRecipientsError(f"Supabase Auth answered HTTP {response.status_code}.")
        try:
            payload = response.json()
        except ValueError as error:
            raise EmailRecipientsError("Supabase Auth answered with malformed JSON.") from error
        users = payload.get("users") if isinstance(payload, dict) else None
        if not isinstance(users, list):
            raise EmailRecipientsError("Supabase Auth answered in an unexpected shape.")
        return [user for user in users if isinstance(user, dict)]

    return fetch


def sign_up_opt_in_reader(
    *,
    supabase_url: str,
    service_role_key: str,
    client_factory: Callable[..., httpx.AsyncClient] = httpx.AsyncClient,
) -> Callable[[UUID], Awaitable[bool | None]]:
    """One account's sign-up checkbox for product updates, or None when it cannot be read (the
    topic's default then applies)."""

    base = f"{supabase_url.rstrip('/')}/auth/v1/admin/users"
    headers = {"Authorization": f"Bearer {service_role_key}", "apikey": service_role_key}

    async def read(user_id: UUID) -> bool | None:
        try:
            async with client_factory(timeout=ADMIN_TIMEOUT_SECONDS) as client:
                response = await client.get(f"{base}/{user_id}", headers=headers)
        except httpx.HTTPError:
            return None
        if response.status_code != 200:
            return None
        try:
            payload = response.json()
        except ValueError:
            return None
        metadata = payload.get("user_metadata") if isinstance(payload, dict) else None
        return isinstance(metadata, Mapping) and metadata.get("marketing_email_opt_in") is True

    return read
