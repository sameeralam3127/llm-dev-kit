#!/usr/bin/env python3
"""Send OTLP through the running profile and verify the provisioned backends."""

import base64
import json
import os
import secrets
import shutil
import subprocess
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import ProxyHandler, Request, build_opener

ROOT = Path(__file__).resolve().parents[1]
SERVICE = "ldk-observability-smoke"
OPENER = build_opener(ProxyHandler({}))


def _send(signal: str, payload: dict) -> None:
    # Execute inside the network so the profile requires no host OTLP port.
    docker = shutil.which("docker")
    if docker is None:
        raise RuntimeError("Docker Compose is required to run the profile smoke test.")
    result = subprocess.run(  # noqa: S603
        [
            docker,
            "compose",
            "exec",
            "-T",
            "grafana",
            "curl",
            "--noproxy",
            "*",
            "--silent",
            "--show-error",
            "--fail",
            "--max-time",
            "5",
            "--header",
            "Content-Type: application/json",
            "--data-binary",
            "@-",
            f"http://otel-collector:4318/v1/{signal}",
        ],
        input=json.dumps(payload),
        text=True,
        capture_output=True,
        cwd=ROOT,
        timeout=15,
        check=False,
    )
    if result.returncode:
        raise RuntimeError(f"Could not send {signal} to Collector: {result.stderr.strip()}")
    if json.loads(result.stdout).get("partialSuccess", {}).get("errorMessage"):
        raise RuntimeError(f"Collector only partially accepted {signal}")


def _grafana(path: str, **params: str) -> dict:
    password = os.environ.get("GRAFANA_ADMIN_PASSWORD")
    if not password:
        raise RuntimeError("Export GRAFANA_ADMIN_PASSWORD for the running Grafana instance.")
    port = int(os.environ.get("GRAFANA_PORT", "3001"))
    token = base64.b64encode(f"admin:{password}".encode()).decode()
    query = f"?{urlencode(params)}" if params else ""
    request = Request(
        f"http://127.0.0.1:{port}{path}{query}",
        headers={"Authorization": f"Basic {token}", "Accept": "application/json"},
    )
    with OPENER.open(request, timeout=5) as response:
        return json.load(response)


def _query(data_source: str, path: str, **params: str) -> dict:
    return _grafana(f"/api/datasources/proxy/uid/ldk-{data_source}{path}", **params)


def _attr(key: str, value: str) -> dict:
    return {"key": key, "value": {"stringValue": value}}


def _resource(service: str, instance: str, private: str) -> dict:
    return {
        "attributes": [
            _attr("service.name", service),
            _attr("service.instance.id", instance),
            _attr("enduser.id", private),
        ],
    }


def _emit(trace: str, start: int, private: str) -> None:
    span_id = secrets.token_hex(8)
    resource = _resource(SERVICE, trace, private)
    span = {
        "traceId": trace,
        "spanId": span_id,
        "name": "ldk.smoke.request",
        "kind": 3,
        "traceState": f"private={private}",
        "startTimeUnixNano": str(start),
        "endTimeUnixNano": str(start + 1_000_000),
        "status": {"code": 2, "message": private},
        "attributes": [_attr("http.route", "/smoke"), _attr("url.full", private)],
        "events": [{"name": private, "timeUnixNano": str(start)}],
    }
    peer = {
        "traceId": trace,
        "spanId": secrets.token_hex(8),
        "parentSpanId": span_id,
        "name": "ldk.smoke.peer",
        "kind": 2,
        "startTimeUnixNano": str(start),
        "endTimeUnixNano": str(start + 1_000_000),
    }
    _send(
        "traces",
        {
            "resourceSpans": [
                {"resource": resource, "scopeSpans": [{"spans": [span]}]},
                {
                    "resource": _resource(f"{SERVICE}-peer", trace, private),
                    "scopeSpans": [{"spans": [peer]}],
                },
            ]
        },
    )
    log = {
        "timeUnixNano": str(start),
        "traceId": trace,
        "spanId": span_id,
        "severityNumber": 17,
        "severityText": "ERROR",
        "body": {"stringValue": private},
        "attributes": [_attr("http.route", "/smoke"), _attr("exception.message", private)],
    }
    _send("logs", {"resourceLogs": [{"resource": resource, "scopeLogs": [{"logRecords": [log]}]}]})
    data_point = {
        "startTimeUnixNano": str(start - 1_000_000_000),
        "timeUnixNano": str(start),
        "count": "1",
        "sum": 17,
        "explicitBounds": [10, 20],
        "bucketCounts": ["0", "1", "0"],
        "attributes": [_attr("http.route", "/smoke"), _attr("user.id", private)],
        "exemplars": [
            {
                "timeUnixNano": str(start),
                "asDouble": 17,
                "traceId": trace,
                "spanId": span_id,
                "filteredAttributes": [_attr("user.id", private)],
            }
        ],
    }
    metric = {
        "name": "ldk.smoke.throughput",
        "unit": "{token}/s",
        "histogram": {"aggregationTemporality": 2, "dataPoints": [data_point]},
    }
    _send(
        "metrics",
        {"resourceMetrics": [{"resource": resource, "scopeMetrics": [{"metrics": [metric]}]}]},
    )


