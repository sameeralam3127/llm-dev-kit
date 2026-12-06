"""Opt-in tracing, metrics and content-free operational logs over OTLP/gRPC."""

from __future__ import annotations

import logging
import os
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from ipaddress import ip_address
from threading import Lock
from time import time_ns
from typing import Literal
from urllib.parse import unquote, urlsplit
from uuid import uuid4

from opentelemetry import metrics, trace
from opentelemetry._logs import Logger, LogRecord, SeverityNumber
from opentelemetry.context import Context
from opentelemetry.metrics._internal import _ProxyMeterProvider
from opentelemetry.trace import Link, Span, SpanKind, StatusCode
from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator
from opentelemetry.util.types import Attributes

_log = logging.getLogger(__name__)
_lock = Lock()
_initialized = False
_event_logger: Logger | None = None
_trace_context = TraceContextTextMapPropagator()
_tracer = trace.get_tracer("ldk_core")
_resource_keys = frozenset({"service.version", "service.namespace", "deployment.environment.name"})
_log_keys = frozenset(
    {
        "http.request.method",
        "http.route",
        "http.response.status_code",
        "ldk.operation",
        "ldk.outcome",
    }
)


def _endpoint(value: str, sovereign: bool) -> str:
    # Require an explicit conventional URL, no gRPC resolver URI, userinfo, query,
    # fragment or path. All signal exporters receive this one validated URL.
    parsed = urlsplit(value)
    host = parsed.hostname
    if (
        parsed.scheme not in {"http", "https"}
        or host is None
        or parsed.port is None
        or not parsed.port
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path not in {"", "/"}
        or parsed.query
        or parsed.fragment
        or any(c.isspace() or c in "\\?#" for c in value)
    ):
        raise ValueError("invalid OTLP endpoint")
    if sovereign and host != "otel-collector":
        try:
            is_loopback = ip_address(host).is_loopback
        except ValueError:
            is_loopback = False
        if not is_loopback:
            raise ValueError("OTLP endpoint disallowed in sovereign mode")
    if sovereign and host == "otel-collector" and parsed.port != 4317:
        raise ValueError("invalid port for the Compose Collector")
    if not sovereign and parsed.scheme != "https":
        # The local collector can still be used by deployments permitting cloud
        # inference. Remote collectors require authenticated TLS transport.
        return _endpoint(value, sovereign=True)
    return value.rstrip("/")


def _attribute_value(value: str) -> str | None:
    value = unquote(value)
    if (
        value
        and len(value) <= 128
        and all(c.isascii() and (c.isalnum() or c in "._-") for c in value)
    ):
        return value
    return None


def _resource_attributes(service: str, env: Mapping[str, str]) -> dict[str, str]:
    attrs: dict[str, str] = {}
    for pair in env.get("OTEL_RESOURCE_ATTRIBUTES", "").split(","):
        key, _, value = pair.partition("=")
        key = key.strip()
        if key in _resource_keys and (decoded := _attribute_value(value.strip())) is not None:
            attrs[key] = decoded
    attrs["service.name"] = _attribute_value(env.get("OTEL_SERVICE_NAME", "")) or service
    attrs["service.instance.id"] = str(uuid4())
    return attrs


