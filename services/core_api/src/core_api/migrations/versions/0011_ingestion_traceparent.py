"""Store only W3C traceparent with a job, for the worker's trace link."""

from alembic import op

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE core.ingestion_jobs ADD COLUMN traceparent text
        CHECK (traceparent ~ '^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$')
        """)


def downgrade() -> None:
    op.execute("ALTER TABLE core.ingestion_jobs DROP COLUMN traceparent")
