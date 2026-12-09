"""Staging: the API checks the origin Cloudflare Access assertion itself (KYU-335 Phase 2, task 4.3).

On staging the API is reachable only through its Cloudflare Tunnel, which already refuses a request
without an Access session for the origin application (`access.required`, the origin audience). That
session belongs to the staging Worker's origin service token. This middleware is the second check
behind the Tunnel: every request, except the container's own `GET /health`, must carry
`Cf-Access-Jwt-Assertion` signed by the team's Access key for the origin audience. A Tunnel whose
Access enforcement was removed, or a request that reaches the container some other way, then gets 403.

Production sets neither `KYUMI_ORIGIN_ACCESS_TEAM` nor `KYUMI_ORIGIN_ACCESS_AUDIENCE`, so the
middleware is not installed there (`app/main.py`).
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import Awaitable, Callable
from typing import Any, Literal

import httpx
import jwt
from jwt.algorithms import RSAAlgorithm
from starlette.types import ASGIApp, Receive, Scope, Send


Verdict = Literal["allowed", "denied", "unavailable"]

logger = logging.getLogger(__name__)

KEYS_TTL_SECONDS = 3600
# Fetch attempts, successful or not, are at most one a minute once keys are known (an unknown kid after a
# key rotation, or the hourly refresh), so forged kids or a certificate outage cannot turn every request
# into a fetch. Without any key yet, an attempt may follow a failed one after five seconds.
ATTEMPT_INTERVAL_SECONDS = 60
COLD_ATTEMPT_INTERVAL_SECONDS = 5
CLOCK_SKEW_SECONDS = 60
MAX_TOKEN_LENGTH = 8192
# httpx's timeout bounds each phase; this bounds the whole certificate fetch, which holds the refresh lock.
FETCH_DEADLINE_SECONDS = 6
# The ECS health check calls this from inside the task, without the Tunnel; it answers {"status": "ok"}.
EXEMPT_REQUESTS = frozenset({("GET", "/health")})
_ASSERTION_HEADER = b"cf-access-jwt-assertion"


async def fetch_certificates(url: str) -> Any:
    async with httpx.AsyncClient(timeout=5.0, follow_redirects=False) as client:
        response = await client.get(url)
    if response.status_code != 200:
        raise RuntimeError("Access certificates are unavailable.")
    return response.json()


class OriginAccessVerifier:
    """Verify Cloudflare Access assertions for one team and one application audience."""

    def __init__(
        self,
        team: str,
        audience: str,
        *,
        fetch: Callable[[str], Awaitable[Any]] = fetch_certificates,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.issuer = f"https://{team}.cloudflareaccess.com"
        self.audience = audience
        self.certificates_url = f"{self.issuer}/cdn-cgi/access/certs"
        self._fetch = fetch
        self._clock = clock
        self._keys: dict[str, Any] = {}
        self._fetched_at = float("-inf")
        self._attempted_at = float("-inf")
        self._lock = asyncio.Lock()

    async def _refresh(self, kid: str) -> None:
        if self._clock() - self._fetched_at <= KEYS_TTL_SECONDS and kid in self._keys:
            return
        # One fetch at a time: a request that waited for the lock rechecks before fetching again.
        async with self._lock:
            now = self._clock()
            if now - self._fetched_at <= KEYS_TTL_SECONDS and kid in self._keys:
                return
            interval = ATTEMPT_INTERVAL_SECONDS if self._keys else COLD_ATTEMPT_INTERVAL_SECONDS
            if now - self._attempted_at <= interval:
                return
            self._attempted_at = now
            async with asyncio.timeout(FETCH_DEADLINE_SECONDS):
                body = await self._fetch(self.certificates_url)
            keys: dict[str, Any] = {}
            for jwk in body.get("keys", []) if isinstance(body, dict) else []:
                if (
                    not isinstance(jwk, dict)
                    or jwk.get("kty") != "RSA"
                    or not isinstance(jwk.get("kid"), str)
                    or jwk.get("alg", "RS256") != "RS256"
                ):
                    continue
                try:
                    key = RSAAlgorithm.from_jwk(jwk)
                except (jwt.PyJWTError, ValueError, TypeError):
                    continue  # one malformed key does not discard the others
                if getattr(key, "key_size", 0) >= 2048:
                    keys[jwk["kid"]] = key
            if not keys:
                raise RuntimeError("Access certificates hold no usable RS256 key.")
            self._keys = keys
            self._fetched_at = self._clock()

    async def verify(self, token: str | None) -> Verdict:
        if not isinstance(token, str) or not token or len(token) > MAX_TOKEN_LENGTH:
            return "denied"
        try:
            header = jwt.get_unverified_header(token)
        except jwt.PyJWTError:
            return "denied"
        kid = header.get("kid")
        if header.get("alg") != "RS256" or not isinstance(kid, str):
            return "denied"

        # A failed or skipped refresh keeps the previous keys. Without any key at all the token is
        # unverifiable (503); with keys, a kid they do not hold is refused.
        try:
            await self._refresh(kid)
        except Exception:  # noqa: BLE001 - any failure to read the certificates is decided below
            pass
        if not self._keys:
            return "unavailable"
        key = self._keys.get(kid)
        if key is None:
            return "denied"
        try:
            claims = jwt.decode(
                token,
                key,
                algorithms=["RS256"],
                audience=self.audience,
                issuer=self.issuer,
                leeway=CLOCK_SKEW_SECONDS,
                options={"require": ["exp", "iat", "iss", "aud"]},
            )
        except (jwt.PyJWTError, TypeError, ValueError):  # PyJWT raises TypeError for a non-numeric list or object claim
            return "denied"
        # A person carries an email and a user id; a service token carries its client id as
        # common_name and an empty sub. On the origin it is always the Worker's service token.
        email, sub, common_name = claims.get("email"), claims.get("sub"), claims.get("common_name")
        person = isinstance(email, str) and email != "" and isinstance(sub, str) and sub != ""
        service_token = isinstance(common_name, str) and common_name != "" and sub == ""
        return "allowed" if claims.get("type") == "app" and (person or service_token) else "denied"


class OriginAccessMiddleware:
    """Refuse every request without a valid origin Access assertion (403), or 503 if unverifiable."""

    def __init__(self, app: ASGIApp, verifier: OriginAccessVerifier) -> None:
        self._app = app
        self._verifier = verifier

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket") or (
            scope["type"] == "http" and (scope.get("method"), scope.get("path")) in EXEMPT_REQUESTS
        ):
            await self._app(scope, receive, send)
            return
        token = next(
            (value.decode("latin-1") for name, value in scope.get("headers", []) if name.lower() == _ASSERTION_HEADER),
            None,
        )
        verdict = await self._verifier.verify(token)
        if verdict == "allowed":
            await self._app(scope, receive, send)
            return
        # Logged so that a wrong audience or a certificate outage is visible: these refusals bypass the
        # operational request log, and the exempt health check stays green. Never the token itself.
        logger.warning(
            "origin Access refused a request",
            extra={"verdict": verdict, "method": scope.get("method", "WEBSOCKET"), "path": scope.get("path")},
        )
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
            return
        status, detail = (503, "Access verification is unavailable.") if verdict == "unavailable" else (403, "Access denied.")
        body = json.dumps({"detail": detail}).encode()
        await send(
            {
                "type": "http.response.start",
                "status": status,
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"content-length", str(len(body)).encode()),
                    (b"cache-control", b"no-store"),
                ],
            }
        )
        await send({"type": "http.response.body", "body": body})
