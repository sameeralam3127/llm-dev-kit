#!/usr/bin/env python3
"""Exercise the live token-exchange limit and the provisioned Grafana panel.

Run on a disposable stack to avoid consuming another client's rate window.
The requests use an invalid credential and write no app data.
"""

import base64
import json
import os
import time
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

METRIC = "ldk_rate_limit_rejections_total"
PANEL_UID = "ldk-security"
DATASOURCE_UID = "ldk-prometheus"


class DirectRequests(HTTPRedirectHandler):
    """Keep the Grafana login on the explicitly configured origin."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def origin(name, fallback):
    url = urlsplit(os.environ.get(name, fallback))
    if (
        url.scheme not in {"http", "https"}
        or url.hostname not in {"localhost", "127.0.0.1", "::1"}
        or url.username
        or url.password
        or url.path not in {"", "/"}
        or url.query
        or url.fragment
    ):
        raise SystemExit(f"{name} must be a loopback HTTP origin")
    return url.geturl().rstrip("/")


def main():
    app = origin("OBSERVABILITY_TEST_APP", "http://127.0.0.1:3000")
    grafana = origin("GRAFANA_URL", "http://127.0.0.1:3001")
    password = os.environ.get("GRAFANA_ADMIN_PASSWORD")
    if not password:
        raise SystemExit("Set GRAFANA_ADMIN_PASSWORD for the disposable Grafana instance")
    basic = base64.b64encode(f"admin:{password}".encode()).decode()
    client = build_opener(ProxyHandler({}), DirectRequests())

    def grafana_get(path):
        request = Request(  # noqa: S310 - origin() enforces loopback HTTP(S).
            f"{grafana}{path}", headers={"Authorization": f"Basic {basic}"}
        )
        with client.open(request, timeout=5) as response:
            return json.load(response)

    def query(expression):
        payload = grafana_get(
            f"/api/datasources/proxy/uid/{DATASOURCE_UID}/api/v1/query?"
            + urlencode({"query": expression})
        )
        if payload.get("status") != "success":
            raise SystemExit("Grafana could not query Prometheus")
        return [float(row["value"][1]) for row in payload["data"]["result"]]

    def health():
        with client.open(f"{app}/api/health", timeout=5) as response:
            if response.status != 200 or json.load(response).get("status") != "ok":
                raise SystemExit("Application health check failed")

    def reject():
        for _ in range(65):
            request = Request(  # noqa: S310 - origin() enforces loopback HTTP(S).
                f"{app}/api/identity/token", data=b"", method="POST"
            )
            try:
                with client.open(request, timeout=5) as response:
                    raise SystemExit(
                        f"Invalid credentials unexpectedly returned HTTP {response.status}"
                    )
            except HTTPError as response:
                if response.code == 401:
                    continue
                if response.code == 429:
                    try:
                        retry_after = int(response.headers.get("Retry-After", ""))
                    except ValueError:
                        retry_after = 0
                    if 1 <= retry_after <= 60:
                        return
                    raise SystemExit("HTTP 429 did not include the expected Retry-After") from None
                raise SystemExit(f"Token exchange returned HTTP {response.code}") from None
        raise SystemExit("Rate window did not return HTTP 429")

    def wait_for(predicate, message):
        deadline = time.monotonic() + 90
        while time.monotonic() < deadline:
            if predicate():
                return
            time.sleep(2)
        raise SystemExit(message)

    dashboard = grafana_get(f"/api/dashboards/uid/{PANEL_UID}")["dashboard"]
    match = next(
        (
            target["expr"]
            for panel in dashboard["panels"]
            for target in panel.get("targets", [])
            if METRIC in target.get("expr", "")
        ),
        None,
    )
    if match is None:
        raise SystemExit("The provisioned security dashboard is missing its limiter panel")
    panel_query = match.replace("$__rate_interval", "2m")
    counter = f'sum({METRIC}{{ldk_rate_limit_scope="token-exchange"}}) or vector(0)'

    health()
    before = query(counter)[0]
    reject()
    wait_for(lambda: query(counter)[0] > before, "Prometheus did not record the HTTP 429")
    # Prime a real baseline sample before checking rate(), which needs at least two.
    before = query(counter)[0]
    for _ in range(4):
        reject()
    wait_for(
        lambda: query(counter)[0] >= before + 4,
        "Prometheus did not record the full rejection burst",
    )
    wait_for(
        lambda: any(value > 0 for value in query(panel_query)),
        "Grafana panel query returned no positive rate",
    )
    health()
    print(
        "Application health 200, limiter 429 with Retry-After. "
        "Prometheus counter increased and the Grafana panel rate was positive."
    )


if __name__ == "__main__":
    main()
