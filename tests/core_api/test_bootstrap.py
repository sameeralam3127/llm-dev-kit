"""Tests for ``core_api.bootstrap`` (Docker secrets and least-privilege DB setup)."""

from __future__ import annotations

from urllib.parse import quote, urlsplit, urlunsplit

import psycopg
import pytest

from core_api.bootstrap import _read_secret, bootstrap


def _as_role(base_url: str, role: str, password: str, *, query: str = "") -> str:
    parts = urlsplit(base_url)
    host = parts.netloc.rpartition("@")[2]
    return urlunsplit(parts._replace(netloc=f"{role}:{quote(password)}@{host}", query=query))


def test_read_secret_from_dir_and_file(monkeypatch, tmp_path) -> None:
    secrets_dir = tmp_path / "secrets"
    secrets_dir.mkdir()
    (secrets_dir / "API_KEY_PEPPER").write_text("from-dir\n")
    monkeypatch.delenv("API_KEY_PEPPER", raising=False)
    monkeypatch.delenv("API_KEY_PEPPER_FILE", raising=False)
    assert _read_secret("API_KEY_PEPPER", secrets_dir) == "from-dir"

    custom = tmp_path / "pepper"
    custom.write_text("from-file\r\n")
    monkeypatch.setenv("API_KEY_PEPPER_FILE", str(custom))
    assert _read_secret("API_KEY_PEPPER", secrets_dir) == "from-file"


def test_bootstrap_configures_runtime_roles_and_web_schema(empty_db: str) -> None:
    bootstrap(
        empty_db,
        core_api_password="pw-core-api-secret",
        ingest_worker_password="pw-worker-secret",
        model_gateway_password="pw-gateway-secret",
        web_password="pw-web-secret",
    )
    # Idempotent: running a second time succeeds.
    bootstrap(
        empty_db,
        core_api_password="pw-core-api-secret",
        ingest_worker_password="pw-worker-secret",
        model_gateway_password="pw-gateway-secret",
        web_password="pw-web-secret",
    )

    with psycopg.connect(_as_role(empty_db, "ldk_web", "pw-web-secret")) as web_conn:
        assert web_conn.execute("SELECT current_user").fetchone() == ("ldk_web",)
        web_conn.execute('CREATE TABLE app."_Probe" (id text PRIMARY KEY)')
        # ldk_web cannot read core tables.
        with (
            psycopg.connect(_as_role(empty_db, "ldk_web", "pw-web-secret")) as c2,
            pytest.raises(psycopg.errors.InsufficientPrivilege),
        ):
            c2.execute("SELECT 1 FROM core.workspaces")

    with psycopg.connect(_as_role(empty_db, "ldk_core_api", "pw-core-api-secret")) as core_conn:
        assert core_conn.execute("SELECT COUNT(*) FROM core.workspaces").fetchone() == (0,)
