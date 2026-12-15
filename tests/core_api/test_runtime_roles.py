"""The services' database roles cannot alter, drop or bypass the audit log.

The append-only triggers bind only roles that do not own the table, so the
services run as runtime roles that own nothing (migration 0009) and refuse to
start as anything else.
"""

import asyncio
import uuid

import psycopg
import pytest
from alembic import command
from alembic.config import Config
from postgres import CORE_API, INGEST_WORKER, MODEL_GATEWAY, role_url
from psycopg import sql
from psycopg_pool import AsyncConnectionPool

from core_api.adapters.privileges import UnsafeDatabaseRole, refuse_owner_role

RUNTIME_ROLES = (CORE_API, INGEST_WORKER, MODEL_GATEWAY)

#: Everything a table owner could do to make the log forget.
TAMPERING = (
    "ALTER TABLE core.audit_events DISABLE TRIGGER audit_events_no_update_delete",
    "ALTER TABLE core.audit_events DISABLE TRIGGER ALL",
    "DROP TRIGGER audit_events_no_update_delete ON core.audit_events",
    "DROP TRIGGER audit_events_no_truncate ON core.audit_events",
    """CREATE OR REPLACE FUNCTION core.audit_events_append_only() RETURNS trigger
       LANGUAGE plpgsql AS $$ BEGIN RETURN OLD; END; $$""",
    "DROP FUNCTION core.audit_events_append_only() CASCADE",
    "DROP TABLE core.audit_events",
    "ALTER TABLE core.audit_events RENAME TO audit_events_old",
    "UPDATE core.audit_events SET egress = false",
    "DELETE FROM core.audit_events",
    "TRUNCATE core.audit_events",
    "CREATE TABLE core.shadow (id int)",
    "DROP TABLE core.workspaces",
    "ALTER TABLE core.chunks DROP COLUMN embedding",
)

#: The whole grant matrix, written out so that widening it is a visible change.
EXPECTED_GRANTS = {
    CORE_API: {
        "api_keys": {"SELECT", "INSERT", "UPDATE"},
        "audit_events": {"INSERT"},
        "chunks": {"SELECT"},
        "conversations": {"SELECT", "INSERT", "UPDATE"},
        "document_blobs": {"INSERT"},
        # DELETE removes a whole document; its chunks, blob and job cascade (0010).
        "documents": {"SELECT", "INSERT", "DELETE"},
        "ingestion_jobs": {"SELECT", "INSERT"},
        "memberships": {"SELECT", "INSERT", "UPDATE", "DELETE"},
        "messages": {"SELECT", "INSERT"},
        "rate_limits": {"SELECT", "INSERT", "UPDATE"},
        "workspaces": {"SELECT", "INSERT"},
    },
    INGEST_WORKER: {
        "chunks": {"SELECT", "INSERT", "DELETE"},
        "document_blobs": {"SELECT"},
        "documents": {"SELECT", "UPDATE"},
        "ingestion_jobs": {"SELECT", "UPDATE"},
    },
    MODEL_GATEWAY: {"audit_events": {"INSERT"}},
}


def audit_count(db_url: str) -> int:
    with psycopg.connect(db_url) as conn:
        return conn.execute("SELECT count(*) FROM core.audit_events").fetchone()[0]


@pytest.mark.parametrize("role", RUNTIME_ROLES)
def test_runtime_roles_cannot_tamper_with_the_audit_log(db_url, role) -> None:
    with psycopg.connect(db_url, autocommit=True) as owner:
        owner.execute("INSERT INTO core.audit_events (actor, action) VALUES ('u', 'model.call')")
    url = role_url(db_url, role)
    for statement in TAMPERING:
        with (
            psycopg.connect(url, autocommit=True) as conn,
            pytest.raises(psycopg.errors.InsufficientPrivilege),
        ):
            conn.execute(statement)
    assert audit_count(db_url) == 1


