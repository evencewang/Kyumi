"""Pure-ASGI request and streaming observation without body inspection."""
from __future__ import annotations

import asyncio
import logging
from contextvars import ContextVar
from dataclasses import dataclass
from time import monotonic
from uuid import uuid4

from starlette.requests import ClientDisconnect
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.api.middleware import request_context_from_scope
from app.core.observability import OperationalLogger, operational_context

logger = OperationalLogger(__name__)

_STATUS_POLL_ENDPOINTS = {
    "get_job_status",
    "get_processing_job",
    "get_processing_file_version_statuses",
    "get_processing_project_summary",
    "get_all_processing_summaries",
    "get_report_run",
    "get_latest_project_timeline_report",
    "get_file_upload_operation",
    # The CAD bundle read, waited on or not (long-poll-cad-bundle-read, design Decision 7).
    "get_cad_bundle",
}

@dataclass
class RequestObservation:
    request_id: str
    error_logged: bool = False
    error: BaseException | None = None
    error_code: str | None = None
    error_message: str | None = None
    stream_stop: str | None = None
    diagnostic_id: str | None = None


_current_observation: ContextVar[RequestObservation | None] = ContextVar(
    "operational_request_observation", default=None
)


def request_observation_from_scope(scope: Scope) -> RequestObservation | None:
    state = scope.get("state")
    if not isinstance(state, dict):
        return None
    observation = state.get("operational_observation")
    return observation if isinstance(observation, RequestObservation) else None


def mark_request_error(
    scope: Scope, *, error: BaseException | None, code: str, message: str
) -> bool:
    """Let the transport owner emit handled errors once, after the response."""
    observation = request_observation_from_scope(scope)
    if observation is None:
        return False
    if not observation.error_logged:
        observation.error = error
        observation.error_code = code
        observation.error_message = message
    return True


def note_stream_stop(reason: str) -> None:
    observation = _current_observation.get()
    if observation is not None:
        observation.stream_stop = reason


def note_request_diagnostic() -> str:
    """Link an original diagnostic retained before a route suppresses its cause."""
    diagnostic_id = str(uuid4())
    observation = _current_observation.get()
    if observation is not None:
        observation.diagnostic_id = diagnostic_id
    return diagnostic_id


class OperationalLoggingMiddleware:
    """Observe transport outcomes while preserving ASGI messages verbatim."""

    def __init__(self, app: ASGIApp) -> None:
        self._app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self._app(scope, receive, send)
            return

        started = monotonic()
        state = scope.setdefault("state", {})
        observation = RequestObservation(request_id=str(uuid4()))
        state["operational_observation"] = observation
        response_started = False
        response_finished = False
        stream = False
        status = 500

        async def observed_send(message: Message) -> None:
            nonlocal response_started, response_finished, stream, status
            if message["type"] == "http.response.start":
                await send(message)
                response_started = True
                status = int(message["status"])
                headers = message.get("headers", [])
                stream = any(
                    key.lower() == b"content-type"
                    and value.lower().startswith(b"text/event-stream")
                    for key, value in headers
                )
                if stream:
                    self._emit(
                        scope,
                        logging.INFO,
                        "http.stream_opened",
                        "Event stream opened.",
                        status=status,
                        started=started,
                    )
                return
            await send(message)
            if message["type"] == "http.response.body" and not message.get(
                "more_body", False
            ):
                response_finished = True

        observation_token = _current_observation.set(observation)
        try:
            with operational_context(request_id=observation.request_id):
                try:
                    await self._app(scope, receive, observed_send)
                except (asyncio.CancelledError, ClientDisconnect):
                    self._emit(
                        scope,
                        logging.INFO,
                        (
                            "http.stream_interrupted"
                            if stream
                            else "http.request_interrupted"
                        ),
                        (
                            "Event stream was interrupted."
                            if stream
                            else "Request was interrupted."
                        ),
                        status=status if response_started else 499,
                        started=started,
                    )
                    observation.error_logged = True
                    raise
                except Exception as error:
                    if not observation.error_logged:
                        self._emit(
                            scope,
                            logging.ERROR,
                            "http.stream_failed" if stream else "http.request_failed",
                            (
                                "Event stream failed after it opened."
                                if stream
                                else "Request failed unexpectedly."
                            ),
                            status=status if response_started else 500,
                            started=started,
                            error=error,
                        )
                        observation.error_logged = True
                    raise
        finally:
            _current_observation.reset(observation_token)

        if observation.error_logged or observation.stream_stop is not None:
            return
        if stream:
            self._emit(
                scope,
                logging.INFO if response_finished else logging.WARNING,
                "http.stream_closed" if response_finished else "http.stream_interrupted",
                "Event stream closed." if response_finished else "Event stream was interrupted.",
                status=status,
                started=started,
            )
        else:
            route = _route_template(scope)
            level = (
                logging.ERROR
                if status >= 500
                else logging.WARNING
                if status >= 400
                else logging.DEBUG
                if route == "/health" or (
                    scope.get("method") == "GET"
                    and getattr(scope.get("endpoint"), "__name__", None) in _STATUS_POLL_ENDPOINTS
                )
                else logging.INFO
            )
            message = (
                "Request failed on the server."
                if status >= 500
                else "Request was rejected."
                if status >= 400
                else "Request completed."
            )
            self._emit(
                scope,
                level,
                (
                    "http.request_failed"
                    if status >= 500
                    else "http.request_rejected"
                    if status >= 400
                    else "http.request_completed"
                ),
                observation.error_message or message,
                status=status,
                started=started,
                error=observation.error,
            )

    @staticmethod
    def _emit(
        scope: Scope,
        level: int,
        event: str,
        message: str,
        *,
        status: int,
        started: float,
        error: BaseException | None = None,
    ) -> None:
        context = request_context_from_scope(scope)
        observation = request_observation_from_scope(scope)
        logger.log(
            level,
            message,
            event=event,
            method=str(scope.get("method", "UNKNOWN"))[:16],
            route=_route_template(scope),
            status=status,
            duration_ms=round((monotonic() - started) * 1000, 3),
            request_id=(
                context.request_id
                if context is not None
                else observation.request_id
                if observation is not None
                else "unavailable"
            ),
            error=None if observation is not None and observation.diagnostic_id else error,
            diagnostic_id=observation.diagnostic_id if observation is not None else None,
            error_code=observation.error_code if observation is not None else None,
        )


def _route_template(scope: Scope) -> str:
    route = scope.get("route")
    template = getattr(route, "path", None)
    return (
        template
        if isinstance(template, str) and len(template) <= 256
        else "unmatched"
    )
