"""The erasure flow's adapter for the query service's signed purge (design Decision 8).

It resolves the service name (a Cloud Map DNS name in production) to **every** address, sends
each one a signed `POST /v1/purge {contractVersion:1, organizationId}`, and succeeds only when
every instance answers `purged: true`. Anything else raises `QueryCachePurgeFailed`, which the
erasure step turns into its resumable "purge pending" stop. Nothing here logs a URL.
"""

from __future__ import annotations

import asyncio
import ipaddress
import json
import socket
import uuid
from collections.abc import Awaitable, Callable
from typing import Any
from urllib.parse import urlsplit
from uuid import UUID

from app.geometry_query.signing import sign_headers

PURGE_PATH = "/v1/purge"
PURGE_TIMEOUT_SECONDS = 35.0  # the service bounds a purge at 30 s

Resolver = Callable[[str, int], Awaitable[list[str]]]


class QueryCachePurgeFailed(RuntimeError):
    """At least one query-service instance did not acknowledge the purge."""


async def resolve_all(host: str, port: int) -> list[str]:
    """Every distinct address the name resolves to (an IP literal resolves to itself)."""
    try:
        ipaddress.ip_address(host)
        return [host]
    except ValueError:
        pass
    infos = await asyncio.get_running_loop().getaddrinfo(host, port, type=socket.SOCK_STREAM)
    return sorted({info[4][0] for info in infos})


class QueryCachePurgeClient:
    def __init__(self, service_url: str, secret: str, *, resolver: Resolver = resolve_all,
                 transport: Any = None, timeout: float = PURGE_TIMEOUT_SECONDS) -> None:
        parts = urlsplit(service_url.strip())
        if parts.scheme not in ("http", "https") or not parts.hostname:
            raise ValueError("CAD_QUERY_SERVICE_URL must be an http(s) URL.")
        if len(secret) < 32:
            raise ValueError("CAD_QUERY_HMAC_SECRET must have at least 32 characters.")
        self._scheme = parts.scheme
        self._host = parts.hostname
        self._port = parts.port or (443 if parts.scheme == "https" else 80)
        self._secret = secret
        self._resolver = resolver
        self._transport = transport
        self._timeout = timeout

    async def purge(self, *, organization_id: UUID) -> dict[str, Any]:
        import httpx

        try:
            addresses = await self._resolver(self._host, self._port)
        except OSError:
            raise QueryCachePurgeFailed("The query service name did not resolve.") from None
        if not addresses:
            raise QueryCachePurgeFailed("The query service name resolved to no address.")
        body = json.dumps({"contractVersion": 1, "organizationId": str(organization_id)},
                          separators=(",", ":")).encode("utf-8")
        retired = removed = 0
        async with httpx.AsyncClient(follow_redirects=False, trust_env=False, timeout=self._timeout,
                                     transport=self._transport) as client:
            for address in addresses:
                literal = f"[{address}]" if ":" in address else address
                headers = sign_headers(self._secret, "POST", PURGE_PATH, body, str(uuid.uuid4()))
                headers["Content-Type"] = "application/json"
                headers["Host"] = self._host if self._port in (80, 443) else f"{self._host}:{self._port}"
                try:
                    response = await client.post(f"{self._scheme}://{literal}:{self._port}{PURGE_PATH}",
                                                 content=body, headers=headers)
                    answer = response.json() if response.status_code == 200 else None
                except (httpx.HTTPError, ValueError):
                    raise QueryCachePurgeFailed("A query service instance could not be reached.") from None
                if not isinstance(answer, dict) or answer.get("purged") is not True \
                        or answer.get("organizationId") != str(organization_id):
                    raise QueryCachePurgeFailed("A query service instance did not acknowledge the purge.")
                retired += int(answer.get("retiredWorkers") or 0)
                removed += int(answer.get("removedBytes") or 0)
        return {"purged": True, "instances": len(addresses), "retiredWorkers": retired, "removedBytes": removed}
