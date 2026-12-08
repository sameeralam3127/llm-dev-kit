"""Metadata-only measurement at the model-provider boundary (GenAI semconv 1.40.0)."""

from __future__ import annotations

from asyncio import CancelledError
from collections.abc import Collection, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from time import monotonic
from typing import Literal

from opentelemetry import metrics, trace
from opentelemetry.trace import Span, SpanKind, StatusCode

from ldk_core.errors import ServiceError
from ldk_core.observability.telemetry import telemetry_enabled

_SCHEMA = "https://opentelemetry.io/schemas/1.40.0"
_TRACER = trace.get_tracer(__name__, schema_url=_SCHEMA)
_METER = metrics.get_meter(__name__, schema_url=_SCHEMA)
_DURATION = _METER.create_histogram(
    "gen_ai.client.operation.duration",
    unit="s",
    explicit_bucket_boundaries_advisory=(0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60),
)
_USAGE = _METER.create_histogram(
    "gen_ai.client.token.usage",
    unit="{token}",
    explicit_bucket_boundaries_advisory=(
        1,
        4,
        16,
        64,
        256,
        1024,
        4096,
        16384,
        65536,
        262144,
        1048576,
        4194304,
        16777216,
        67108864,
    ),
)
_FIRST_TOKEN = _METER.create_histogram(
    "ldk.gen_ai.client.time_to_first_token",
    unit="s",
    explicit_bucket_boundaries_advisory=(0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60),
)
_THROUGHPUT = _METER.create_histogram("ldk.gen_ai.client.output_token_throughput", unit="{token}/s")

_ACTIVE = ContextVar("ldk_genai_provider_telemetry", default=False)
_PROVIDERS = {
    "ollama": "ollama",
    "openai": "openai",
    "gemini": "gcp.gemini",
    "anthropic": "anthropic",
}
Operation = Literal["chat", "text_completion", "embeddings"]


@contextmanager
def observe_provider_calls() -> Iterator[None]:
    """Enable provider measurements for the current v3 gateway invocation."""
    if not telemetry_enabled():
        yield
        return
    token = _ACTIVE.set(True)
    try:
        yield
    finally:
        _ACTIVE.reset(token)


def _count(value: object) -> int | None:
    if type(value) is int and 0 <= value < 2**63:
        return value
    return None


def _model(value: object, approved: Collection[str]) -> str | None:
    if not isinstance(value, str) or not value:
        return None
    if value in approved or (value.endswith(":latest") and value[:-7] in approved):
        return value
    return "other"


class InferenceObservation:
    """Capture only explicit, typed measurements and bounded model metadata."""

    def __init__(
        self,
        provider: str,
        operation: Operation,
        model: str,
        approved_models: Collection[str],
        *,
        cloud: bool,
        streaming: bool,
    ) -> None:
        self.enabled = _ACTIVE.get()
        self._span: Span | None = None
        self._first_token: float | None = None
        self._input_tokens: int | None = None
        self._output_tokens: int | None = None
        self._generation_ns: int | None = None
        self._error_type: str | None = None
        self._approved_models = approved_models
        self._attributes: dict[str, str | bool] = {}

        if self.enabled:
            self._started = monotonic()
            self._streaming = streaming
            request_model = _model(model, approved_models) or "other"
            self._attributes = {
                "gen_ai.provider.name": _PROVIDERS.get(provider, "other"),
                "gen_ai.operation.name": operation,
                "gen_ai.request.model": request_model,
                "ldk.inference.route": "cloud" if cloud else "local",
                "ldk.inference.stream": streaming,
            }
            # Never make this span current across a stream yield. The stream consumer
            # can run unrelated work between pulls, or close the generator in another task.
            self._span = _TRACER.start_span(
                f"{operation} {request_model}", kind=SpanKind.CLIENT, attributes=self._attributes
            )

    def __enter__(self) -> InferenceObservation:
        return self

    def __exit__(self, exc_type: object, exc: BaseException | None, traceback: object) -> None:
        if self._span is None:
            return
        outcome = "success"
        if isinstance(exc, (CancelledError, GeneratorExit)):
            outcome = "cancelled"
        elif self._error_type == "timeout" or isinstance(exc, TimeoutError):
            outcome = "timeout"
        elif self._error_type == "incomplete":
            outcome = "incomplete"
        elif exc is not None:
            outcome = "error"
        if outcome != "success":
            error_type = self._error_type or (
                exc.code.value if isinstance(exc, ServiceError) and outcome == "error" else outcome
            )
            self._attributes["error.type"] = error_type
            self._span.set_attribute("error.type", error_type)
            self._span.set_status(StatusCode.ERROR)
        self._attributes["ldk.inference.outcome"] = outcome
        self._span.set_attribute("ldk.inference.outcome", outcome)

        with self.active():
            _DURATION.record(monotonic() - self._started, self._attributes)
            if self._first_token is not None:
                _FIRST_TOKEN.record(self._first_token, self._attributes)
            self._record_tokens("input", self._input_tokens)
            self._record_tokens("output", self._output_tokens)
            if self._output_tokens is not None and self._generation_ns:
                _THROUGHPUT.record(
                    self._output_tokens * 1e9 / self._generation_ns, self._attributes
                )
        self._span.end()

    @contextmanager
    def active(self) -> Iterator[None]:
        """Attach this span around provider work, with exception capture disabled."""
        if self._span is None:
            yield
            return
        with trace.use_span(self._span, record_exception=False, set_status_on_exception=False):
            yield

    def first_token(self) -> None:
        """Record when the first nonempty streamed text arrived."""
        if self._span is not None and self._streaming and self._first_token is None:
            self._first_token = monotonic() - self._started

    def response(self, model: object) -> None:
        """Attach a response model only within the same bounded identifier policy."""
        if self._span is not None and (value := _model(model, self._approved_models)) is not None:
            self._span.set_attribute("gen_ai.response.model", value)

    def usage(
        self, *, input_tokens: object, output_tokens: object = None, generation_ns: object = None
    ) -> None:
        """Accept provider-reported counts and a native output-generation duration."""
        if self._span is not None:
            self._input_tokens = _count(input_tokens)
            self._output_tokens = _count(output_tokens)
            self._generation_ns = _count(generation_ns)

    def failure(self, error_type: Literal["timeout", "incomplete"]) -> None:
        """Mark a known failure without inspecting exception messages."""
        self._error_type = error_type

    def _record_tokens(self, direction: Literal["input", "output"], count: int | None) -> None:
        if count is not None and self._span is not None:
            _USAGE.record(count, {**self._attributes, "gen_ai.token.type": direction})
            self._span.set_attribute(f"gen_ai.usage.{direction}_tokens", count)
