"""Alembic configuration for the `core` schema, and URLs for its runtime roles."""

import secrets
from urllib.parse import quote, urlsplit, urlunsplit

import psycopg
from alembic.config import Config
from psycopg import sql

IMAGE = "pgvector/pgvector:0.8.1-pg16"

#: The services' runtime roles (migration 0009).
CORE_API = "ldk_core_api"
INGEST_WORKER = "ldk_ingest_worker"
MODEL_GATEWAY = "ldk_model_gateway"
#: Generated per test run, for the throwaway test container only.
_PASSWORD = secrets.token_urlsafe(24)


def alembic_config(url: str) -> Config:
    config = Config()
    config.set_main_option("script_location", "core_api:migrations")
    config.set_main_option("sqlalchemy.url", url)
    return config


def role_url(owner_url: str, role: str) -> str:
    """``owner_url``'s database, connected as ``role``.

    Migrations create the runtime roles without a login, as in production;
    this gives one a login on the test server, the way an operator would.
    """
    with psycopg.connect(owner_url, autocommit=True) as conn:
        conn.execute(
            sql.SQL("ALTER ROLE {} LOGIN PASSWORD {}").format(
                sql.Identifier(role), sql.Literal(_PASSWORD)
            )
        )
    parts = urlsplit(owner_url)
    host = parts.netloc.rpartition("@")[2]
    return urlunsplit(parts._replace(netloc=f"{role}:{quote(_PASSWORD)}@{host}"))
