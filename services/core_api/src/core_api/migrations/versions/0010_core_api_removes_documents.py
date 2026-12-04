"""core-api may remove a document: ``DELETE`` on ``core.documents`` only.

``DELETE /api/v1/documents/{id}`` removes one row from ``core.documents``. Its
chunks, its stored upload and its ingestion job go with it through their
``ON DELETE CASCADE`` foreign keys (migrations 0003, 0004 and 0007). Postgres
runs those cascades as the owner of each referencing table, so ``ldk_core_api``
needs no ``DELETE`` on ``chunks``, ``document_blobs`` or ``ingestion_jobs``,
and gets none: it can only remove a whole document, never part of one.

A worker still indexing the document finds its job gone when it tries to
finish, and writes nothing (``replace_chunks`` fences on the job row).
"""

from alembic import op

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("GRANT DELETE ON core.documents TO ldk_core_api")


def downgrade() -> None:
    op.execute("REVOKE DELETE ON core.documents FROM ldk_core_api")
