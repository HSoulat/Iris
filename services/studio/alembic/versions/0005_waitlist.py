"""Add bookings, FIFO waitlist entries, settlement requests, and per-class prices.

Revision ID: 0005_waitlist
Revises: 0003_public_catalog
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0005_waitlist"
down_revision: str | None = "0003_public_catalog"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

_ACTIVE_BOOKING = "status IN ('pending_payment', 'confirmed')"
_ACTIVE_WAITLIST = "status IN ('waiting', 'offered')"


def _created_updated() -> list[sa.Column]:
    return [
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
    ]


def upgrade() -> None:
    with op.batch_alter_table("studio_class_sessions") as batch:
        batch.add_column(sa.Column("price_minor", sa.Integer(), nullable=False, server_default="0"))
        batch.create_check_constraint("ck_studio_class_sessions_price", "price_minor >= 0")

    op.create_table(
        "studio_bookings",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("class_session_id", sa.Uuid(), nullable=False),
        sa.Column("student_user_id", sa.Uuid(), nullable=False),
        sa.Column("status", sa.String(length=24), nullable=False),
        sa.Column("price_minor", sa.Integer(), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("settlement_type", sa.String(length=16), nullable=True),
        sa.Column("payment_reference", sa.Uuid(), nullable=True),
        sa.Column("pass_reference", sa.Uuid(), nullable=True),
        sa.Column("settlement_idempotency_key", sa.String(length=128), nullable=True),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancel_reason", sa.String(length=64), nullable=True),
        sa.Column("cancellation_outcome", sa.String(length=64), nullable=True),
        sa.Column("cancel_idempotency_key", sa.String(length=128), nullable=True),
        sa.Column("version", sa.Integer(), nullable=False),
        *_created_updated(),
        sa.CheckConstraint(
            "status in ('pending_payment', 'confirmed', 'cancelled', 'attended', 'absent', "
            "'expired')",
            name="ck_studio_bookings_status",
        ),
        sa.CheckConstraint(
            "status <> 'pending_payment' OR expires_at IS NOT NULL",
            name="ck_studio_bookings_pending_expiry",
        ),
        sa.CheckConstraint(
            "settlement_type IS NULL OR settlement_type in ('free', 'payment', 'pass')",
            name="ck_studio_bookings_settlement_type",
        ),
        sa.CheckConstraint("version > 0", name="ck_studio_bookings_version"),
        sa.ForeignKeyConstraint(["class_session_id"], ["studio_class_sessions.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "uq_studio_bookings_active_student_class",
        "studio_bookings",
        ["class_session_id", "student_user_id"],
        unique=True,
        postgresql_where=sa.text(_ACTIVE_BOOKING),
        sqlite_where=sa.text(_ACTIVE_BOOKING),
    )
    op.create_index(
        "uq_studio_bookings_student_idempotency",
        "studio_bookings",
        ["student_user_id", "idempotency_key"],
        unique=True,
    )
    op.create_index(
        "ix_studio_bookings_class_status", "studio_bookings", ["class_session_id", "status"]
    )
    op.create_index(
        "ix_studio_bookings_student_created",
        "studio_bookings",
        ["student_user_id", "created_at", "id"],
    )
    op.create_index(
        "ix_studio_bookings_pending_expiry", "studio_bookings", ["status", "expires_at"]
    )

    op.create_table(
        "studio_waitlist_entries",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("class_session_id", sa.Uuid(), nullable=False),
        sa.Column("student_user_id", sa.Uuid(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("offered_booking_id", sa.Uuid(), nullable=True),
        sa.Column("offer_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint(
            "status in ('waiting', 'offered', 'converted', 'expired', 'withdrawn')",
            name="ck_studio_waitlist_entries_status",
        ),
        sa.CheckConstraint(
            "status <> 'offered' OR (offered_booking_id IS NOT NULL "
            "AND offer_expires_at IS NOT NULL)",
            name="ck_studio_waitlist_entries_offer",
        ),
        sa.CheckConstraint("version > 0", name="ck_studio_waitlist_entries_version"),
        sa.ForeignKeyConstraint(["class_session_id"], ["studio_class_sessions.id"]),
        sa.ForeignKeyConstraint(["offered_booking_id"], ["studio_bookings.id"]),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "uq_studio_waitlist_active_student_class",
        "studio_waitlist_entries",
        ["class_session_id", "student_user_id"],
        unique=True,
        postgresql_where=sa.text(_ACTIVE_WAITLIST),
        sqlite_where=sa.text(_ACTIVE_WAITLIST),
    )
    op.create_index(
        "ix_studio_waitlist_fifo",
        "studio_waitlist_entries",
        ["class_session_id", "status", "created_at", "id"],
    )
    op.create_index(
        "ix_studio_waitlist_student_created",
        "studio_waitlist_entries",
        ["student_user_id", "created_at", "id"],
    )
    op.create_table(
        "studio_settlement_requests",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("booking_id", sa.Uuid(), nullable=False),
        sa.Column("class_cancellation_id", sa.Uuid(), nullable=True),
        sa.Column("reason", sa.String(length=32), nullable=False),
        sa.Column("compensation", sa.String(length=32), nullable=False),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error_code", sa.String(length=64), nullable=True),
        *_created_updated(),
        sa.CheckConstraint(
            "reason in ('student_cancellation', 'class_cancellation')",
            name="ck_studio_settlement_requests_reason",
        ),
        sa.CheckConstraint(
            "compensation in ('refund_payment', 'restore_pass_session', 'none')",
            name="ck_studio_settlement_requests_compensation",
        ),
        sa.CheckConstraint(
            "status in ('pending', 'accepted', 'failed')",
            name="ck_studio_settlement_requests_status",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("idempotency_key"),
    )
    op.create_index(
        "ix_studio_settlement_requests_due",
        "studio_settlement_requests",
        ["status", "next_attempt_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_studio_settlement_requests_due", table_name="studio_settlement_requests")
    op.drop_table("studio_settlement_requests")
    for index in (
        "ix_studio_waitlist_student_created",
        "ix_studio_waitlist_fifo",
        "uq_studio_waitlist_active_student_class",
    ):
        op.drop_index(index, table_name="studio_waitlist_entries")
    op.drop_table("studio_waitlist_entries")
    for index in (
        "ix_studio_bookings_pending_expiry",
        "ix_studio_bookings_student_created",
        "ix_studio_bookings_class_status",
        "uq_studio_bookings_student_idempotency",
        "uq_studio_bookings_active_student_class",
    ):
        op.drop_index(index, table_name="studio_bookings")
    op.drop_table("studio_bookings")
    with op.batch_alter_table("studio_class_sessions") as batch:
        batch.drop_constraint("ck_studio_class_sessions_price", type_="check")
        batch.drop_column("price_minor")
