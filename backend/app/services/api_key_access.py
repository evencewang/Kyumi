"""The API key side of organization API keys (kyumi-app#128).

A key acts as its issuer, read-only. Verifying one opens the issuer's own
tenant transaction (the ids the key carries) and checks their current API-key
capability, so leaving or being demoted ends access. The key's hash is found under the
ordinary tenant wall with no database function. Every failure of the key itself
is one 401 `API_KEY_INVALID`, so nothing tells an unknown key from a revoked or
expired one.

Every read also needs an API session: the program starts one with its key, its
issuer approves it in the app (`ApiKeyService.decide_session`), and it then
lasts one hour. These two steps, and `last_used_at`, are the only writes a key
causes; they run here, in the verification transaction. The request itself runs
under a principal carrying the credential, whose transactions cannot enter the
request executor.
"""

from __future__ import annotations

import math
import time
from collections import deque
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import TypeVar
from uuid import UUID

from sqlalchemy import Row, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.contracts import VersionedApiError
from app.auth import ApiKeyCredential, InteractiveUserPrincipal, TenantContextMode
from app.auth.api_keys import (
    ParsedApiKey,
    api_session_hash,
    issue_api_session,
    issue_user_code,
    parse_api_key,
)
from app.authorization.transaction import TransactionPolicyAuthorizer
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import (
    TenantContextError,
    activate_app_request_executor,
    principal_transaction,
)
from app.schemas.api_keys import ApiSessionStarted, ApiSessionState
from app.repositories.organization_project import OrganizationProjectRepository


APPROVAL_WINDOW = timedelta(minutes=10)
SESSION_LIFETIME = timedelta(hours=1)
MAX_PENDING_SESSIONS = 5
POLL_INTERVAL_SECONDS = 5
LAST_USED_RESOLUTION = timedelta(minutes=5)
RATE_LIMIT = 120
RATE_WINDOW_SECONDS = 60.0

T = TypeVar("T")

_SELECT_KEY = text(
    """
    select id, scopes, expires_at, revoked_at, last_used_at
    from public.org_api_keys
    where org_id = :org_id and user_id = :user_id and token_hash = :token_hash
    """
)

_SELECT_SESSION = text(
    """
    select id, status, approve_by, expires_at
    from public.org_api_key_sessions
    where org_id = :org_id and api_key_id = :api_key_id and token_hash = :token_hash
    """
)

_TOUCH_KEY = text(
    """
    update public.org_api_keys set last_used_at = :now
    where org_id = :org_id and id = :id
    """
)

_COUNT_PENDING = text(
    """
    select count(*) from public.org_api_key_sessions
    where org_id = :org_id and api_key_id = :api_key_id
      and status = 'pending' and approve_by > :now
    """
)

_INSERT_SESSION = text(
    """
    insert into public.org_api_key_sessions
      (org_id, api_key_id, token_hash, user_code, requested_at, approve_by,
       requested_ip, requested_user_agent)
    values
      (:org_id, :api_key_id, :token_hash, :user_code, :now, :approve_by,
       :requested_ip, :requested_user_agent)
    """
)


def api_key_invalid() -> VersionedApiError:
    return VersionedApiError(401, "API_KEY_INVALID", "The API key is not valid.")


def _unavailable() -> VersionedApiError:
    return VersionedApiError(
        503,
        "API_KEYS_UNAVAILABLE",
        "API keys are temporarily unavailable.",
    )


def session_status(status: str, approve_by: datetime, expires_at: datetime | None, now: datetime) -> str:
    """A pending session past its approval window, or an approved one past its
    hour, reads as expired. FastAPI reads both from the clock; no job rewrites rows."""
    if status == "pending" and approve_by <= now:
        return "expired"
    if status == "approved" and expires_at is not None and expires_at <= now:
        return "expired"
    return status


_SESSION_REFUSALS = {
    "pending": ("API_SESSION_PENDING", "This API session is waiting for approval in Kyumi."),
    "denied": ("API_SESSION_DENIED", "This API session was denied."),
    "expired": ("API_SESSION_EXPIRED", "This API session has expired. Start a new one."),
}


