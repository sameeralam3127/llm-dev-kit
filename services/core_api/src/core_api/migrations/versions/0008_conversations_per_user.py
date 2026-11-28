"""A conversation id is unique per user, not per workspace.

``X-Conversation-Id`` is chosen by the client. While it was unique only
within a workspace, a second member sending the same value was handed the
first member's conversation, and their exchange was appended to someone
else's provenance trail. Every web user shares the ``team`` workspace, so any
two users of an instance could do this to each other.

Widening the key to ``(workspace_id, user_id, external_id)`` cannot fail on
existing rows: the old key was stricter, so no two rows can collide under the
new one. Conversations that already mix two users' messages (written before
this fix) keep the user who created them; nothing here rewrites history.

Downgrading restores the old key and fails, by design, once two users hold
the same id in one workspace, rather than silently merging their trails.

Revision ID: 0008
Revises: 0007
"""

from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
    ALTER TABLE core.conversations
        DROP CONSTRAINT conversations_workspace_id_external_id_key,
        ADD CONSTRAINT conversations_owner_external_id_key
            UNIQUE (workspace_id, user_id, external_id);
    """)


def downgrade() -> None:
    op.execute("""
    ALTER TABLE core.conversations
        DROP CONSTRAINT conversations_owner_external_id_key,
        ADD CONSTRAINT conversations_workspace_id_external_id_key
            UNIQUE (workspace_id, external_id);
    """)
