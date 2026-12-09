"""Live presence room tickets (add-live-presence D3, D4).

FastAPI is the only authority on who may join a project's presence room. A signed-in member who passes
the ordinary `project.read` check gets a short-lived ticket: a compact JWS signed ES256 with the
environment's key, which the realtime relay verifies against pinned public keys and never mints itself
(a compromised relay can verify tickets but cannot forge them). Access is a renewable lease: the client
fetches a new ticket every `renewIn` seconds, so a member who loses access drops out of the room no later
than the lease after their last ticket.

The ticket carries ids only (D15): the user, the project's organization read from the database, the
room, the tab session id and the timing claims. It never carries a name, an email or other personal
text, and neither the key nor a ticket is ever logged. The claim and header contract is pinned by
tests/fixtures/presence/ticket-contract.json, a byte-identical copy of the app's fixture.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import math
import re
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from uuid import UUID, uuid4

import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import load_pem_private_key
from sqlalchemy.exc import DBAPIError

from app.api.contracts import VersionedApiError
from app.auth import InteractiveUserPrincipal, api_key_not_accepted
from app.authorization.transaction import TransactionPolicyAuthorizer, require_allowed
from app.core.config import Settings
from app.core.observability import OperationalLogger
from app.core.runtime_database import RuntimeDatabase, RuntimeDatabaseError
from app.core.unit_of_work import principal_transaction
from app.repositories.organization_project import OrganizationProjectRepository
from app.schemas.presence import PresenceTicket


logger = OperationalLogger(__name__)

TICKET_ALGORITHM = "ES256"
TICKET_TYPE = "kyumi-room+jwt"
PARTICIPANT_KIND = "user"
CAPABILITIES = ("presence", "cursor")
RENEW_FRACTION = 0.4
# The relay accepts exp and closes the room lease with this grace. Subtract it
# from a known authorization deadline so the derived ticket cannot outlive it.
RELAY_EXPIRY_GRACE_SECONDS = 5
SID = re.compile(r"[A-Za-z0-9_-]{22}")
RATE_LIMIT = 30
RATE_WINDOW_SECONDS = 60.0


def issuer(environment: str) -> str:
    return f"kyumi-api:{environment}"


def audience(environment: str) -> str:
    return f"kyumi-realtime:{environment}"


def project_room(project_id: UUID) -> str:
    return f"p:{project_id}"


def renew_in(lease_seconds: int) -> int:
    """When the client renews: floor(0.4 x lease), 120 s at the default lease (D4)."""
    return math.floor(RENEW_FRACTION * lease_seconds)


def valid_sid(sid: object) -> bool:
    return isinstance(sid, str) and SID.fullmatch(sid) is not None


class PresenceSigningKeyError(RuntimeError):
    """PRESENCE_SIGNING_KEY is not base64 of a PKCS8 PEM P-256 private key. The message never holds
    any of the key."""


def load_signing_key(encoded: str) -> ec.EllipticCurvePrivateKey:
    """Parse PRESENCE_SIGNING_KEY: base64 of an unencrypted PKCS8 PEM P-256 private key."""
    try:
        pem = base64.b64decode(encoded.strip(), validate=True)
        key = load_pem_private_key(pem, password=None)
    except (binascii.Error, ValueError, TypeError):
        # `from None`: the parser's own error is no part of the message or the log.
        raise PresenceSigningKeyError(
            "PRESENCE_SIGNING_KEY must be base64 of an unencrypted PKCS8 PEM P-256 private key."
        ) from None
    if not isinstance(key, ec.EllipticCurvePrivateKey) or not isinstance(key.curve, ec.SECP256R1):
        raise PresenceSigningKeyError("PRESENCE_SIGNING_KEY must be a P-256 (ES256) private key.")
    return key


def signing_key_id(public_key: ec.EllipticCurvePublicKey) -> str:
    """A signing key's id: the first 16 hex characters of SHA-256 over its SubjectPublicKeyInfo DER, so the
    same key always has the same kid (scripts/presence_signing_key.py prints it)."""

    der = public_key.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
    return hashlib.sha256(der).hexdigest()[:16]


@dataclass(frozen=True, slots=True)
class MintedTicket:
    ticket: str
    room: str
    expires_in: int
    renew_in: int


class PresenceTicketSigner:
    """Signs room tickets with the configured key. The key is parsed once (`check`, or the first ticket)
    and kept for the life of the process. A bad key, or a kid that does not name it, fails every ticket
    with the same cached `PresenceSigningKeyError`: tickets the relay would refuse are never minted."""

    def __init__(
        self,
        *,
        signing_key: str,
        kid: str,
        environment: str,
        lease_seconds: int,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._encoded_key = signing_key
        self._kid = kid
        self._environment = environment
        self._lease = lease_seconds
        self._clock = clock
        self._key: ec.EllipticCurvePrivateKey | None = None
        self._key_error: PresenceSigningKeyError | None = None

    def check(self) -> None:
        """Parse the key now, so a bad key or kid shows when the service starts, not at the first ticket."""

        self._private_key()

    def _private_key(self) -> ec.EllipticCurvePrivateKey:
        if self._key_error is not None:
            raise self._key_error
        if self._key is None:
            try:
                key = load_signing_key(self._encoded_key)
                if signing_key_id(key.public_key()) != self._kid:
                    raise PresenceSigningKeyError(
                        "PRESENCE_SIGNING_KID does not name the public half of PRESENCE_SIGNING_KEY."
                    )
            except PresenceSigningKeyError as error:
                self._key_error = error
                raise
            self._key = key
        return self._key

    def mint(
        self,
        *,
        user_id: UUID,
        organization_id: UUID,
        project_id: UUID,
        sid: str,
        access_expires_at: datetime | None = None,
    ) -> MintedTicket:
        if not valid_sid(sid):
            raise ValueError("sid must be 22 base64url characters.")
        key = self._private_key()
        issued_at = int(self._clock())
        expires_at = issued_at + self._lease
        if access_expires_at is not None:
            expires_at = min(expires_at, math.floor(access_expires_at.timestamp()) - RELAY_EXPIRY_GRACE_SECONDS)
            if expires_at <= self._clock():
                raise project_not_found()
        room = project_room(project_id)
        claims = {
            "iss": issuer(self._environment),
            "aud": audience(self._environment),
            "sub": str(user_id),
            "org": str(organization_id),
            "room": room,
            "kind": PARTICIPANT_KIND,
            "caps": list(CAPABILITIES),
            "sid": sid,
            "jti": uuid4().hex,
            "iat": issued_at,
            "nbf": issued_at,
            "exp": expires_at,
        }
        ticket = jwt.encode(
            claims,
            key,
            algorithm=TICKET_ALGORITHM,
            headers={"typ": TICKET_TYPE, "kid": self._kid},
        )
        lease = expires_at - issued_at
        if access_expires_at is not None:
            # Signing itself can consume the remaining lifetime. Never return
            # a ticket that already expired, or round a sub-second lease up.
            lease = min(lease, math.floor(expires_at - self._clock()))
            if lease <= 0:
                raise project_not_found()
        return MintedTicket(ticket=ticket, room=room, expires_in=lease, renew_in=renew_in(lease))


class PresenceTicketRateLimiter:
    """30 tickets a minute per user in this API process (D3), on the `CadQueryRateLimiter` sliding
    window. A client asks once per renewal (every 120 s by default) and on a reconnect with a ticket
    near expiry, so only a runaway client reaches it; with N processes the real ceiling is N times
    this. The check has no await inside, so the event loop serializes it without a lock."""

    def __init__(self, *, limit: int = RATE_LIMIT, window_seconds: float = RATE_WINDOW_SECONDS,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self._limit = max(1, limit)
        self._window = max(0.001, window_seconds)
        self._clock = clock
        self._requests: dict[UUID, deque[float]] = {}
        self._last_sweep = clock()

    def check(self, user_id: UUID) -> None:
        now = self._clock()
        cutoff = now - self._window
        if now - self._last_sweep >= self._window:
            self._last_sweep = now
            for idle in [user for user, entries in self._requests.items() if not entries or entries[-1] <= cutoff]:
                del self._requests[idle]
        entries = self._requests.setdefault(user_id, deque())
        while entries and entries[0] <= cutoff:
            entries.popleft()
        if len(entries) >= self._limit:
            wait = max(1, math.ceil(entries[0] + self._window - now))
            raise VersionedApiError(
                429, "PRESENCE_TICKET_RATE_LIMITED", "Too many presence requests. Try again shortly.",
                {"retryAfterSeconds": wait}, headers={"Retry-After": str(wait)})
        entries.append(now)


def presence_not_configured() -> VersionedApiError:
    return VersionedApiError(404, "PRESENCE_NOT_CONFIGURED", "Live presence is not available.")


def presence_unavailable() -> VersionedApiError:
    return VersionedApiError(
        503, "PRESENCE_TICKET_UNAVAILABLE", "Live presence is temporarily unavailable.",
        headers={"Retry-After": "5"},
    )


def project_not_found() -> VersionedApiError:
    return VersionedApiError(404, "RESOURCE_NOT_FOUND", "The requested resource was not found.")


class PresenceTicketService:
    """Issues a project's presence room ticket to a member who may read the project."""

    def __init__(
        self,
        database: RuntimeDatabase,
        settings: Settings,
        *,
        repository: OrganizationProjectRepository | None = None,
        authorizer: TransactionPolicyAuthorizer | None = None,
        limiter: PresenceTicketRateLimiter | None = None,
        signer: PresenceTicketSigner | None = None,
    ) -> None:
        self._database = database
        self._configured = settings.presence_configured
        self._realtime_url = settings.presence_realtime_url
        self._repository = repository or OrganizationProjectRepository()
        self._authorizer = authorizer or TransactionPolicyAuthorizer()
        self._limiter = limiter or PresenceTicketRateLimiter()
        self._signer = signer or PresenceTicketSigner(
            signing_key=settings.presence_signing_key,
            kid=settings.presence_signing_kid,
            environment=settings.presence_env,
            lease_seconds=settings.presence_lease_seconds,
        )
        if self._configured:
            try:
                self._signer.check()
            except PresenceSigningKeyError as error:
                # Logged once per process; every ticket then answers 503 (fail closed).
                logger.error("The presence signing key could not be loaded.",
                             event="presence.signing_key_invalid", error_class=type(error).__name__,
                             reason=str(error))

    async def issue(self, principal: InteractiveUserPrincipal, project_id: UUID, sid: str) -> PresenceTicket:
        if not self._configured:
            raise presence_not_configured()
        # The route names no `api_key_scope`, so `require_supabase_user` already refuses a key; this
        # keeps a key principal out should another caller reach the service.
        if principal.credential is not None:
            raise api_key_not_accepted()
        if not valid_sid(sid):
            raise VersionedApiError(422, "invalid_request", "The tab session id is invalid.")
        self._limiter.check(principal.user_id)
        organization_id, access_expires_at = await self._project_authority(principal, project_id)
        try:
            minted = self._signer.mint(
                user_id=principal.user_id, organization_id=organization_id, project_id=project_id, sid=sid,
                access_expires_at=access_expires_at,
            )
        except PresenceSigningKeyError:
            # Already logged when the service was built.
            raise presence_unavailable() from None
        return PresenceTicket(
            ticket=minted.ticket,
            url=self._realtime_url,
            room=minted.room,
            expiresIn=minted.expires_in,
            renewIn=minted.renew_in,
        )

    async def _project_authority(
        self, principal: InteractiveUserPrincipal, project_id: UUID,
    ) -> tuple[UUID, datetime | None]:
        """The project's organization and access deadline after the ordinary `project.read` check. The
        loader reads the project only in the active organization (the `X-Kyumi-Organization-Id`
        header), so a project of another organization is refused like any other project read."""
        try:
            async with principal_transaction(self._database, principal) as session:
                # The relay room includes every project participant and cursor;
                # a node invitation cannot authorize that project-wide feed.
                if (getattr(session, "info", None) or {}).get("kyumi.project_guest"):
                    raise VersionedApiError(403, "presence_scope_forbidden", "Presence is unavailable for shared-node access.")
                policy = await self._repository.load_project_policy(
                    session, principal, project_id, "project.read"
                )
                require_allowed(await self._authorizer.evaluate_in_transaction(session, policy.request))
                project = policy.project
        except VersionedApiError:
            raise
        except (RuntimeDatabaseError, DBAPIError) as error:
            raise presence_unavailable() from error
        if project is None or project.org_id != principal.requested_org_id:
            raise project_not_found()
        return project.org_id, policy.request.principal.guest_access_expires_at
