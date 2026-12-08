"""Measure async streams without leaking the current span across yielded values."""

from __future__ import annotations

from asyncio import CancelledError
from collections.abc import AsyncIterator, Callable
from time import perf_counter
from typing import Literal

from opentelemetry import trace
from opentelemetry.trace import SpanKind, StatusCode
from opentelemetry.util.types import Attributes

from devkit_common.streaming import close_stream
from ldk_core.observability.telemetry import telemetry_enabled

Outcome = Literal["success", "error", "cancelled"]

_tracer = trace.get_tracer("ldk_core")


async def observed_stream[T](
    stream: AsyncIterator[T],
    name: str,
    *,
    attributes: Attributes = None,
    kind: SpanKind = SpanKind.INTERNAL,
    finished: Callable[[float, Outcome], None] | None = None,
) -> AsyncIterator[T]:
    """Trace iteration and close the upstream on completion, errors or cancellation."""
    span = (
        _tracer.start_span(name, kind=kind, attributes=attributes)
        if telemetry_enabled()
        else trace.INVALID_SPAN
    )
    start = perf_counter()
    outcome: Outcome = "success"
    try:
        try:
            while True:
                with trace.use_span(span, record_exception=False, set_status_on_exception=False):
                    try:
                        item = await anext(stream)
                    except StopAsyncIteration:
                        return
                yield item
        finally:
            with trace.use_span(span, record_exception=False, set_status_on_exception=False):
                await close_stream(stream)
    except (CancelledError, GeneratorExit):
        outcome = "cancelled"
        raise
    except BaseException:
        outcome = "error"
        raise
    finally:
        span.set_attribute("ldk.outcome", outcome)
        if outcome != "success":
            span.set_status(StatusCode.ERROR)
        if finished is not None:
            with trace.use_span(span, record_exception=False, set_status_on_exception=False):
                finished(perf_counter() - start, outcome)
        span.end()