class ApiKeyRateLimiter:
    """120 requests a minute per key in this API process, on the
    `CadQueryRateLimiter` sliding window. It stops a runaway script; with N
    processes the real ceiling is N times this."""

    def __init__(self, *, limit: int = RATE_LIMIT, window_seconds: float = RATE_WINDOW_SECONDS,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._limit = max(1, limit)
        self._window = max(0.001, window_seconds)
        self._clock = clock
        self._requests: dict[bytes, deque[float]] = {}
        self._last_sweep = clock()

    def check(self, key: bytes) -> None:
        now = self._clock()
        cutoff = now - self._window
        if now - self._last_sweep >= self._window:
            self._last_sweep = now
            for idle in [k for k, entries in self._requests.items() if not entries or entries[-1] <= cutoff]:
                del self._requests[idle]
        entries = self._requests.setdefault(key, deque())
        while entries and entries[0] <= cutoff:
            entries.popleft()
        if len(entries) >= self._limit:
            wait = max(1, math.ceil(entries[0] + self._window - now))
            raise VersionedApiError(
                429, "API_KEY_RATE_LIMITED", "Too many requests with this API key. Try again shortly.",
                {"retryAfterSeconds": wait}, headers={"Retry-After": str(wait)})
        entries.append(now)


@dataclass(frozen=True, slots=True)
class _VerifiedKey:
    id: UUID
    scopes: frozenset[str]


class ApiKeyAccessService:
    def __init__(
        self,
        database: RuntimeDatabase,
        *,
        app_url: str,
        rate_limiter: ApiKeyRateLimiter | None = None,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self._database = database
        self._app_url = app_url
        self._limiter = rate_limiter or ApiKeyRateLimiter()
        self._clock = clock
        self._organizations = OrganizationProjectRepository()
        self._authorizer = TransactionPolicyAuthorizer()

    async def authenticate(
        self,
        token: str,
        session_token: str | None,
        *,
        scope: str,
    ) -> InteractiveUserPrincipal:
        """The issuer's principal for a read on a route that opted in with
        `scope`: a valid key holding the scope, and an approved session of
        that key within its hour."""
        parsed = self._parse(token)
        now = self._clock()
        session_expires_at: datetime | None = None

        async def operation(session: AsyncSession, key: _VerifiedKey) -> ApiKeyCredential:
            nonlocal session_expires_at
            if scope not in key.scopes:
                raise VersionedApiError(
                    403,
                    "API_KEY_SCOPE_MISSING",
                    f"This API key does not have the {scope} permission.",
                )
            if not session_token:
                raise VersionedApiError(
                    401,
                    "API_SESSION_REQUIRED",
                    "Start an API session and approve it in Kyumi.",
                )
            row = await self._session_row(session, parsed, key, session_token)
            status = session_status(row.status, row.approve_by, row.expires_at, self._clock())
            if status != "approved":
                raise VersionedApiError(401, *_SESSION_REFUSALS[status])
            session_expires_at = row.expires_at
            return ApiKeyCredential(key_id=key.id, session_id=row.id, scopes=key.scopes)

        credential = await self._with_key(parsed, now, operation)
        # Updating last_used_at or committing can wait after the session read.
        # Authentication must not return a session whose lifetime ended there.
        if session_expires_at is None or session_expires_at <= self._clock():
            raise VersionedApiError(401, *_SESSION_REFUSALS["expired"])
        return InteractiveUserPrincipal(
            user_id=parsed.user_id,
            requested_org_id=parsed.organization_id,
            tenant_context_mode=TenantContextMode.REQUIRED,
            credential=credential,
        )

    async def start_session(
        self,
        token: str,
        *,
        requested_ip: str | None,
        requested_user_agent: str | None,
    ) -> ApiSessionStarted:
        """A pending session for the key's issuer to approve within 10 minutes."""
        if not self._app_url:
            raise VersionedApiError(
                503,
                "API_SESSIONS_UNAVAILABLE",
                "API sessions are not available on this server.",
            )
        parsed = self._parse(token)
        now = self._clock()
        issued = issue_api_session()
        approve_by = now + APPROVAL_WINDOW

        async def operation(session: AsyncSession, key: _VerifiedKey) -> str:
            pending = (
                await session.execute(
                    _COUNT_PENDING,
                    {"org_id": parsed.organization_id, "api_key_id": key.id, "now": now},
                )
            ).scalar_one()
            if pending >= MAX_PENDING_SESSIONS:
                raise VersionedApiError(
                    429,
                    "API_SESSION_TOO_MANY_PENDING",
                    "This API key already has 5 sessions waiting for approval.",
                )
            await activate_app_request_executor(session)
            for _ in range(5):
                user_code = issue_user_code()
                try:
                    async with session.begin_nested():
                        await session.execute(
                            _INSERT_SESSION,
                            {
                                "org_id": parsed.organization_id,
                                "api_key_id": key.id,
                                "token_hash": issued.token_hash,
                                "user_code": user_code,
                                "now": now,
                                "approve_by": approve_by,
                                "requested_ip": (requested_ip or None) and requested_ip[:64],
                                "requested_user_agent": (requested_user_agent or None) and requested_user_agent[:200],
                            },
                        )
                    return user_code
                except IntegrityError:
                    # Another pending session in the organization holds this code.
                    continue
            raise _unavailable()

        user_code = await self._with_key(parsed, now, operation)
        return ApiSessionStarted(
            session_token=issued.value,
            user_code=user_code,
            approval_url=(
                f"{self._app_url}/api-sessions/approve"
                f"?org={parsed.organization_id}&code={user_code}"
            ),
            approve_by=approve_by,
            poll_interval_seconds=POLL_INTERVAL_SECONDS,
        )

    async def session_state(self, token: str, session_token: str | None) -> ApiSessionState:
        """Where the program's session stands, for it to poll while it waits."""
        parsed = self._parse(token)
        now = self._clock()

        async def operation(session: AsyncSession, key: _VerifiedKey) -> ApiSessionState:
            row = await self._session_row(session, parsed, key, session_token)
            return ApiSessionState(
                status=session_status(row.status, row.approve_by, row.expires_at, self._clock()),
                approve_by=row.approve_by,
                expires_at=row.expires_at,
            )

        return await self._with_key(parsed, now, operation)

    @staticmethod
    async def _session_row(
        session: AsyncSession,
        parsed: ParsedApiKey,
        key: _VerifiedKey,
        session_token: str | None,
    ) -> Row:
        session_hash = api_session_hash(session_token) if session_token else None
        row = None
        if session_hash is not None:
            row = (
                await session.execute(
                    _SELECT_SESSION,
                    {"org_id": parsed.organization_id, "api_key_id": key.id, "token_hash": session_hash},
                )
            ).one_or_none()
        if row is None:
            raise VersionedApiError(401, "API_SESSION_INVALID", "The API session is not valid.")
        return row

    def _parse(self, token: str) -> ParsedApiKey:
        parsed = parse_api_key(token)
        if parsed is None:
            raise api_key_invalid()
        self._limiter.check(parsed.token_hash)
        return parsed

    async def _with_key(
        self,
        parsed: ParsedApiKey,
        now: datetime,
        operation: Callable[[AsyncSession, _VerifiedKey], Awaitable[T]],
    ) -> T:
        """Run `operation` in the issuer's own tenant transaction once the key
        is found, unrevoked and unexpired and current policy still permits
        API credentials; touch `last_used_at` at most every five minutes."""
        principal = InteractiveUserPrincipal(
            user_id=parsed.user_id,
            requested_org_id=parsed.organization_id,
            tenant_context_mode=TenantContextMode.REQUIRED,
        )
        try:
            async with principal_transaction(self._database, principal) as session:
                row = (
                    await session.execute(
                        _SELECT_KEY,
                        {
                            "org_id": parsed.organization_id,
                            "user_id": parsed.user_id,
                            "token_hash": parsed.token_hash,
                        },
                    )
                ).one_or_none()
                if (
                    row is None
                    or row.revoked_at is not None
                    or (row.expires_at is not None and row.expires_at <= self._clock())
                ):
                    raise api_key_invalid()
                # A stored credential cannot preserve API access after the
                # issuer loses that capability through a role change.
                policy = await self._organizations.load_organization_policy(
                    session, principal, parsed.organization_id, "org.api_keys.create"
                )
                if not (await self._authorizer.evaluate_in_transaction(session, policy.request)).allowed:
                    raise api_key_invalid()
                if row.expires_at is not None and row.expires_at <= self._clock():
                    raise api_key_invalid()
                result = await operation(session, _VerifiedKey(row.id, frozenset(row.scopes)))
                now = self._clock()
                if row.last_used_at is None or row.last_used_at <= now - LAST_USED_RESOLUTION:
                    await activate_app_request_executor(session)
                    await session.execute(
                        _TOUCH_KEY,
                        {"org_id": parsed.organization_id, "id": row.id, "now": now},
                    )
            # The last-used update and transaction commit may block. Do not
            # authenticate a key from a timestamp captured before those waits.
            if row.expires_at is not None and row.expires_at <= self._clock():
                raise api_key_invalid()
            return result
        except TenantContextError as error:
            # The issuer is not (or no longer) a member of the key's organization.
            raise api_key_invalid() from error
        except VersionedApiError:
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise _unavailable() from error
