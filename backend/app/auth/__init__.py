"""Authentication ownership boundary.

Principals contain authorization-safe identity only. Raw credentials are kept in
the separate request-scoped credential context and must never enter jobs, events,
domain DTOs, logs, or serialized responses.
"""

from __future__ import annotations

from collections import OrderedDict
from concurrent.futures import Future
from dataclasses import dataclass, field
from datetime import datetime
from enum import StrEnum
from threading import Lock
from time import monotonic
from types import MappingProxyType
from typing import Any, Callable, Literal, Mapping, TypeAlias
from uuid import UUID

from app.api.contracts import VersionedApiError
from app.auth.api_keys import is_kyumi_token
from app.auth.session_claims import session_audit_context
from app.core.constants import ErrorCode
from app.core.errors import ApiError
from app.core.identity_client import IdentityClient


class PrincipalKind(StrEnum):
    INTERACTIVE_USER = "interactive_user"
    WORKER = "worker"
    SYSTEM = "system"
    ABSENT = "absent"


class TenantContextMode(StrEnum):
    """How an authenticated request may establish database tenant context."""

    UNSPECIFIED = "unspecified"
    REQUIRED = "required"
    BOOTSTRAP = "bootstrap"


@dataclass(frozen=True, slots=True)
class ServerControlledClaims:
    """Small allowlist of provider-controlled claims usable by policy code."""

    issuer: str | None = None
    auth_role: str | None = None
    provider_session_id: UUID | None = field(default=None, repr=False)
    authentication_method: str = "unknown"
    authenticated_at: datetime | None = None


@dataclass(frozen=True, slots=True)
class ApiKeyCredential:
    """The approved API key a request came with (kyumi-app#128): the key acts
    as its issuer, read-only, within its scopes, while its session lasts."""

    key_id: UUID
    session_id: UUID
    scopes: frozenset[str]


@dataclass(frozen=True, slots=True)
class InteractiveUserPrincipal:
    user_id: UUID
    claims: ServerControlledClaims = field(default_factory=ServerControlledClaims)
    requested_org_id: UUID | None = None
    tenant_context_mode: TenantContextMode = TenantContextMode.UNSPECIFIED
    # None for a signed-in session; the API key for a key's request.
    credential: ApiKeyCredential | None = None
    kind: Literal[PrincipalKind.INTERACTIVE_USER] = field(
        default=PrincipalKind.INTERACTIVE_USER,
        init=False,
    )


_INTERNAL_PRINCIPAL_FACTORY = object()


@dataclass(frozen=True, slots=True, init=False)
class WorkerPrincipal:
    worker_id: str
    capabilities: frozenset[str]
    kind: Literal[PrincipalKind.WORKER] = field(default=PrincipalKind.WORKER, init=False)

    def __init__(
        self,
        worker_id: str,
        capabilities: frozenset[str],
        *,
        _factory: object | None = None,
    ) -> None:
        if _factory is not _INTERNAL_PRINCIPAL_FACTORY:
            raise TypeError("WorkerPrincipal is created only by make_worker_principal().")
        object.__setattr__(self, "worker_id", worker_id)
        object.__setattr__(self, "capabilities", capabilities)
        object.__setattr__(self, "kind", PrincipalKind.WORKER)


@dataclass(frozen=True, slots=True, init=False)
class SystemPrincipal:
    system_id: str
    capabilities: frozenset[str]
    kind: Literal[PrincipalKind.SYSTEM] = field(default=PrincipalKind.SYSTEM, init=False)

    def __init__(
        self,
        system_id: str,
        capabilities: frozenset[str],
        *,
        _factory: object | None = None,
    ) -> None:
        if _factory is not _INTERNAL_PRINCIPAL_FACTORY:
            raise TypeError("SystemPrincipal is created only by make_system_principal().")
        object.__setattr__(self, "system_id", system_id)
        object.__setattr__(self, "capabilities", capabilities)
        object.__setattr__(self, "kind", PrincipalKind.SYSTEM)


@dataclass(frozen=True, slots=True)
class AbsentPrincipal:
    kind: Literal[PrincipalKind.ABSENT] = field(default=PrincipalKind.ABSENT, init=False)


Principal: TypeAlias = (
    InteractiveUserPrincipal
    | WorkerPrincipal
    | SystemPrincipal
    | AbsentPrincipal
)


@dataclass(frozen=True, slots=True, repr=False)
class RequestCredentialContext:
    """Ephemeral request credential; repr/serialization deliberately reveal no token."""

    _bearer_token: str = field(repr=False)

    def bearer_token(self) -> str:
        return self._bearer_token

    def __repr__(self) -> str:
        return "RequestCredentialContext(<redacted>)"


@dataclass(frozen=True, slots=True, repr=False)
class ResolvedInteractiveAuthentication:
    principal: InteractiveUserPrincipal
    credentials: RequestCredentialContext

    def __repr__(self) -> str:
        return f"ResolvedInteractiveAuthentication(principal={self.principal!r}, credentials=<redacted>)"


@dataclass(frozen=True, slots=True)
class _CachedInteractiveAuthentication:
    value: ResolvedInteractiveAuthentication
    expires_at: float


