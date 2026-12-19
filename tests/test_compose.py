"""Only the default gateway and optional Grafana publish ports.

The gateway defaults to loopback. Authenticated Grafana binds to loopback
when its observability profile is active. The other services remain private.
"""

import re
from pathlib import Path
from typing import Any

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
COMPOSE_FILES = sorted(p for p in ROOT.glob("*compose*.y*ml") if p.is_file())
GATEWAYS = {"nginx", "edge"}

# ${VAR:-default}, ${VAR-default}, ${VAR}: resolved as if VAR were unset.
_VARIABLE = re.compile(r"\$\{(\w+)(?::?-([^}]*))?\}")


def _services(path: Path) -> dict[str, dict[str, Any]]:
    data = yaml.safe_load(path.read_text()) or {}
    services: dict[str, dict[str, Any]] = data.get("services") or {}
    return services


def _default(value: str) -> str:
    """Substitute every ${...} with its default, as Compose does when unset."""
    return _VARIABLE.sub(lambda m: m.group(2) or "", value)


def _host_ip(port: str | int | dict[str, Any]) -> str:
    """Host interface of one `ports:` entry; "" means all interfaces."""
    if isinstance(port, dict):  # long syntax
        return _default(str(port.get("host_ip", "")))
    parts = _default(str(port)).split(":")
    # "80" / "8080:80" bind every interface; "ip:8080:80" names one.
    return parts[0] if len(parts) == 3 else ""


def test_compose_files_are_found() -> None:
    assert ROOT / "docker-compose.yml" in COMPOSE_FILES


@pytest.mark.parametrize("path", COMPOSE_FILES, ids=lambda p: p.name)
def test_only_the_gateway_and_optional_grafana_publish_ports(path: Path) -> None:
    publishing = {
        name: service["ports"]
        for name, service in _services(path).items()
        if service.get("ports") and name not in (GATEWAYS | {"grafana"})
    }
    assert publishing == {}, f"{path.name}: unexpected published ports {publishing}"


@pytest.mark.parametrize("path", COMPOSE_FILES, ids=lambda p: p.name)
def test_grafana_only_publishes_on_loopback_with_observability_profile(path: Path) -> None:
    grafana = _services(path).get("grafana", {})
    if grafana.get("ports"):
        assert grafana.get("profiles") == ["observability"]
        assert all(_host_ip(port) == "127.0.0.1" for port in grafana["ports"])


@pytest.mark.parametrize("path", COMPOSE_FILES, ids=lambda p: p.name)
def test_gateway_binds_to_localhost_by_default(path: Path) -> None:
    for gateway in GATEWAYS:
        ports = _services(path).get(gateway, {}).get("ports") or []
        for port in ports:
            assert _host_ip(port) == "127.0.0.1", (
                f"{path.name}: {gateway} port {port!r} must default to 127.0.0.1"
            )


def test_the_default_stack_publishes_the_gateway() -> None:
    assert _services(ROOT / "docker-compose.yml")["nginx"].get("ports")


def test_lite_stack_is_hardened_and_isolated() -> None:
    """Every lite service is non-root, read-only, secret-backed and network-isolated."""
    lite = yaml.safe_load((ROOT / "compose.lite.yml").read_text())
    services = lite["services"]
    assert lite["networks"]["lite-internal"]["internal"] is True
    assert "lite-egress" not in lite["networks"]

    secret_env_keys = {
        "AUTH_SECRET",
        "API_KEY_PEPPER",
        "DATABASE_URL",
        "MIGRATION_DATABASE_URL",
        "MODEL_GATEWAY_TOKEN",
        "WEB_SERVICE_TOKEN",
        "CORE_API_TOKEN",
        "INGEST_WORKER_TOKEN",
        "POSTGRES_PASSWORD",
        "REDIS_PASSWORD",
        "REDIS_URL",
    }
    for name, svc in services.items():
        assert svc.get("read_only") is True, f"{name} must set read_only: true"
        assert svc.get("user") and svc["user"] not in {"root", "0", "0:0"}, (
            f"{name} must run as a non-root user"
        )
        assert "ALL" in (svc.get("cap_drop") or []), f"{name} must drop ALL capabilities"
        assert "no-new-privileges:true" in (svc.get("security_opt") or []), (
            f"{name} must set no-new-privileges:true"
        )
        logging = svc.get("logging") or {}
        options = logging.get("options") or {}
        assert logging.get("driver") == "json-file", f"{name}: no log rotation"
        assert _default(str(options.get("max-size", ""))) == "10m", name
        assert _default(str(options.get("max-file", ""))) == "3", name
        limits = ((svc.get("deploy") or {}).get("resources") or {}).get("limits") or {}
        assert limits.get("cpus"), f"{name} must set deploy.resources.limits.cpus"
        assert limits.get("memory"), f"{name} must set deploy.resources.limits.memory"
        if name != "core-migrate":
            assert svc.get("healthcheck"), f"{name} must define a healthcheck"
        env = svc.get("environment") or {}
        assert not (set(env) & secret_env_keys), (
            f"{name} must load secrets from Docker secrets, not environment"
        )
        nets = set(svc.get("networks") or [])
        assert "lite-internal" in nets
        if name == "edge":
            assert nets <= {"lite-internal", "lite-edge"}
        elif name == "model-gateway":
            assert nets == {"lite-internal"}, (
                "model-gateway must sit strictly on lite-internal "
                "unless layered with compose.cloud.yml"
            )
        else:
            assert nets == {"lite-internal"}, f"{name} must not attach to non-internal networks"


