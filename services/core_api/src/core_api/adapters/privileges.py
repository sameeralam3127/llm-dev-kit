"""Refuse to run as a database role that could rewrite the audit log.

The audit log is append-only only for roles that do not own it: an owner can
disable its triggers, replace their function or drop the table (migration
0009). core-api, ingest-worker and model-gateway call this at startup and stop
if their ``DATABASE_URL`` names a superuser, a role that owns (or can become
the owner of) anything in schema ``core``, or one that may create objects in
it.
"""

from __future__ import annotations

from psycopg_pool import AsyncConnectionPool

_CHECK = """
SELECT r.rolsuper,
       EXISTS (
           SELECT 1 FROM pg_namespace n
            WHERE n.nspname = 'core' AND pg_has_role(current_user, n.nspowner, 'MEMBER')
           UNION ALL
           SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'core' AND pg_has_role(current_user, c.relowner, 'MEMBER')
           UNION ALL
           SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'core' AND pg_has_role(current_user, p.proowner, 'MEMBER')
       ),
       EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'core')
           AND has_schema_privilege(current_user, 'core', 'CREATE')
  FROM pg_roles r
 WHERE r.rolname = current_user
"""


class UnsafeDatabaseRole(RuntimeError):
    """The service's database role could alter or drop what it must only use."""


async def refuse_owner_role(pool: AsyncConnectionPool, *, service: str) -> None:
    """Raise :class:`UnsafeDatabaseRole` unless the pool's role is a runtime role."""
    async with pool.connection() as conn:
        cur = await conn.execute(_CHECK)
        row = await cur.fetchone()
        name_cur = await conn.execute("SELECT current_user")
        name_row = await name_cur.fetchone()
    assert row is not None and name_row is not None
    superuser, owns, can_create = row
    role = name_row[0]
    reason = (
        "is a superuser"
        if superuser
        else "owns objects in schema core"
        if owns
        else "may create objects in schema core"
        if can_create
        else None
    )
    if reason is not None:
        raise UnsafeDatabaseRole(
            f"{service} refuses to start: its database role {role!r} {reason}, so it could"
            " alter or drop the audit log. Set DATABASE_URL to the service's runtime role"
            " (see migration 0009) and keep the owner for MIGRATION_DATABASE_URL."
        )