@pytest.mark.parametrize("role", RUNTIME_ROLES)
def test_runtime_roles_cannot_become_the_owner(db_url, role) -> None:
    with psycopg.connect(db_url) as owner:
        owner_role = owner.execute(
            "SELECT pg_get_userbyid(relowner) FROM pg_class"
            " WHERE oid = 'core.audit_events'::regclass"
        ).fetchone()[0]
    with (
        psycopg.connect(role_url(db_url, role), autocommit=True) as conn,
        pytest.raises(psycopg.errors.InsufficientPrivilege),
    ):
        conn.execute(sql.SQL("SET ROLE {}").format(sql.Identifier(owner_role)))


def test_core_api_and_the_gateway_may_append_but_the_worker_may_not(db_url) -> None:
    for role in (CORE_API, MODEL_GATEWAY):
        with psycopg.connect(role_url(db_url, role), autocommit=True) as conn:
            conn.execute("INSERT INTO core.audit_events (actor, action) VALUES (%s, 'x')", (role,))
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                conn.execute("SELECT * FROM core.audit_events")
    with (
        psycopg.connect(role_url(db_url, INGEST_WORKER), autocommit=True) as conn,
        pytest.raises(psycopg.errors.InsufficientPrivilege),
    ):
        conn.execute("INSERT INTO core.audit_events (actor, action) VALUES ('w', 'x')")
    assert audit_count(db_url) == 2


def test_the_grants_are_exactly_what_each_service_needs(conn) -> None:
    rows = conn.execute(
        """SELECT grantee, table_name, privilege_type
             FROM information_schema.role_table_grants
            WHERE table_schema = 'core' AND grantee = ANY(%s)""",
        (list(RUNTIME_ROLES),),
    ).fetchall()
    grants: dict[str, dict[str, set[str]]] = {}
    for grantee, table, privilege in rows:
        grants.setdefault(grantee, {}).setdefault(table, set()).add(privilege)
    assert grants == EXPECTED_GRANTS
    schema = conn.execute(
        """SELECT r, has_schema_privilege(r, 'core', 'USAGE'),
                  has_schema_privilege(r, 'core', 'CREATE')
             FROM unnest(%s::text[]) AS r""",
        (list(RUNTIME_ROLES),),
    ).fetchall()
    assert schema == [(role, True, False) for role in RUNTIME_ROLES]


# ------------------------------------------------------- refusing to start


def check(url: str, service: str = "core-api") -> None:
    async def run() -> None:
        async with AsyncConnectionPool(url, min_size=1, max_size=1) as pool:
            await refuse_owner_role(pool, service=service)

    asyncio.run(run())


@pytest.mark.parametrize("role", RUNTIME_ROLES)
def test_runtime_roles_pass_the_startup_check(db_url, role) -> None:
    check(role_url(db_url, role))


def test_a_superuser_is_refused(db_url) -> None:
    with pytest.raises(UnsafeDatabaseRole, match="is a superuser"):
        check(db_url)


