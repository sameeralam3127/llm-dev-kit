"""Content-free ASGI request spans and deployment-level HTTP metrics."""

from __future__ import annotations

from asyncio import CancelledError
from time import perf_counter

from opentelemetry import metrics, trace
from opentelemetry.trace import SpanKind, StatusCode

from ldk_core.observability.correlation import ASGIApp, Message, Receive, Scope, Send, _header
from ldk_core.observability.telemetry import extract_trace_context, safe_event

_tracer = trace.get_tracer("ldk_core.http")
_duration = metrics.get_meter("ldk_core.http").create_histogram(
    "http.server.request.duration",
    unit="s",
    description="Elapsed time through the final response body.",
    explicit_bucket_boundaries_advisory=(
        0.005,
        0.01,
        0.025,
        0.05,
        0.075,
        0.1,
        0.25,
        0.5,
        0.75,
        1,
        2.5,
        5,
        10,
        30,
        60,
        120,
        300,
    ),
)
_methods = frozenset(
    {"CONNECT", "DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT", "TRACE"}
)


class HttpTelemetryMiddleware:
    """Instrument HTTP once, with framework route templates and W3C traceparent."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        """Wrap the full response lifetime, including streaming and disconnects."""
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        raw_method = scope.get("method")
        method = raw_method if raw_method in _methods else "_OTHER"
        route = None
        status = None
        complete = False
        disconnected = False

        async def observe_receive() -> Message:
            nonlocal disconnected
            message = await receive()
            if message["type"] == "http.disconnect":
                disconnected = True
            return message

        async def observe_send(message: Message) -> None:
            nonlocal route, status, complete, disconnected
            if message["type"] == "http.response.start":
                # FastAPI may restore the scope's route after the handler exits.
                route = getattr(scope.get("route"), "path_format", None)
                status = int(message["status"])
            try:
                await send(message)
            except OSError:
                disconnected = True
                raise
            if message["type"] == "http.response.body" and not message.get("more_body", False):
                complete = True

        parent = extract_trace_context(_header(scope, "traceparent"))
        started = perf_counter()
        outcome = "success"
        with _tracer.start_as_current_span(
            method,
            context=parent,
            kind=SpanKind.SERVER,
            record_exception=False,
            set_status_on_exception=False,
        ) as span:
            try:
                await self.app(scope, observe_receive, observe_send)
                if not complete:
                    outcome = "cancelled"
                elif (status is not None and status >= 500) or scope.get("ldk.stream_error"):
                    outcome = "error"
            except CancelledError:
                outcome = "cancelled"
                raise
            except BaseException:
                outcome = "cancelled" if disconnected else "error"
                raise
            finally:
                attributes: dict[str, str | int] = {
                    "http.request.method": method,
                    "ldk.outcome": outcome,
                }
                if route is not None:
                    attributes["http.route"] = route
                    span.update_name(f"{method} {route}")
                if status is not None:
                    attributes["http.response.status_code"] = status
                if outcome != "success":
                    span.set_status(StatusCode.ERROR)
                span.set_attributes(attributes)
                _duration.record(perf_counter() - started, attributes)
                safe_event("HTTP request", attributes, error=outcome == "error")