@pytest.mark.parametrize(
    "overlay_rel",
    ["compose.cloud.yml", "deploy/compose.cloud.yml"],
)
def test_cloud_overlay_only_gives_model_gateway_egress(overlay_rel: str) -> None:
    """The opt-in cloud overlay only grants egress to model-gateway and publishes no ports."""
    overlay = yaml.safe_load((ROOT / overlay_rel).read_text())
    services = overlay.get("services") or {}
    assert set(services) == {"model-gateway"}, (
        f"{overlay_rel} must only configure model-gateway, got {sorted(services)}"
    )
    gw = services["model-gateway"]
    assert not gw.get("ports"), f"{overlay_rel} must not publish ports"
    assert set(gw.get("networks") or []) == {"lite-internal", "lite-egress"}
    assert set(overlay.get("networks") or {}) == {"lite-egress"}


def test_deploy_compose_is_production_shaped() -> None:
    """deploy/compose.yml uses published images, zero bind mounts, and no default egress."""
    deploy = yaml.safe_load((ROOT / "deploy/compose.yml").read_text())
    services = deploy["services"]
    assert deploy["networks"]["lite-internal"]["internal"] is True
    assert "lite-egress" not in deploy["networks"]

    secret_env_keys = {
        "AUTH_SECRET",
        "API_KEY_PEPPER",
        "DATABASE_URL",
        "MIGRATION_DATABASE_URL",
        "MODEL_GATEWAY_TOKEN",
        "WEB_SERVICE_TOKEN",
        "CORE_API_TOKEN",
        "INGEST_WORKER_TOKEN",
        "POSTGRES_PASSWORD",
        "REDIS_PASSWORD",
        "REDIS_URL",
    }
    for name, svc in services.items():
        assert "build" not in svc, f"{name} must use a published image, not build:"
        assert svc.get("image"), f"{name} must declare image:"
        for vol in svc.get("volumes") or []:
            if isinstance(vol, dict):
                assert vol.get("type") != "bind", f"{name} must not use bind mount {vol!r}"
            else:
                src = str(vol).split(":", 1)[0]
                assert not src.startswith(("/", ".", "~")), (
                    f"{name} must not bind-mount host path {vol!r}"
                )
        assert svc.get("read_only") is True, f"{name} must set read_only: true"
        assert svc.get("user") and svc["user"] not in {"root", "0", "0:0"}, (
            f"{name} must run as a non-root user"
        )
        assert "ALL" in (svc.get("cap_drop") or []), f"{name} must drop ALL capabilities"
        assert "no-new-privileges:true" in (svc.get("security_opt") or []), (
            f"{name} must set no-new-privileges:true"
        )
        logging = svc.get("logging") or {}
        options = logging.get("options") or {}
        assert logging.get("driver") == "json-file", f"{name}: no log rotation"
        assert _default(str(options.get("max-size", ""))) == "10m", name
        assert _default(str(options.get("max-file", ""))) == "3", name
        limits = ((svc.get("deploy") or {}).get("resources") or {}).get("limits") or {}
        assert limits.get("cpus"), f"{name} must set deploy.resources.limits.cpus"
        assert limits.get("memory"), f"{name} must set deploy.resources.limits.memory"
        if name != "core-migrate":
            assert svc.get("healthcheck"), f"{name} must define a healthcheck"
        env = svc.get("environment") or {}
        assert not (set(env) & secret_env_keys), (
            f"{name} must load secrets from Docker secrets, not environment"
        )
        nets = set(svc.get("networks") or [])
        assert "lite-internal" in nets
        assert "lite-egress" not in nets
        if name == "edge":
            assert nets <= {"lite-internal", "lite-edge"}
            ports = svc.get("ports") or []
            assert ports, "edge must publish its port"
            assert all(_host_ip(p) == "127.0.0.1" for p in ports), (
                f"edge ports must default to 127.0.0.1, got {ports!r}"
            )
        else:
            assert not svc.get("ports"), f"{name} must not publish ports"
            assert nets == {"lite-internal"}, f"{name} must not attach to non-internal networks"


