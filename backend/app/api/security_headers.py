"""Response headers every route carries.

`X-Content-Type-Options: nosniff` says a browser may not second-guess the
content type it was handed. It matters for R336: a related file of type
`other` is stored and served as `application/octet-stream` and handed over as
an attachment, and the header closes the last door, a browser sniffing bytes
that look like markup and rendering them.

It is set here, once, rather than per route: the service answers file bytes on
one route (the report PDF) and signed-URL grants on several, and a header that
is only sometimes set is the one that is missing where it counts. On a storage
URL the store writes the response headers, so there the guarantee is the
attachment disposition alone (the code review, finding 2.9).

What it does not cover: an exception no handler catches. Starlette answers
that one above every middleware an app adds, in `ServerErrorMiddleware`, and
its body is Starlette's own plain text rather than anything a file put there
(the re-review, N2).
"""

from __future__ import annotations

from starlette.types import ASGIApp, Message, Receive, Scope, Send


CONTENT_TYPE_OPTIONS = b"nosniff"
_HEADER = b"x-content-type-options"


class ContentTypeOptionsMiddleware:
    """Add `X-Content-Type-Options: nosniff` to every HTTP response."""

    def __init__(self, app: ASGIApp) -> None:
        self._app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self._app(scope, receive, send)
            return

        async def with_header(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                if not any(key.lower() == _HEADER for key, _value in headers):
                    headers.append((_HEADER, CONTENT_TYPE_OPTIONS))
                    message = {**message, "headers": headers}
            await send(message)

        await self._app(scope, receive, with_header)
