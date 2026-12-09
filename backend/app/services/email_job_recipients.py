"""Keep blocked account addresses distinct from genuinely external recipients."""
import logging
from collections import Counter
from collections.abc import Callable
from datetime import UTC, datetime
from uuid import UUID

import httpx

from app.services.email_recipients import (
    ADMIN_TIMEOUT_SECONDS,
    Account,
    EmailRecipientsError,
    PageFetcher,
    skip_reason,
)

FILTER_LIMIT = 100


class _PrivateAuthLookupLog(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        # httpx INFO records otherwise include the complete filtered email in the URL.
        message = record.getMessage()
        return not ("/auth/v1/admin/users?" in message and "filter=" in message)


_PRIVATE_LOOKUP_LOG = _PrivateAuthLookupLog()


def _account_result(users):
    accounts, skipped, blocked = [], Counter(), set()
    for user in users:
        email = str(user.get("email") or "").strip().lower()
        reason = skip_reason(user, datetime.now(UTC))
        if reason:
            skipped[reason] += 1
            if email:
                blocked.add(email)
        else:
            metadata = user.get("user_metadata") or {}
            accounts.append(Account(UUID(user["id"]), email, isinstance(metadata, dict) and metadata.get("marketing_email_opt_in") is True))
    return accounts, skipped, blocked


def job_account_lookup(
    *, supabase_url: str, service_role_key: str,
    client_factory: Callable[..., httpx.AsyncClient] = httpx.AsyncClient,
):
    """One bounded Auth request per delivery, never a full directory walk.

    A frozen registered identity is fetched by UUID. Previously external addresses use
    GoTrue's admin filter, which matches substrings in email/name: compare exact addresses
    locally and fail closed if the page is truncated rather than infer 'unregistered'.
    """
    base = f"{supabase_url.rstrip('/')}/auth/v1/admin/users"
    headers = {"Authorization": f"Bearer {service_role_key}", "apikey": service_role_key}
    logging.getLogger("httpx").addFilter(_PRIVATE_LOOKUP_LOG)

    async def lookup(user_id: UUID | None, email: str):
        try:
            async with client_factory(timeout=ADMIN_TIMEOUT_SECONDS, follow_redirects=False, trust_env=False) as client:
                if user_id is not None:
                    response = await client.get(f"{base}/{user_id}", headers=headers)
                else:
                    # Escape PostgreSQL LIKE wildcard characters used by GoTrue's filter.
                    query = email.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
                    response = await client.get(base, headers=headers, params={"filter": query, "page": 1, "per_page": FILTER_LIMIT})
        except httpx.HTTPError:
            raise EmailRecipientsError("Supabase Auth lookup could not be reached.") from None
        if response.status_code == 404 and user_id is not None:
            return [], Counter(), set()
        if response.status_code != 200:
            raise EmailRecipientsError("Supabase Auth lookup failed.")
        try:
            payload = response.json()
        except ValueError:
            raise EmailRecipientsError("Supabase Auth lookup returned malformed JSON.") from None
        if user_id is not None:
            if not isinstance(payload, dict) or payload.get("id") != str(user_id):
                raise EmailRecipientsError("Supabase Auth lookup returned an unexpected account.")
            return _account_result([payload])
        users = payload.get("users") if isinstance(payload, dict) else None
        if not isinstance(users, list) or any(not isinstance(user, dict) for user in users):
            raise EmailRecipientsError("Supabase Auth lookup returned an unexpected shape.")
        link = response.headers.get("link", "")
        if len(users) >= FILTER_LIMIT or 'rel="next"' in link or "rel=next" in link:
            raise EmailRecipientsError("Supabase Auth lookup was incomplete.")
        matches = [user for user in users if str(user.get("email") or "").strip().lower() == email.lower()]
        if len(matches) > 1:
            # SSO identities can share an address; do not arbitrarily pick one
            # account's preferences for a recipient that was previously external.
            return [], Counter({"ambiguous account": 1}), {email.lower()}
        return _account_result(matches)

    return lookup


async def list_job_accounts(fetch_page: PageFetcher):
    accounts, blocked, skipped, seen = [], set(), Counter(), set()
    page = 1
    while True:
        fresh = [user for user in await fetch_page(page) if user.get("id") not in seen]
        if not fresh:
            break
        for user in fresh:
            seen.add(user.get("id"))
            email = str(user.get("email") or "").strip().lower()
            reason = skip_reason(user, datetime.now(UTC))
            if reason:
                skipped[reason] += 1
                if email:
                    blocked.add(email)
            else:
                metadata = user.get("user_metadata") or {}
                accounts.append(Account(UUID(user["id"]), email, isinstance(metadata, dict) and metadata.get("marketing_email_opt_in") is True))
        page += 1
    return accounts, skipped, blocked