def initialize_telemetry(service: str, *, sovereign: bool | None = None) -> bool:
    """Initialize batched providers once, when an operator enables OTLP export.

    SDK-managed background threads flush on process exit. Disabled, incomplete or
    invalid telemetry configuration never prevents the application from starting.
    """
    global _event_logger, _initialized
    with _lock:
        if _initialized:
            return True
        if os.environ.get("OTEL_SDK_DISABLED", "true").lower() != "false":
            return False
        if sovereign is None:
            sovereign = os.environ.get("SOVEREIGN_MODE", "true").lower() != "false"
        try:
            endpoint = _endpoint(os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT", ""), sovereign)
            if os.environ.get("OTEL_EXPORTER_OTLP_PROTOCOL", "grpc").lower() != "grpc":
                raise ValueError("OTLP protocol must be grpc")
            if not isinstance(trace.get_tracer_provider(), trace.ProxyTracerProvider):
                raise ValueError("unmanaged OpenTelemetry tracer provider")
            if not isinstance(metrics.get_meter_provider(), _ProxyMeterProvider):
                raise ValueError("unmanaged OpenTelemetry meter provider")
            _event_logger = _install_providers(service, endpoint)
        except Exception:  # noqa: BLE001 - optional telemetry cannot prevent startup
            # A parser or SDK exception may contain credentials from the environment.
            _log.warning("OpenTelemetry disabled: invalid configuration or unavailable SDK")
            return False
        _initialized = True
        return True


def _install_providers(service: str, endpoint: str) -> Logger:
    # Local imports keep the SDK optional for plugins and the legacy images.
    from opentelemetry.exporter.otlp.proto.grpc._log_exporter import OTLPLogExporter
    from opentelemetry.exporter.otlp.proto.grpc.metric_exporter import OTLPMetricExporter
    from opentelemetry.exporter.otlp.proto.grpc.trace_exporter import OTLPSpanExporter
    from opentelemetry.sdk._logs import LoggerProvider
    from opentelemetry.sdk._logs.export import BatchLogRecordProcessor
    from opentelemetry.sdk.metrics import MeterProvider
    from opentelemetry.sdk.metrics.export import PeriodicExportingMetricReader
    from opentelemetry.sdk.resources import Resource
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor

    resource = Resource(_resource_attributes(service, os.environ))
    insecure = endpoint.startswith("http://")
    # gRPC does not follow HTTP redirects. Bypass any ambient HTTP proxy and
    # disable server-supplied gRPC service config for the validated destination.
    # gRPC accepts integer options although SDK 1.45's annotation is str-only.
    options = (("grpc.enable_http_proxy", 0), ("grpc.service_config_disable_resolution", 1))
    trace_exporter = OTLPSpanExporter(
        endpoint=endpoint,
        insecure=insecure,
        timeout=2,
        channel_options=options,  # type: ignore[arg-type]
    )
    metric_exporter = OTLPMetricExporter(
        endpoint=endpoint,
        insecure=insecure,
        timeout=2,
        channel_options=options,  # type: ignore[arg-type]
    )
    log_exporter = OTLPLogExporter(
        endpoint=endpoint,
        insecure=insecure,
        timeout=2,
        channel_options=options,  # type: ignore[arg-type]
    )
    # SDK honors OTEL_TRACES_SAMPLER[_ARG] and OTEL_METRIC_EXPORT_INTERVAL.
    tracer_provider = TracerProvider(resource=resource)
    meter_provider = MeterProvider(
        resource=resource,
        metric_readers=[PeriodicExportingMetricReader(metric_exporter, export_timeout_millis=2000)],
    )
    logger_provider = LoggerProvider(resource=resource)
    tracer_provider.add_span_processor(BatchSpanProcessor(trace_exporter))
    logger_provider.add_log_record_processor(BatchLogRecordProcessor(log_exporter))
    trace.set_tracer_provider(tracer_provider)
    metrics.set_meter_provider(meter_provider)
    # Keep a dedicated logger. Framework/third-party logs must not automatically
    # become OTLP records merely because our providers are present.
    return logger_provider.get_logger("ldk_core")


def telemetry_enabled() -> bool:
    """Report whether this process has initialized the LDK SDK."""
    return _initialized


def extract_trace_context(traceparent: str | None) -> Context:
    """Read W3C traceparent only. Baggage and vendor trace state are opaque input."""
    return _trace_context.extract({"traceparent": traceparent} if traceparent else {}, Context())


def trace_headers(context: Context | None = None) -> dict[str, str]:
    """Serialize traceparent for a trusted internal call or queue handoff."""
    carrier: dict[str, str] = {}
    if not telemetry_enabled():
        return carrier
    _trace_context.inject(carrier, context)
    carrier.pop("tracestate", None)
    return carrier


@contextmanager
def operation(
    name: str,
    *,
    attributes: Attributes = None,
    kind: SpanKind = SpanKind.INTERNAL,
    links: Sequence[Link] = (),
) -> Iterator[Span]:
    """Measure a named operation without recording error messages or payloads."""
    if not telemetry_enabled():
        yield trace.INVALID_SPAN
        return
    with _tracer.start_as_current_span(
        name,
        kind=kind,
        attributes=attributes,
        links=links,
        record_exception=False,
        set_status_on_exception=False,
    ) as span:
        try:
            yield span
        except BaseException:
            span.set_status(StatusCode.ERROR)
            raise


def safe_event(
    body: Literal["HTTP request", "Operation failed"],
    attributes: Attributes,
    *,
    error: bool = False,
) -> None:
    """Send an explicit operational event. Application log messages stay local."""
    if _event_logger is None:
        return
    severity = SeverityNumber.ERROR if error else SeverityNumber.INFO
    _event_logger.emit(
        LogRecord(
            timestamp=time_ns(),
            body=body,
            severity_number=severity,
            severity_text=severity.name,
            attributes={
                key: value for key, value in (attributes or {}).items() if key in _log_keys
            },
        )
    )
