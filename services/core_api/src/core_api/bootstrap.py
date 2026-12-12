"""Idempotent Postgres bootstrap for the v3 ``lite`` Compose stack.

Runs once before ``core-api``, ``ingest-worker``, ``model-gateway`` and
``web`` start:

1. Applies Alembic migrations to schema ``core`` as the migration owner
   (creating the ``ldk_core_api``, ``ldk_ingest_worker`` and
   ``ldk_model_gateway`` runtime roles in migration 0009).
2. Enables ``LOGIN`` and sets the runtime passwords on those three roles from
   Docker secrets (or ``*_FILE`` / env).
3. Creates or updates ``ldk_web`` and owns schema ``app`` under it, revoking
   access to schema ``core`` so Prisma and Alembic stay isolated.
"""

from __future__ import annotations

import os
from pathlib import Path

import psycopg
from alembic import command
from alembic.config import Config
from psycopg import sql

DEFAULT_SECRETS_DIR = Path("/run/secrets")


def _read_secret(name: str, secrets_dir: Path = DEFAULT_SECRETS_DIR) -> str:
    value = os.environ.get(name)
    if value:
        return value
    file_var = os.environ.get(f"{name}_FILE")
    if file_var:
        path = Path(file_var)
        if not path.is_file():
            raise RuntimeError(f"Secret file for {name}_FILE not found: {path}")
        return path.read_text(encoding="utf-8").rstrip("\r\n")
    mounted = secrets_dir / name
    if mounted.is_file():
        return mounted.read_text(encoding="utf-8").rstrip("\r\n")
    raise RuntimeError(f"Missing required secret or environment variable: {name}")


def bootstrap(
    migration_url: str,
    *,
    core_api_password: str,
    ingest_worker_password: str,
    model_gateway_password: str,
    web_password: str,
) -> None:
    """Migrate schema ``core``, set runtime passwords, and prepare ``app``."""
    cfg = Config()
    cfg.set_main_option("script_location", "core_api:migrations")
    cfg.set_main_option("sqlalchemy.url", migration_url.replace("%", "%%"))
    command.upgrade(cfg, "head")

    runtime_passwords = (
        ("ldk_core_api", core_api_password),
        ("ldk_ingest_worker", ingest_worker_password),
        ("ldk_model_gateway", model_gateway_password),
    )

    with psycopg.connect(migration_url, autocommit=True) as conn:
        for role, password in runtime_passwords:
            conn.execute(
                sql.SQL("ALTER ROLE {} LOGIN PASSWORD {}").format(
                    sql.Identifier(role), sql.Literal(password)
                )
            )
        exists = conn.execute("SELECT 1 FROM pg_roles WHERE rolname = 'ldk_web'").fetchone()
        if exists is None:
            conn.execute(
                sql.SQL("CREATE ROLE ldk_web LOGIN PASSWORD {}").format(sql.Literal(web_password))
            )
        else:
            conn.execute(
                sql.SQL("ALTER ROLE ldk_web LOGIN PASSWORD {}").format(sql.Literal(web_password))
            )
        conn.execute("CREATE SCHEMA IF NOT EXISTS app AUTHORIZATION ldk_web")
        conn.execute("REVOKE ALL ON SCHEMA core FROM ldk_web")
        conn.execute("GRANT USAGE ON SCHEMA public TO ldk_web")


def main() -> None:
    """Entry point: ``python -m core_api.bootstrap``."""
    secrets_dir = Path(os.environ.get("LDK_SECRETS_DIR", str(DEFAULT_SECRETS_DIR)))
    bootstrap(
        _read_secret("MIGRATION_DATABASE_URL", secrets_dir),
        core_api_password=_read_secret("CORE_API_DB_PASSWORD", secrets_dir),
        ingest_worker_password=_read_secret("INGEST_WORKER_DB_PASSWORD", secrets_dir),
        model_gateway_password=_read_secret("MODEL_GATEWAY_DB_PASSWORD", secrets_dir),
        web_password=_read_secret("WEB_DB_PASSWORD", secrets_dir),
    )


if __name__ == "__main__":
    main()
