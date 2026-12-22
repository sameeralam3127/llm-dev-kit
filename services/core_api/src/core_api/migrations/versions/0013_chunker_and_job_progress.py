"""Add chunker selection on documents and stage/progress columns on ingestion jobs.

Existing table-level grants on ``core.documents`` and ``core.ingestion_jobs``
cover the added columns automatically (``ldk_core_api`` has ``SELECT, INSERT``
on ``core.documents`` and ``SELECT, INSERT`` on ``core.ingestion_jobs``;
``ldk_ingest_worker`` has ``SELECT, UPDATE`` on both).

Revision ID: 0013
Revises: 0012
"""

from alembic import op

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
    ALTER TABLE core.documents
        ADD COLUMN chunker text NOT NULL DEFAULT 'fixed'
        CHECK (chunker IN ('fixed', 'recursive'));

    ALTER TABLE core.ingestion_jobs
        ADD COLUMN stage text NOT NULL DEFAULT 'queued'
        CHECK (stage IN ('queued', 'download', 'parse', 'chunk', 'embed', 'index', 'ready', 'failed')),
        ADD COLUMN progress_current integer NOT NULL DEFAULT 0
        CHECK (progress_current >= 0),
        ADD COLUMN progress_total integer NOT NULL DEFAULT 0
        CHECK (progress_total >= 0);
    """)


def downgrade() -> None:
    op.execute("""
    ALTER TABLE core.ingestion_jobs
        DROP COLUMN progress_total,
        DROP COLUMN progress_current,
        DROP COLUMN stage;

    ALTER TABLE core.documents
        DROP COLUMN chunker;
    """)
