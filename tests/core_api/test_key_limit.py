"""The per-workspace API-key limit holds under concurrent requests.

The limit used to be a count read before a separate insert, so requests
arriving together could all see room and all insert. These tests drive the
real service and store against Postgres, with one pool connection per
request, the way several core-api replicas would, and as core-api's own
least-privilege role, so a lock that needs more than its grants fails here.
"""

import asyncio
import uuid

import psycopg
from core_api_helpers import PEPPER
from psycopg_pool import AsyncConnectionPool

from core_api.adapters.postgres import PostgresStore
from core_api.domain.access import Access
from core_api.services.api_keys import MAX_KEYS_PER_WORKSPACE, ApiKeyService
from ldk_core.errors import ErrorCode, ServiceError

CONCURRENT = 10


def _workspace(db_url: str, keys: int) -> uuid.UUID:
    """A workspace owned by alice, already holding ``keys`` unrevoked keys."""
    with psycopg.connect(db_url, autocommit=True) as conn:
        row = conn.execute(
            "INSERT INTO core.workspaces (slug, name) VALUES ('acme', 'Acme') RETURNING id"
        ).fetchone()
        assert row is not None
        ws = row[0]
        conn.execute(
            "INSERT INTO core.memberships (workspace_id, user_id, role)"
            " VALUES (%s, 'alice', 'owner')",
            (ws,),
        )
        for i in range(keys):
            conn.execute(
                "INSERT INTO core.api_keys (workspace_id, user_id, name, prefix, hash, scopes)"
                " VALUES (%s, 'alice', 'seed', %s, %s, ARRAY['chat'])",
                (ws, f"seed{i:04d}", uuid.uuid4().bytes * 2),
            )
    return ws


def _active(db_url: str, ws: uuid.UUID) -> int:
    with psycopg.connect(db_url) as conn:
        row = conn.execute(
            "SELECT count(*) FROM core.api_keys WHERE workspace_id = %s AND revoked_at IS NULL",
            (ws,),
        ).fetchone()
        assert row is not None
        return int(row[0])


async def _create_concurrently(db_url: str, ws: uuid.UUID, n: int) -> list[object]:
    pool = AsyncConnectionPool(db_url, open=False, min_size=n, max_size=n)
    await pool.open(wait=True)
    try:
        store = PostgresStore(pool)
        service = ApiKeyService(keys=store, audit=store, pepper=PEPPER.encode())
        owner = Access(
            user_id="alice",
            workspace_id=ws,
            role="owner",
            scopes=frozenset({"chat", "ingest", "manage"}),
            via="session",
        )
        return await asyncio.gather(
            *(
                service.create(
                    owner,
                    name=f"k{i}",
                    scopes=frozenset({"chat"}),
                    expires_at=None,
                    request_id=None,
                )
                for i in range(n)
            ),
            return_exceptions=True,
        )
    finally:
        await pool.close()


def _conflicts(results: list[object]) -> int:
    return sum(isinstance(r, ServiceError) and r.code == ErrorCode.CONFLICT for r in results)


def test_concurrent_creates_never_exceed_the_limit(db_url, core_api_url):
    ws = _workspace(db_url, MAX_KEYS_PER_WORKSPACE - 1)

    results = asyncio.run(_create_concurrently(core_api_url, ws, CONCURRENT))

    created = [r for r in results if isinstance(r, tuple)]
    assert len(created) == 1, results
    assert _conflicts(results) == CONCURRENT - 1, results
    assert _active(db_url, ws) == MAX_KEYS_PER_WORKSPACE


def test_concurrent_creates_fill_exactly_the_room_left(db_url, core_api_url):
    ws = _workspace(db_url, MAX_KEYS_PER_WORKSPACE - 3)

    results = asyncio.run(_create_concurrently(core_api_url, ws, CONCURRENT))

    assert sum(isinstance(r, tuple) for r in results) == 3, results
    assert _conflicts(results) == CONCURRENT - 3, results
    assert _active(db_url, ws) == MAX_KEYS_PER_WORKSPACE


def test_revoked_keys_do_not_count(db_url, core_api_url):
    ws = _workspace(db_url, MAX_KEYS_PER_WORKSPACE)
    with psycopg.connect(db_url, autocommit=True) as conn:
        conn.execute(
            "UPDATE core.api_keys SET revoked_at = now()"
            " WHERE workspace_id = %s AND prefix = 'seed0000'",
            (ws,),
        )

    results = asyncio.run(_create_concurrently(core_api_url, ws, 2))

    assert sum(isinstance(r, tuple) for r in results) == 1, results
    assert _active(db_url, ws) == MAX_KEYS_PER_WORKSPACE
