"""Feature 003 (FR-008b): the test outbox and the held_test delivery status.

Revision ID: 0004_test_outbox
Revises: 0003_delivery_language
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0004_test_outbox"
down_revision: str | None = "0003_delivery_language"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

_OLD_STATUSES = "status in ('pending', 'sent', 'failed', 'suppressed')"
_NEW_STATUSES = "status in ('pending', 'sent', 'failed', 'suppressed', 'held_test')"


def upgrade() -> None:
    op.create_table(
        "notifications_test_outbox_messages",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("delivery_id", sa.Uuid(), nullable=False),
        sa.Column("recipient_user_id", sa.Uuid(), nullable=False),
        sa.Column("channel", sa.String(16), nullable=False),
        sa.Column("subject", sa.String(300), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("language", sa.String(2), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("delivery_id"),
        sa.CheckConstraint("channel in ('email', 'push')", name="ck_notifications_outbox_channel"),
        sa.CheckConstraint("language in ('fr', 'en')", name="ck_notifications_outbox_language"),
        sa.CheckConstraint("length(subject) <= 300", name="ck_notifications_outbox_subject"),
        sa.CheckConstraint("length(body) <= 20000", name="ck_notifications_outbox_body"),
    )
    op.create_index(
        "ix_notifications_outbox_created", "notifications_test_outbox_messages", ["created_at"]
    )
    with op.batch_alter_table("notifications_deliveries") as batch:
        batch.drop_constraint("ck_notifications_delivery_status", type_="check")
        batch.create_check_constraint("ck_notifications_delivery_status", _NEW_STATUSES)


def downgrade() -> None:
    op.execute("DELETE FROM notifications_deliveries WHERE status = 'held_test'")
    with op.batch_alter_table("notifications_deliveries") as batch:
        batch.drop_constraint("ck_notifications_delivery_status", type_="check")
        batch.create_check_constraint("ck_notifications_delivery_status", _OLD_STATUSES)
    op.drop_index("ix_notifications_outbox_created", "notifications_test_outbox_messages")
    op.drop_table("notifications_test_outbox_messages")
