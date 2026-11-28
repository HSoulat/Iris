"""Add devices, preferences, deliveries, and realtime tickets.

Revision ID: 0002_delivery_and_devices
Revises: 0001_notifications_inbox
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0002_delivery_and_devices"
down_revision: str | None = "0001_notifications_inbox"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "notifications_deliveries",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("event_id", sa.Uuid(), nullable=False),
        sa.Column("recipient_user_id", sa.Uuid(), nullable=False),
        sa.Column("channel", sa.String(length=16), nullable=False),
        sa.Column("template_key", sa.String(length=64), nullable=False),
        sa.Column("resource_reference", sa.String(length=200), nullable=True),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("attempt_count", sa.Integer(), nullable=False),
        sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error", sa.String(length=64), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("(CURRENT_TIMESTAMP)"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("(CURRENT_TIMESTAMP)"),
            nullable=False,
        ),
        sa.CheckConstraint(
            "channel in ('push', 'email')", name="ck_notifications_delivery_channel"
        ),
        sa.CheckConstraint(
            "status in ('pending', 'sent', 'failed', 'suppressed')",
            name="ck_notifications_delivery_status",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "event_id",
            "recipient_user_id",
            "channel",
            "template_key",
            name="uq_notifications_delivery",
        ),
    )
    op.create_index(
        "ix_notifications_delivery_due",
        "notifications_deliveries",
        ["status", "next_attempt_at"],
        unique=False,
    )
    op.create_table(
        "notifications_device_registrations",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("platform", sa.String(length=16), nullable=False),
        sa.Column("push_provider", sa.String(length=32), nullable=False),
        sa.Column("provider_token_encrypted", sa.Text(), nullable=False),
        sa.Column("provider_token_digest", sa.String(length=64), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("(CURRENT_TIMESTAMP)"),
            nullable=False,
        ),
        sa.Column(
            "last_seen_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("(CURRENT_TIMESTAMP)"),
            nullable=False,
        ),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "platform in ('ios', 'android')", name="ck_notifications_device_platform"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("provider_token_digest"),
    )
    op.create_index(
        "ix_notifications_devices_user",
        "notifications_device_registrations",
        ["user_id", "revoked_at"],
        unique=False,
    )
    op.create_table(
        "notifications_preferences",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("category", sa.String(length=64), nullable=False),
        sa.Column("channel", sa.String(length=16), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("(CURRENT_TIMESTAMP)"),
            nullable=False,
        ),
        sa.CheckConstraint("channel in ('push', 'email')", name="ck_notifications_pref_channel"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "category", "channel", name="uq_notifications_preference"),
    )
    op.create_table(
        "notifications_realtime_tickets",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("ticket_digest", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=True),
        sa.Column("roles", sa.String(length=64), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("ticket_digest"),
    )


def downgrade() -> None:
    op.drop_table("notifications_realtime_tickets")
    op.drop_table("notifications_preferences")
    op.drop_index("ix_notifications_devices_user", table_name="notifications_device_registrations")
    op.drop_table("notifications_device_registrations")
    op.drop_index("ix_notifications_delivery_due", table_name="notifications_deliveries")
    op.drop_table("notifications_deliveries")