def _verify_delivery(trace: str, start: int, private: str) -> None:
    sample = f'{{service_name="{SERVICE}", instance="{trace}"}}'
    query = f"ldk_smoke_throughput_per_second_count{sample}"
    logql = f'{{service_name="{SERVICE}"}} | trace_id="{trace}"'
    graph = f'traces_service_graph_request_total{{client="{SERVICE}", server="{SERVICE}-peer"}}'
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        try:
            prometheus = _query("prometheus", "/api/v1/query", query=query)
            dependencies = _query("prometheus", "/api/v1/query", query=graph)
            tempo = _query("tempo", f"/api/traces/{trace}")
            loki = _query("loki", "/loki/api/v1/query_range", query=logql, start=str(start - 1000))
        except HTTPError as error:
            if error.code not in {404, 502, 503}:
                raise
        else:
            series = prometheus.get("data", {}).get("result", [])
            edges = dependencies.get("data", {}).get("result", [])
            logs = loki.get("data", {}).get("result", [])
            trace_json = json.dumps(tempo)
            if series and edges and logs and "ldk.smoke.peer" in trace_json:
                assert series[0]["value"][1] == "1", "Wrong histogram count"
                assert float(edges[0]["value"][1]) >= 1, "Missing service dependency calls"
                assert '"parentSpanId"' in trace_json, "Trace parent missing"
                assert '"key": "http.route"' in trace_json, "Approved span attribute missing"
                assert "LDK event" in json.dumps(logs), "Log body was not sanitized"
                assert private not in json.dumps([prometheus, tempo, loki]), "Redaction failed"
                exemplars = _query(
                    "prometheus",
                    "/api/v1/query_exemplars",
                    query=f"ldk_smoke_throughput_per_second_bucket{sample}",
                    start=str(start / 1e9 - 1),
                    end=str(time.time()),
                )
                assert trace in json.dumps(exemplars), "Metric exemplar is missing its trace ID"
                assert private not in json.dumps(exemplars), "Exemplar redaction failed"
                return
        time.sleep(2)
    raise RuntimeError("Timed out waiting for correlated traces, metrics, logs or service graph.")


def _verify_dashboards() -> int:
    tempo = _grafana("/api/datasources/uid/ldk-tempo")["jsonData"]
    loki = _grafana("/api/datasources/uid/ldk-loki")["jsonData"]
    assert tempo["tracesToLogsV2"]["query"] == '{${__tags}} | trace_id="${__trace.traceId}"'
    assert loki["derivedFields"][0]["url"] == "${__value.raw}"
    directory = ROOT / "deploy" / "observability" / "grafana" / "dashboards"
    count = 0
    for path in sorted(directory.glob("*.json")):
        uid = json.loads(path.read_text())["uid"]
        dashboard = _grafana(f"/api/dashboards/uid/{uid}")["dashboard"]
        for panel in dashboard["panels"]:
            for target in panel["targets"]:
                source = target["datasource"]["type"]
                if source == "prometheus":
                    query = target["expr"].replace("$__rate_interval", "1m")
                    _query(source, "/api/v1/format_query", query=query)
                elif source == "tempo":
                    _query(source, "/api/search", q=target["query"], limit="1")
                elif source == "loki":
                    _query(source, "/loki/api/v1/query_range", query=target["expr"], limit="1")
                count += 1
    return count


def main() -> None:
    """Check all three signal paths and run every provisioned dashboard query."""
    trace = secrets.token_hex(16)
    private = f"private-probe-{secrets.token_hex(8)}"
    start = time.time_ns()
    _emit(trace, start, private)
    _verify_delivery(trace, start, private)
    print("Prometheus, Tempo and Loki received correlated telemetry with sensitive fields removed.")
    count = _verify_dashboards()
    print(f"Grafana provisioned all dashboards and their {count} queries were accepted.")


if __name__ == "__main__":
    main()
