"""Tests use in-memory providers or a deliberately unavailable exporter."""

from __future__ import annotations

import asyncio
import json
import subprocess
import sys

import httpx
import pytest
from fastapi import FastAPI
from opentelemetry.sdk._logs import LoggerProvider
from opentelemetry.sdk._logs.export import InMemoryLogRecordExporter, SimpleLogRecordProcessor
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.export import InMemoryMetricReader
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

from ldk_core.observability import http, telemetry

TRACE_ID = "abc12300000000000000000000000001"
REMOTE_SPAN = "abc1230000000001"
TRACE_PARENT = f"00-{TRACE_ID}-{REMOTE_SPAN}-01"


def test_opt_in_and_duplicate_startup(monkeypatch):
    calls = []

    def install(service, endpoint):
        calls.append((service, endpoint))
        return None

    monkeypatch.setattr(telemetry, "_initialized", False)
    monkeypatch.setattr(telemetry, "_event_logger", None)
    monkeypatch.setattr(telemetry, "_install_providers", install)
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://otel-collector:4317")
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_PROTOCOL", "grpc")
    monkeypatch.delenv("OTEL_SDK_DISABLED", raising=False)
    assert not telemetry.initialize_telemetry("disabled")
    monkeypatch.setenv("OTEL_SDK_DISABLED", "true")
    assert not telemetry.initialize_telemetry("disabled")
    monkeypatch.setenv("OTEL_SDK_DISABLED", "false")
    assert telemetry.initialize_telemetry("core-api")
    assert telemetry.initialize_telemetry("duplicate")
    assert calls == [("core-api", "http://otel-collector:4317")]


@pytest.mark.parametrize(
    "value",
    [
        "",
        "https://collector.example.org:4317",
        "http://otel-collector:4318",
        "http://otel-collector.example.org:4317",
        "http://127.0.0.1@collector.example.org:4317",
        "http://user:secret@otel-collector:4317",
        "http://otel-collector:4317?token=secret",
        "dns:///otel-collector:4317",
        "http://10.0.0.1:4317",
        "http://localhost:4317",
        "http://otel-collector:4317#",
    ],
)
def test_sovereign_transport_fails_closed(monkeypatch, value):
    monkeypatch.setattr(telemetry, "_initialized", False)
    monkeypatch.setenv("OTEL_SDK_DISABLED", "false")
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", value)

    def forbidden(*_):
        pytest.fail("unapproved transport initialized")

    monkeypatch.setattr(telemetry, "_install_providers", forbidden)
    assert not telemetry.initialize_telemetry("core-api", sovereign=True)


def test_internal_and_explicit_tls_endpoints():
    assert telemetry._endpoint("http://127.0.0.1:4317", True) == "http://127.0.0.1:4317"
    assert telemetry._endpoint("http://[::1]:4317/", True) == "http://[::1]:4317"
    external = "https://telemetry.example.org:4317"
    assert telemetry._endpoint(external, False) == external
    with pytest.raises(ValueError, match="disallowed"):
        telemetry._endpoint(external.replace("https", "http"), False)


def test_resource_attributes_accept_only_operational_fields():
    attrs = telemetry._resource_attributes(
        "core-api",
        {
            "OTEL_RESOURCE_ATTRIBUTES": (
                "service.namespace=ldk,deployment.environment.name=test,service.version=v3,"
                "user.id=private,api.key=secret,service.instance.id=supplied"
            )
        },
    )
    instance_id = attrs.pop("service.instance.id")
    assert instance_id != "supplied"
    assert attrs == {
        "service.name": "core-api",
        "service.namespace": "ldk",
        "deployment.environment.name": "test",
        "service.version": "v3",
    }