@pytest.fixture
def plain_role(db_url):
    """A login role that is not a superuser, dropped afterwards."""
    name = f"t_owner_{uuid.uuid4().hex[:8]}"
    with psycopg.connect(db_url, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE ROLE {} LOGIN PASSWORD 'pw'").format(sql.Identifier(name)))
    base = db_url.split("@", 1)[1]
    yield name, f"postgresql://{name}:pw@{base}"
    with psycopg.connect(db_url, autocommit=True) as conn:
        conn.execute(sql.SQL("DROP OWNED BY {}").format(sql.Identifier(name)))
        conn.execute(sql.SQL("DROP ROLE {}").format(sql.Identifier(name)))


def test_a_role_that_owns_anything_in_core_is_refused(db_url, plain_role) -> None:
    name, url = plain_role
    with psycopg.connect(db_url, autocommit=True) as conn:
        conn.execute(sql.SQL("ALTER TABLE core.chunks OWNER TO {}").format(sql.Identifier(name)))
    with pytest.raises(UnsafeDatabaseRole, match=r"ingest-worker refuses.*owns objects"):
        check(url, "ingest-worker")


def test_a_member_of_the_owner_is_refused(db_url, plain_role) -> None:
    name, _ = plain_role
    with psycopg.connect(db_url, autocommit=True) as conn:
        conn.execute(sql.SQL("ALTER TABLE core.chunks OWNER TO {}").format(sql.Identifier(name)))
    with psycopg.connect(db_url, autocommit=True) as conn:
        conn.execute(
            sql.SQL("GRANT {} TO {}").format(sql.Identifier(name), sql.Identifier(CORE_API))
        )
    try:
        with pytest.raises(UnsafeDatabaseRole, match="owns objects"):
            check(role_url(db_url, CORE_API))
    finally:
        with psycopg.connect(db_url, autocommit=True) as conn:
            conn.execute(
                sql.SQL("REVOKE {} FROM {}").format(sql.Identifier(name), sql.Identifier(CORE_API))
            )


def test_a_role_that_may_create_in_core_is_refused(db_url, plain_role) -> None:
    name, url = plain_role
    with psycopg.connect(db_url, autocommit=True) as conn:
        conn.execute(sql.SQL("GRANT CREATE ON SCHEMA core TO {}").format(sql.Identifier(name)))
    with pytest.raises(UnsafeDatabaseRole, match="may create objects"):
        check(url)


def test_core_api_will_not_start_as_the_owner(db_url, issuer) -> None:
    from core_api_helpers import PEPPER
    from fastapi.testclient import TestClient

    from core_api.config import Settings
    from core_api.main import create_app

    app = create_app(
        Settings(
            DATABASE_URL=db_url,
            API_KEY_PEPPER=PEPPER,
            MODEL_GATEWAY_TOKEN="svc-token",
            LOG_FORMAT="console",
        ),
        sessions=issuer.provider(),
    )
    with pytest.raises(UnsafeDatabaseRole, match="core-api refuses"), TestClient(app):
        pass


def test_the_worker_will_not_start_as_the_owner(db_url) -> None:
    from ingest_worker.config import Settings
    from ingest_worker.main import run

    settings = Settings(DATABASE_URL=db_url, MODEL_GATEWAY_TOKEN="svc-token", LOG_FORMAT="console")
    with pytest.raises(UnsafeDatabaseRole, match="ingest-worker refuses"):
        asyncio.run(run(settings, asyncio.Event()))


def test_the_gateway_will_not_start_as_the_owner(db_url) -> None:
    from fastapi.testclient import TestClient

    from model_gateway.config import Settings
    from model_gateway.main import create_app

    settings = Settings(
        DATABASE_URL=db_url,
        CORE_API_TOKEN="core-" + "a" * 32,
        INGEST_WORKER_TOKEN="worker-" + "b" * 32,
        LOG_FORMAT="console",
    )
    app = create_app(settings, llms={}, embedder=object())  # type: ignore[arg-type]
    with pytest.raises(UnsafeDatabaseRole, match="model-gateway refuses"), TestClient(app):
        pass


# ------------------------------------------------------------- migrations


def test_migrations_need_the_owners_url(monkeypatch) -> None:
    monkeypatch.delenv("MIGRATION_DATABASE_URL", raising=False)
    monkeypatch.setenv("DATABASE_URL", "postgresql://runtime@nowhere/db")
    config = Config()
    config.set_main_option("script_location", "core_api:migrations")
    with pytest.raises(SystemExit, match="MIGRATION_DATABASE_URL"):
        command.upgrade(config, "head")


def test_migrating_as_a_runtime_role_is_refused(postgres_server, db_url) -> None:
    # db_url ran 0009 on this server, so the roles exist. A second database,
    # migrated as one of them, must stop at 0009 rather than hand it the schema.
    from postgres import alembic_config

    name = f"t_{uuid.uuid4().hex[:12]}"
    base = postgres_server.rpartition("/")[0]
    with psycopg.connect(postgres_server, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
    fresh = f"{base}/{name}"
    try:
        with psycopg.connect(fresh, autocommit=True) as conn:
            conn.execute("CREATE EXTENSION vector")
            conn.execute(
                sql.SQL("GRANT ALL ON DATABASE {} TO {}").format(
                    sql.Identifier(name), sql.Identifier(CORE_API)
                )
            )
        config = alembic_config(role_url(fresh, CORE_API))
        command.upgrade(config, "0008")
        with pytest.raises(Exception, match="not the runtime role"):
            command.upgrade(config, "0009")
    finally:
        with psycopg.connect(postgres_server, autocommit=True) as conn:
            conn.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(sql.Identifier(name)))
