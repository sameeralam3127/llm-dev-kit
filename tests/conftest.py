"""A real Postgres with pgvector for the v3 services' tests, via testcontainers.

One container per test session, shared by core-api's and model-gateway's
tests; each test gets a freshly migrated database, so tests cannot leak rows
into each other. Skipped when Docker is not running.

``db_url`` is the schema owner, for seeding and inspecting rows directly. The
services under test connect as their runtime roles (``core_api_url`` and the
like), as they must in production: they refuse to start as the owner.
"""

import os
import uuid
from collections.abc import Iterator

import psycopg
import pytest
from alembic import command
from hypothesis import HealthCheck, settings
from postgres import CORE_API, IMAGE, INGEST_WORKER, MODEL_GATEWAY, alembic_config, role_url

# Property tests (tests/test_properties.py): the same inputs on every run, so CI
# cannot pass or fail by luck. HYPOTHESIS_PROFILE=explore searches further with
# fresh randomness; paste any failure it finds into an example test.
settings.register_profile(
    "ci",
    derandomize=True,
    database=None,
    max_examples=200,
    deadline=None,
    suppress_health_check=[HealthCheck.too_slow],
)
settings.register_profile("explore", max_examples=2000, deadline=None)
settings.load_profile(os.environ.get("HYPOTHESIS_PROFILE", "ci"))


@pytest.fixture(scope="session")
def postgres_server() -> Iterator[str]:
    try:
        from testcontainers.community.postgres import PostgresContainer

        container = PostgresContainer(IMAGE, driver=None)
        container.start()
    except Exception as exc:  # Docker missing or not running
        pytest.skip(f"needs Docker for a real Postgres: {exc}")
    try:
        yield container.get_connection_url()
    finally:
        container.stop()


@pytest.fixture
def empty_db(postgres_server: str) -> Iterator[str]:
    """A brand-new, unmigrated database on the shared server."""
    name = f"t_{uuid.uuid4().hex[:12]}"
    with psycopg.connect(postgres_server, autocommit=True) as conn:
        conn.execute(f'CREATE DATABASE "{name}"')
    base, _, _ = postgres_server.rpartition("/")
    yield f"{base}/{name}"
    with psycopg.connect(postgres_server, autocommit=True) as conn:
        conn.execute(f'DROP DATABASE "{name}" WITH (FORCE)')


@pytest.fixture
def db_url(empty_db: str) -> str:
    """A database migrated to the latest revision."""
    command.upgrade(alembic_config(empty_db), "head")
    return empty_db


@pytest.fixture
def core_api_url(db_url: str) -> str:
    """The migrated database as core-api's runtime role."""
    return role_url(db_url, CORE_API)


@pytest.fixture
def worker_url(db_url: str) -> str:
    """The migrated database as ingest-worker's runtime role."""
    return role_url(db_url, INGEST_WORKER)


@pytest.fixture
def gateway_url(db_url: str) -> str:
    """The migrated database as model-gateway's runtime role."""
    return role_url(db_url, MODEL_GATEWAY)


@pytest.fixture
def conn(db_url: str) -> Iterator[psycopg.Connection]:
    with psycopg.connect(db_url, autocommit=True) as connection:
        yield connection
