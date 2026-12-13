#!/usr/bin/env python3
"""Verify an authenticated v3 chat reaches Tempo, Loki and Prometheus."""

import json
import os
import time
from urllib.parse import urlsplit
from uuid import uuid4

import httpx

APP = os.environ.get("OBSERVABILITY_TEST_APP", "http://127.0.0.1:3000")
GRAFANA = os.environ.get("GRAFANA_URL", "http://127.0.0.1:3001")
SERVICES = {"web", "core-api", "model-gateway"}
INFERENCE_COUNT = "gen_ai_client_operation_duration_seconds_count"
STREAMING_INFERENCE = INFERENCE_COUNT + '{ldk_inference_stream="true"}'


def loopback(url):
    parts = urlsplit(url)
    return (
        parts.scheme in {"http", "https"}
        and parts.hostname in {"127.0.0.1", "::1", "localhost"}
        and not (parts.username or parts.password or parts.query or parts.fragment)
        and parts.path in {"", "/"}
    )


def service_names(trace):
    return {
        attribute["value"]["stringValue"]
        for batch in trace.get("batches", trace.get("resourceSpans", []))
        for attribute in batch.get("resource", {}).get("attributes", [])
        if attribute["key"] == "service.name"
    }


def check_chat(app, trace_id, marker):
    csrf = app.get("/api/auth/csrf").raise_for_status().json()["csrfToken"]
    response = app.post(
        "/api/auth/callback/credentials",
        data={
            "csrfToken": csrf,
            "email": os.environ.get("OBSERVABILITY_TEST_EMAIL", "demo@example.com"),
            "password": os.environ["OBSERVABILITY_TEST_PASSWORD"],
            "callbackUrl": APP,
        },
    )
    if response.status_code not in {200, 302, 303}:
        raise SystemExit(f"Sign-in failed with HTTP {response.status_code}")
    if not app.get("/api/auth/session").raise_for_status().json().get("user"):
        raise SystemExit("No authenticated test session")
    chat = app.post("/api/chats", json={}).raise_for_status().json()["data"]["id"]
    try:
        response = app.post(
            "/api/chat",
            json={
                "chatId": chat,
                "intent": "send",
                "content": f"Explain the test phrase. {marker}",
            },
            headers={"traceparent": f"00-{trace_id}-{uuid4().hex[:16]}-01"},
            timeout=120,
        ).raise_for_status()
        frames = [
            json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")
        ]
        if not frames or not any(frame["type"] == "delta" for frame in frames):
            raise SystemExit("No chat deltas received")
        if frames[-1]["type"] != "done" or frames[-1]["truncated"]:
            raise SystemExit("Chat stream did not finish successfully")
    finally:
        app.delete(f"/api/chats/{chat}").raise_for_status()


def check_backends(grafana, trace_id, marker):
    proxy = "/api/datasources/proxy/uid"
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        trace = grafana.get(f"{proxy}/ldk-tempo/api/traces/{trace_id}")
        if trace.status_code == 404:
            time.sleep(2)
            continue
        trace.raise_for_status()
        if marker in trace.text:
            raise SystemExit("Private test marker was exported in a trace")
        logs = grafana.get(
            f"{proxy}/ldk-loki/loki/api/v1/query_range",
            params={"query": f'{{service_name="core-api"}} | trace_id = "{trace_id}"', "limit": 20},
        ).raise_for_status()
        if marker in logs.text:
            raise SystemExit("Private test marker was exported in a log")
        metrics = (
            grafana.get(
                f"{proxy}/ldk-prometheus/api/v1/query",
                params={"query": STREAMING_INFERENCE},
            )
            .raise_for_status()
            .json()
        )
        rag = (
            grafana.get(
                f"{proxy}/ldk-prometheus/api/v1/query",
                params={"query": 'ldk_rag_stage_duration_seconds_count{ldk_rag_stage="retrieval"}'},
            )
            .raise_for_status()
            .json()
        )
        if (
            service_names(trace.json()) >= SERVICES
            and logs.json()["data"]["result"]
            and all(
                any(float(row["value"][1]) > 0 for row in payload["data"]["result"])
                for payload in (metrics, rag)
            )
        ):
            print(
                f"Trace {trace_id} spans web, core-api and model-gateway. "
                "Loki correlated the trace and Prometheus has inference and retrieval latency."
            )
            return
        time.sleep(2)
    raise SystemExit("Timed out waiting for all three services, the correlated log and the metrics")


def main():
    if not all(loopback(url) for url in (APP, GRAFANA)):
        raise SystemExit("Use loopback URLs for the disposable application and Grafana")
    for name in ("OBSERVABILITY_TEST_PASSWORD", "GRAFANA_ADMIN_PASSWORD"):
        if not os.environ.get(name):
            raise SystemExit(f"Set {name} for the disposable test environment")
    trace_id = uuid4().hex
    marker = f"otlp-private-marker-{uuid4().hex}"
    with (
        httpx.Client(base_url=APP, trust_env=False) as app,
        httpx.Client(
            base_url=GRAFANA,
            auth=("admin", os.environ["GRAFANA_ADMIN_PASSWORD"]),
            trust_env=False,
        ) as grafana,
    ):
        check_chat(app, trace_id, marker)
        check_backends(grafana, trace_id, marker)


if __name__ == "__main__":
    main()