def test_the_default_stack_is_not_a_dev_stack() -> None:
    """No --reload and no source bind mounts outside compose.dev.yml."""
    for name, service in _services(ROOT / "docker-compose.yml").items():
        command = service.get("command") or ""
        command = command if isinstance(command, str) else " ".join(command)
        assert "--reload" not in command, f"{name} runs with --reload"
        mounts = [v for v in service.get("volumes") or [] if isinstance(v, str)]
        sources = [m for m in mounts if m.startswith("./services/")]
        assert sources == [], f"{name} bind-mounts source: {sources}"


def test_the_dev_overlay_is_opt_in() -> None:
    # An override file would be applied by every plain `docker compose up`.
    assert not (ROOT / "docker-compose.override.yml").exists()
    assert (ROOT / "compose.dev.yml").exists()


@pytest.mark.parametrize(
    ("entry", "host_ip"),
    [
        ("${GATEWAY_BIND:-127.0.0.1}:8080:80", "127.0.0.1"),
        ("${GATEWAY_BIND}:8080:80", ""),
        ("8080:80", ""),
        ("127.0.0.1:6379:6379", "127.0.0.1"),
        (80, ""),
        ({"target": 80, "published": 8080, "host_ip": "0.0.0.0"}, "0.0.0.0"),
        ({"target": 80, "published": 8080}, ""),
    ],
)
def test_host_ip_parsing(entry: str | int | dict[str, Any], host_ip: str) -> None:
    assert _host_ip(entry) == host_ip


def test_chroma_persists_to_its_volume() -> None:
    """Chroma 1.x writes its index to /data; a volume mounted elsewhere leaves
    the index in the container, lost on recreation and missing from backups."""
    chroma = _services(ROOT / "docker-compose.yml")["chroma"]
    assert chroma["image"].startswith("chromadb/chroma:1.")
    assert "chroma_data:/data" in chroma["volumes"]


def test_every_service_rotates_its_logs() -> None:
    """Docker's default json-file driver keeps logs forever and fills the disk
    of a long-running host (#44). Every service, profile ones included, uses
    the shared x-logging anchor; a new service without it fails here."""
    services = _services(ROOT / "docker-compose.yml")
    assert services
    for name, service in services.items():
        logging = service.get("logging") or {}
        options = logging.get("options") or {}
        assert logging.get("driver") == "json-file", f"{name}: no log rotation"
        assert _default(str(options.get("max-size", ""))) == "10m", name
        assert _default(str(options.get("max-file", ""))) == "3", name


def test_web_waits_for_its_schema_step() -> None:
    """Migrations run once, in web-migrate, before web: never at web start, so
    replicas never race on the schema and a refused migration stops the stack."""
    services = _services(ROOT / "docker-compose.yml")
    migrate, web = services["web-migrate"], services["web"]
    assert migrate["command"] == ["node", "prisma/migrate.mjs"]
    assert migrate["build"] == web["build"]
    assert migrate["environment"]["DATABASE_URL"] == web["environment"]["DATABASE_URL"]
    assert "web_data:/data" in migrate["volumes"]
    assert migrate["restart"] == "no"
    assert web["depends_on"]["web-migrate"]["condition"] == "service_completed_successfully"
    # The image's own command only serves.
    dockerfile = (ROOT / "web/Dockerfile").read_text()
    assert 'CMD ["node", "server.js"]' in dockerfile
    assert "db push" not in dockerfile.split("FROM base AS runtime")[1].split("CMD")[-1]


def test_sovereign_mode_defaults_to_true() -> None:
    """Every app/model service defaults SOVEREIGN_MODE to true in both stacks."""
    expected = {
        "docker-compose.yml": ("web", "llm-service", "rag-service"),
        "compose.lite.yml": ("model-gateway", "core-api", "ingest-worker", "web"),
    }
    for filename, service_names in expected.items():
        services = _services(ROOT / filename)
        for name in service_names:
            raw = str((services[name].get("environment") or {}).get("SOVEREIGN_MODE", ""))
            assert _default(raw) == "true", (
                f"{filename}: {name} must default SOVEREIGN_MODE to true (got {raw!r})"
            )


def test_mcp_service_otel_name() -> None:
    """mcp must report its own OTEL_SERVICE_NAME rather than rag-service."""
    mcp = _services(ROOT / "docker-compose.yml")["mcp"]
    assert mcp["environment"]["OTEL_SERVICE_NAME"] == "mcp-service"