def test_safe_http_tracing_metric_and_log_export(monkeypatch):
    spans = InMemorySpanExporter()
    tracer_provider = TracerProvider()
    tracer_provider.add_span_processor(SimpleSpanProcessor(spans))
    reader = InMemoryMetricReader()
    meter_provider = MeterProvider(metric_readers=[reader])
    logs = InMemoryLogRecordExporter()
    logger_provider = LoggerProvider()
    logger_provider.add_log_record_processor(SimpleLogRecordProcessor(logs))
    monkeypatch.setattr(telemetry, "_initialized", True)
    monkeypatch.setattr(http, "_tracer", tracer_provider.get_tracer("test"))
    monkeypatch.setattr(
        http,
        "_duration",
        meter_provider.get_meter("test").create_histogram("http.server.request.duration", unit="s"),
    )
    monkeypatch.setattr(telemetry, "_event_logger", logger_provider.get_logger("test"))

    app = FastAPI(telemetry={"tracing": False, "metrics": False, "logs": False})
    app.add_middleware(http.HttpTelemetryMiddleware)

    @app.get("/documents/{identifier}")
    async def document(identifier):
        return telemetry.trace_headers()

    async def run():
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            return await client.get(
                "/documents/PRIVATE-ID?key=SECRET",
                headers={
                    "traceparent": TRACE_PARENT,
                    "tracestate": "vendor=PRIVATE-TRACE-STATE",
                    "authorization": "Bearer PRIVATE-TOKEN",
                    "cookie": "private_cookie=SECRET",
                },
            )

    response = asyncio.run(run())
    assert response.status_code == 200
    (span,) = spans.get_finished_spans()
    assert span.parent is not None
    assert span.parent.trace_id == int(TRACE_ID, 16)
    assert span.parent.span_id == int(REMOTE_SPAN, 16)
    assert span.context is not None
    assert response.json() == {"traceparent": f"00-{TRACE_ID}-{span.context.span_id:016x}-01"}
    assert span.name == "GET /documents/{identifier}"
    assert dict(span.attributes) == {
        "http.request.method": "GET",
        "http.route": "/documents/{identifier}",
        "http.response.status_code": 200,
        "ldk.outcome": "success",
    }

    data = reader.get_metrics_data()
    metrics = data.resource_metrics[0].scope_metrics[0].metrics
    assert metrics[0].name == "http.server.request.duration"
    (point,) = metrics[0].data.data_points
    assert point.count == 1
    assert point.attributes == span.attributes
    (record,) = logs.get_finished_logs()
    assert record.log_record.trace_id == int(TRACE_ID, 16)
    assert record.log_record.span_id == span.context.span_id
    assert record.log_record.body == "HTTP request"
    assert record.log_record.attributes == span.attributes

    exported = json.dumps([dict(span.attributes), dict(point.attributes), str(record)])
    assert "PRIVATE" not in exported
    assert "SECRET" not in exported


def test_collector_unavailability_preserves_http_success(monkeypatch):
    monkeypatch.setenv("OTEL_SDK_DISABLED", "false")
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://127.0.0.1:1")
    monkeypatch.setenv("OTEL_METRIC_EXPORT_INTERVAL", "60000")
    monkeypatch.setenv("OTEL_TRACES_SAMPLER", "always_on")
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_PROTOCOL", "grpc")
    monkeypatch.setenv("PYTHONPATH", "services/core/src")
    code = """
from fastapi import FastAPI
from fastapi.testclient import TestClient
from opentelemetry import trace
from ldk_core.observability.http import HttpTelemetryMiddleware
from ldk_core.observability.telemetry import initialize_telemetry
assert initialize_telemetry("test")
app = FastAPI(telemetry={"tracing": False, "metrics": False, "logs": False})
app.add_middleware(HttpTelemetryMiddleware)
@app.get("/health")
def health():
    return {"status": "ok"}
assert TestClient(app).get("/health").json() == {"status": "ok"}
assert trace.get_tracer_provider().force_flush(timeout_millis=3000)
print("ok")
"""
    result = subprocess.run(
        [sys.executable, "-c", code], capture_output=True, text=True, timeout=15
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "ok"
