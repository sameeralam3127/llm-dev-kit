"""Runtime-configurable rate limit policies in ``core.rate_limits``."""

from alembic import op

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
    CREATE TABLE core.rate_limits (
        bucket         text PRIMARY KEY,
        capacity       integer NOT NULL CHECK (capacity > 0),
        window_seconds integer NOT NULL CHECK (window_seconds > 0),
        updated_at     timestamptz NOT NULL DEFAULT now()
    );
    GRANT SELECT, INSERT, UPDATE ON core.rate_limits TO ldk_core_api;
    """)


def downgrade() -> None:
    op.execute("""
    REVOKE ALL ON core.rate_limits FROM ldk_core_api;
    DROP TABLE core.rate_limits;
    """)
