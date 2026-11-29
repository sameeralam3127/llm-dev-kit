"""Least-privilege runtime roles: the services no longer own the schema.

The audit log's triggers (0006) only bind roles that do not own the table. A
table owner can disable or drop a trigger, replace its function, or drop the
table, without being a superuser. While the services connected as the role
that ran these migrations, a compromised core-api could delete audit rows and
leave the log looking append-only.

From here on there are two kinds of role:

* **The owner**: whoever runs Alembic, through ``MIGRATION_DATABASE_URL``. It
  owns schema ``core`` and everything in it, and is never given to a service.
* **Runtime roles**, created here as ``NOLOGIN``. Each gets only the rows and
  statements its service runs, plus ``USAGE`` (not ``CREATE``) on the schema,
  so none can create, alter or drop anything:

  ================== ===================================================
  ldk_core_api       workspaces, memberships, keys, uploads, provenance;
                     ``INSERT`` only on ``core.audit_events``
  ldk_ingest_worker  claims jobs, reads blobs, replaces chunks
  ldk_model_gateway  ``INSERT`` only on ``core.audit_events``
  ================== ===================================================

No role gets ``UPDATE``, ``DELETE``, ``TRUNCATE`` or ``TRIGGER`` on the audit
log. Each service refuses to start if its role is a superuser or owns
anything in ``core`` (``core_api.adapters.privileges``). A new table needs its
own ``GRANT`` in its migration: nothing is granted by default.

Passwords never go in a migration. Creating the roles needs ``CREATEROLE`` on
the owner, unless a DBA created them first (they are then reused).

Upgrading an existing database
------------------------------
1. Point ``MIGRATION_DATABASE_URL`` at the role that ran the earlier
   migrations (it owns ``core``) and run ``alembic upgrade head``.
2. Give each runtime role a login::

       ALTER ROLE ldk_core_api      LOGIN PASSWORD '...';
       ALTER ROLE ldk_ingest_worker LOGIN PASSWORD '...';
       ALTER ROLE ldk_model_gateway LOGIN PASSWORD '...';

3. Set each service's ``DATABASE_URL`` to its own role and restart it. A
   service still on the owner's URL refuses to start and says why.

Roles are shared by every database on the server, so the downgrade revokes
this database's grants and leaves the roles in place.

Revision ID: 0009
Revises: 0008
"""

from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None

ROLES = ("ldk_core_api", "ldk_ingest_worker", "ldk_model_gateway")

#: (role, table, privileges). Exactly what each service's SQL needs: RETURNING
#: and WHERE need SELECT, SELECT … FOR UPDATE and ON CONFLICT DO UPDATE need
#: UPDATE.
GRANTS = (
    ("ldk_core_api", "workspaces", "SELECT, INSERT"),
    ("ldk_core_api", "memberships", "SELECT, INSERT, UPDATE, DELETE"),
    ("ldk_core_api", "api_keys", "SELECT, INSERT, UPDATE"),
    ("ldk_core_api", "documents", "SELECT, INSERT"),
    ("ldk_core_api", "document_blobs", "INSERT"),
    ("ldk_core_api", "ingestion_jobs", "SELECT, INSERT"),
    ("ldk_core_api", "chunks", "SELECT"),
    ("ldk_core_api", "conversations", "SELECT, INSERT, UPDATE"),
    ("ldk_core_api", "messages", "SELECT, INSERT"),
    ("ldk_core_api", "audit_events", "INSERT"),
    ("ldk_ingest_worker", "ingestion_jobs", "SELECT, UPDATE"),
    ("ldk_ingest_worker", "documents", "SELECT, UPDATE"),
    ("ldk_ingest_worker", "document_blobs", "SELECT"),
    ("ldk_ingest_worker", "chunks", "SELECT, INSERT, DELETE"),
    ("ldk_model_gateway", "audit_events", "INSERT"),
)


def upgrade() -> None:
    names = ", ".join(f"'{r}'" for r in ROLES)
    creates = "\n".join(
        f"""
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '{role}') THEN
            CREATE ROLE {role} NOLOGIN;
        END IF;"""
        for role in ROLES
    )
    op.execute(f"""
    DO $$
    BEGIN
        IF current_user IN ({names}) THEN
            RAISE EXCEPTION 'run migrations as the schema owner, not the runtime role %',
                current_user;
        END IF;
        {creates}
    END
    $$;
    """)
    op.execute("REVOKE ALL ON SCHEMA core FROM PUBLIC")
    for role in ROLES:
        op.execute(f"GRANT USAGE ON SCHEMA core TO {role}")
    for role, table, privileges in GRANTS:
        op.execute(f"GRANT {privileges} ON core.{table} TO {role}")


def downgrade() -> None:
    for role in ROLES:
        op.execute(f"REVOKE ALL ON ALL TABLES IN SCHEMA core FROM {role}")
        op.execute(f"REVOKE ALL ON SCHEMA core FROM {role}")