class InteractiveAuthenticationResolver:
    """Verify one token once for a short concurrent request burst.

    Supabase verifies asymmetric JWTs locally through its cached JWKS. Local and
    legacy symmetric JWTs still require Auth's `/user` endpoint, so a bounded
    one-second cache and per-token single-flight keep a page load from repeating
    the same remote verification in every FastAPI dependency thread.
    """

    def __init__(
        self,
        *,
        cache_seconds: float = 1.0,
        max_entries: int = 1_024,
        clock: Callable[[], float] = monotonic,
    ) -> None:
        self._cache_seconds = max(0.0, cache_seconds)
        self._max_entries = max(1, max_entries)
        self._clock = clock
        self._lock = Lock()
        self._cache: OrderedDict[
            str,
            _CachedInteractiveAuthentication,
        ] = OrderedDict()
        self._in_flight: dict[str, Future[ResolvedInteractiveAuthentication]] = {}

    def resolve(
        self,
        authorization: str | None,
        *,
        identity: IdentityClient,
    ) -> ResolvedInteractiveAuthentication:
        token = _bearer_token(authorization)
        now = self._clock()

        with self._lock:
            cached = self._cache.get(token)
            if cached is not None and cached.expires_at > now:
                self._cache.move_to_end(token)
                return cached.value
            self._cache.pop(token, None)

            pending = self._in_flight.get(token)
            leader = pending is None
            if pending is None:
                pending = Future()
                self._in_flight[token] = pending

        if not leader:
            return pending.result()

        try:
            resolved = _resolve_interactive_token(token, identity=identity)
            with self._lock:
                self._cache[token] = _CachedInteractiveAuthentication(
                    value=resolved,
                    expires_at=self._clock() + self._cache_seconds,
                )
                self._cache.move_to_end(token)
                while len(self._cache) > self._max_entries:
                    self._cache.popitem(last=False)
            pending.set_result(resolved)
            return resolved
        except BaseException as error:
            pending.set_exception(error)
            raise
        finally:
            with self._lock:
                self._in_flight.pop(token, None)


def make_worker_principal(worker_id: str, capabilities: frozenset[str]) -> WorkerPrincipal:
    if not worker_id or not capabilities:
        raise ValueError("Worker identity and capabilities are required.")
    return WorkerPrincipal(worker_id, capabilities, _factory=_INTERNAL_PRINCIPAL_FACTORY)


def make_system_principal(system_id: str, capabilities: frozenset[str]) -> SystemPrincipal:
    if not system_id or not capabilities:
        raise ValueError("System identity and capabilities are required.")
    return SystemPrincipal(system_id, capabilities, _factory=_INTERNAL_PRINCIPAL_FACTORY)


def safe_principal_fields(principal: Principal) -> Mapping[str, Any]:
    """Return the explicit log/metric allowlist for a Principal."""

    if isinstance(principal, InteractiveUserPrincipal):
        fields: dict[str, Any] = {"kind": principal.kind.value, "user_id": str(principal.user_id)}
    elif isinstance(principal, WorkerPrincipal):
        fields = {"kind": principal.kind.value, "worker_id": principal.worker_id}
    elif isinstance(principal, SystemPrincipal):
        fields = {"kind": principal.kind.value, "system_id": principal.system_id}
    else:
        fields = {"kind": principal.kind.value}
    return MappingProxyType(fields)


def api_key_not_accepted() -> VersionedApiError:
    return VersionedApiError(
        401,
        "API_KEY_NOT_ACCEPTED",
        "This endpoint does not accept API keys.",
    )


def _bearer_token(authorization: str | None) -> str:
    if not authorization:
        raise ApiError(401, ErrorCode.UNAUTHENTICATED, "Missing Bearer token.")

    scheme, separator, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not separator or not token:
        raise ApiError(401, ErrorCode.UNAUTHENTICATED, "Invalid Authorization header.")
    return token


def _resolve_interactive_token(
    token: str,
    *,
    identity: IdentityClient,
) -> ResolvedInteractiveAuthentication:
    """Cryptographically verify a Supabase JWT and project its trusted claims."""

    if is_kyumi_token(token):
        # An API key or session token, on a route that takes only a signed-in
        # session; refused before Supabase sees it (kyumi-app#128).
        raise api_key_not_accepted()

    try:
        claims = identity.get_claims(token)
    except Exception as exc:
        raise ApiError(
            401,
            ErrorCode.UNAUTHENTICATED,
            "Invalid or expired session token.",
        ) from exc

    user_id = claims.get("sub") if isinstance(claims, Mapping) else None
    if not isinstance(user_id, str):
        raise ApiError(
            401,
            ErrorCode.UNAUTHENTICATED,
            "Invalid or expired session token.",
        )

    try:
        parsed_user_id = UUID(user_id)
    except ValueError as exc:
        raise ApiError(
            401,
            ErrorCode.UNAUTHENTICATED,
            "Invalid or expired session token.",
        ) from exc

    session_id, authentication_method, authenticated_at = session_audit_context(claims)
    principal = InteractiveUserPrincipal(
        user_id=parsed_user_id,
        claims=ServerControlledClaims(
            issuer=claims.get("iss") if isinstance(claims.get("iss"), str) else None,
            auth_role=claims.get("role") if isinstance(claims.get("role"), str) else None,
            provider_session_id=session_id,
            authentication_method=authentication_method,
            authenticated_at=authenticated_at,
        ),
    )
    return ResolvedInteractiveAuthentication(
        principal=principal,
        credentials=RequestCredentialContext(token),
    )


def resolve_interactive_authentication(
    authorization: str | None,
    *,
    identity: IdentityClient,
) -> ResolvedInteractiveAuthentication:
    """Verify one bearer credential without cross-request caching."""

    return _resolve_interactive_token(
        _bearer_token(authorization),
        identity=identity,
    )


__all__ = [
    "AbsentPrincipal",
    "InteractiveUserPrincipal",
    "InteractiveAuthenticationResolver",
    "Principal",
    "PrincipalKind",
    "RequestCredentialContext",
    "ResolvedInteractiveAuthentication",
    "ServerControlledClaims",
    "SystemPrincipal",
    "TenantContextMode",
    "WorkerPrincipal",
    "make_system_principal",
    "make_worker_principal",
    "resolve_interactive_authentication",
    "safe_principal_fields",
]
