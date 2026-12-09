from __future__ import annotations

import re
from collections.abc import Iterable
from typing import Any
from uuid import UUID

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.api.contracts import (
    REQUEST_ID_HEADER,
    RequestContext,
    make_request_context,
    versioned_error,
)
from app.core.observability import operational_context


class VersionedRequestContextMiddleware:
    """Correlation for new command paths without changing legacy responses."""

    def __init__(self, app: ASGIApp, *, path_prefixes: Iterable[str]) -> None:
        self._app = app
        self._path_prefixes = tuple(path_prefixes)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not self._owns_path(str(scope.get("path", ""))):
            await self._app(scope, receive, send)
            return

        headers = {
            key.decode("latin-1"): value.decode("latin-1")
            for key, value in scope.get("headers", [])
        }
        context = make_request_context(headers)
        state: dict[str, Any] = scope.setdefault("state", {})
        state["request_context"] = context

        async def send_with_request_id(message: Message) -> None:
            if message["type"] == "http.response.start":
                response_headers = list(message.get("headers", []))
                response_headers.append(
                    (
                        REQUEST_ID_HEADER.lower().encode("latin-1"),
                        context.request_id.encode("latin-1"),
                    )
                )
                message = {**message, "headers": response_headers}
            await send(message)

        context_fields = {"request_id": context.request_id}
        if context.operation_id is not None:
            try:
                context_fields["operation_id"] = str(UUID(context.operation_id))
            except ValueError:
                # The API accepts broader identifiers; logs only accept UUIDs.
                pass
        with operational_context(**context_fields):
            await self._app(scope, receive, send_with_request_id)

    def _owns_path(self, path: str) -> bool:
        return any(path.startswith(prefix) for prefix in self._path_prefixes)


class ShareResponsePrivacyMiddleware:
    """Share capabilities and guest proofs must not enter cached error responses."""

    def __init__(self, app: ASGIApp, *, api_prefix: str) -> None:
        self._app = app
        self._pattern = re.compile(re.escape(api_prefix) +
            r"/(?:public/snapshot-shares(?:/.*)?|share-proposals(?:/.*)?|projects/[^/]+/share-links(?:/.*)?|parts/[^/]+/share-proposals)")

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not self._pattern.fullmatch(str(scope.get("path", ""))):
            await self._app(scope, receive, send)
            return

        async def private_response(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = [(key, value) for key, value in message.get("headers", [])
                           if key.lower() not in {b"cache-control", b"referrer-policy"}]
                headers.extend(((b"cache-control", b"no-store"), (b"referrer-policy", b"no-referrer")))
                message = {**message, "headers": headers}
            await send(message)

        await self._app(scope, receive, private_response)


def request_context_from_scope(scope: Scope) -> RequestContext | None:
    state = scope.get("state")
    if not isinstance(state, dict):
        return None
    context = state.get("request_context")
    return context if isinstance(context, RequestContext) else None


class RequestBodyLimitMiddleware:
    """Refuses an oversized body on one route before anything buffers it (add-cad-bundle-queries).

    Runs inside CORS and the versioned request context, so the refusal is the versioned 422
    envelope with the request id and CORS headers. A declared `Content-Length` over the limit is
    refused unread; otherwise at most `limit_bytes + 1` bytes are read, counted chunk by chunk
    (chunked bodies included), and the body is replayed to the route.
    """

    def __init__(self, app: ASGIApp, *, path_pattern: str, limit_bytes: int,
                 methods: Iterable[str] = ("POST",)) -> None:
        self._app = app
        self._pattern = re.compile(path_pattern)
        self._limit = limit_bytes
        self._methods = frozenset(methods)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (scope["type"] != "http" or scope.get("method") not in self._methods
                or not self._pattern.fullmatch(str(scope.get("path", "")))):
            await self._app(scope, receive, send)
            return
        for key, value in scope.get("headers", []):
            if key.lower() == b"content-length":
                try:
                    declared = int(value)
                except ValueError:
                    declared = None
                if declared is not None and declared > self._limit:
                    await self._refuse(scope, receive, send)
                    return
        chunks: list[bytes] = []
        total = 0
        while True:
            message = await receive()
            if message["type"] != "http.request":
                return  # the client went away
            chunk = message.get("body", b"")
            total += len(chunk)
            if total > self._limit:
                await self._refuse(scope, receive, send)
                return
            chunks.append(chunk)
            if not message.get("more_body", False):
                break
        replay: list[Message] = [{"type": "http.request", "body": b"".join(chunks), "more_body": False}]

        async def replay_receive() -> Message:
            return replay.pop() if replay else await receive()

        await self._app(scope, replay_receive, send)

    async def _refuse(self, scope: Scope, receive: Receive, send: Send) -> None:
        from app.api.observability import mark_request_error

        message = "The request body is too large."
        mark_request_error(scope, error=None, code="invalid_request", message="Request validation failed.")
        context = request_context_from_scope(scope)
        payload = versioned_error(
            code="invalid_request", message=message,
            request_id=context.request_id if context is not None else "unavailable",
            details={"reason": "body_too_large", "limitBytes": self._limit},
        )
        await JSONResponse(status_code=422, content=payload.model_dump(mode="json"))(scope, receive, send)
