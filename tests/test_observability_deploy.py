"""Static checks for network isolation, OTLP pipelines, and provisioning."""

import json
from pathlib import Path
from urllib.parse import urlsplit

import yaml

ROOT = Path(__file__).resolve().parents[1]
DEPLOY = ROOT / "deploy" / "observability"
BACKENDS = {"otel-collector", "prometheus", "tempo", "loki", "grafana"}


def test_observability_services_are_optional_and_private() -> None:
    compose = yaml.safe_load((ROOT / "docker-compose.yml").read_text())
    services = compose["services"]
    assert compose["networks"]["observability"]["internal"] is True
    assert {
        name for name, svc in services.items() if "observability" in svc.get("profiles", [])
    } == (BACKENDS)
    for name in BACKENDS:
        service = services[name]
        assert service["healthcheck"]["test"]
        assert service["mem_limit"] and service["cpus"]
        assert service["environment"]["NO_PROXY"] == "*"
        if name != "grafana":
            assert "ports" not in service
            assert service["networks"] == ["observability"]
    assert all(
        not (set(service.get("depends_on", [])) & BACKENDS)
        for name, service in services.items()
        if name not in BACKENDS
    )
    assert services["web"]["environment"]["OTEL_SDK_DISABLED"] == "${OTEL_SDK_DISABLED:-true}"
    assert services["grafana"]["environment"]["GF_AUTH_ANONYMOUS_ENABLED"] == "false"


def test_local_dev_overlay_exposes_only_loopback() -> None:
    overlay = yaml.safe_load((DEPLOY / "compose.local.yml").read_text())
    assert overlay["services"]["otel-collector"]["ports"] == [
        "127.0.0.1:4317:4317",
        "127.0.0.1:4318:4318",
        "127.0.0.1:13133:13133",
    ]
    assert all(
        "ports" not in svc for name, svc in overlay["services"].items() if name != "otel-collector"
    )


def test_collector_prioritizes_bounded_private_delivery() -> None:
    collector = yaml.safe_load((DEPLOY / "collector.yml").read_text())
    assert set(collector["service"]["pipelines"]) == {"traces", "metrics", "logs"}
    assert collector["processors"]["transform/privacy"]["error_mode"] == "propagate"
    for pipeline in collector["service"]["pipelines"].values():
        assert pipeline["receivers"] == ["otlp"]
        assert pipeline["processors"] == ["memory_limiter", "transform/privacy", "batch"]
        assert len(pipeline["exporters"]) == 1
        exporter = collector["exporters"][pipeline["exporters"][0]]
        assert urlsplit(exporter["endpoint"]).hostname in BACKENDS
        assert 0 < exporter["sending_queue"]["queue_size"] <= 128
        assert exporter["retry_on_failure"]["max_elapsed_time"] == "20s"


def test_dashboards_use_provisioned_data_sources() -> None:
    grafana = DEPLOY / "grafana"
    definitions = yaml.safe_load(
        (grafana / "provisioning" / "datasources" / "ldk.yml").read_text()
    )["datasources"]
    data_sources = {source["uid"]: source["type"] for source in definitions}
    assert data_sources == {
        "ldk-prometheus": "prometheus",
        "ldk-tempo": "tempo",
        "ldk-loki": "loki",
    }
    dashboards = [json.loads(file.read_text()) for file in (grafana / "dashboards").glob("*.json")]
    assert {dashboard["uid"] for dashboard in dashboards} == {
        "ldk-platform",
        "ldk-inference",
        "ldk-rag",
        "ldk-ingestion",
        "ldk-security",
        "ldk-tracing",
    }
    for dashboard in dashboards:
        assert dashboard["panels"]
        assert len({panel["id"] for panel in dashboard["panels"]}) == len(dashboard["panels"])
        for panel in dashboard["panels"]:
            for target in panel["targets"]:
                source = target["datasource"]
                assert data_sources[source["uid"]] == source["type"]
                assert target.get("expr") or target.get("query")
