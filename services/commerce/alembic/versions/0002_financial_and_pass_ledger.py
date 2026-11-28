"""Add payments, refunds, provider events, passes, and the pass ledger

Revision ID: 0002_financial_and_pass_ledger
Revises: 0001_commerce_outbox
Create Date: 2026-10-11 19:46:37.968680
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0002_financial_and_pass_ledger"
down_revision: str | None = "0001_commerce_outbox"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "commerce_payments",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("student_user_id", sa.Uuid(), nullable=False),
        sa.Column("purchase_type", sa.String(length=32), nullable=False),
        sa.Column("purchase_reference", sa.Uuid(), nullable=False),
        sa.Column("provider", sa.String(length=32), nullable=False),
        sa.Column("provider_payment_id", sa.String(length=255), nullable=True),
        sa.Column("provider_redirect_url", sa.String(length=2048), nullable=True),
        sa.Column("amount_minor", sa.Integer(), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("status", sa.String(length=24), nullable=False),
        sa.Column("settlement_status", sa.String(length=16), nullable=True),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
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
            "purchase_type in ('class_booking', 'session_pass')",
            name="ck_commerce_payments_purchase_type",
        ),
        sa.CheckConstraint(
            "settlement_status IS NULL OR "
            "settlement_status in ('pending', 'confirmed', 'released', 'rejected')",
            name="ck_commerce_payments_settlement_status",
        ),
        sa.CheckConstraint(
            "status in ('pending', 'confirmed', 'failed', 'cancelled', 'partially_refunded', "
            "'refunded')",
            name="ck_commerce_payments_status",
        ),
        sa.CheckConstraint("amount_minor >= 0", name="ck_commerce_payments_amount"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "provider", "provider_payment_id", name="uq_commerce_payments_provider"
        ),
        sa.UniqueConstraint(
            "student_user_id", "idempotency_key", name="uq_commerce_payments_idempotency"
        ),
    )
    op.create_index(
        "ix_commerce_payments_settlement_due",
        "commerce_payments",
        ["settlement_status"],
        unique=False,
    )
    op.create_index(
        "uq_commerce_payments_active_purchase",
        "commerce_payments",
        ["purchase_type", "purchase_reference"],
        unique=True,
        postgresql_where=sa.text(
            "status IN ('pending', 'confirmed', 'partially_refunded') AND purchase_type = "
            "'class_booking'"
        ),
        sqlite_where=sa.text(
            "status IN ('pending', 'confirmed', 'partially_refunded') AND purchase_type = "
            "'class_booking'"
        ),
    )
    op.create_table(
        "commerce_provider_events",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("provider", sa.String(length=32), nullable=False),
        sa.Column("provider_event_id", sa.String(length=255), nullable=False),
        sa.Column("event_type", sa.String(length=64), nullable=False),
        sa.Column(
            "received_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("(CURRENT_TIMESTAMP)"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("provider", "provider_event_id", name="uq_commerce_provider_events"),
    )
    op.create_table(
        "commerce_refunds",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("payment_id", sa.Uuid(), nullable=False),
        sa.Column("amount_minor", sa.Integer(), nullable=False),
        sa.Column("reason", sa.String(length=48), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("provider_refund_id", sa.String(length=255), nullable=True),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error_code", sa.String(length=64), nullable=True),
        sa.Column("version", sa.Integer(), nullable=False),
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
            "reason in ('student_cancellation', 'class_cancellation', "
            "'late_payment_after_reservation_expiry', 'unused_pass')",
            name="ck_commerce_refunds_reason",
        ),
        sa.CheckConstraint(
            "status in ('pending', 'succeeded', 'failed')", name="ck_commerce_refunds_status"
        ),
        sa.CheckConstraint("amount_minor > 0", name="ck_commerce_refunds_amount"),
        sa.ForeignKeyConstraint(
            ["payment_id"],
            ["commerce_payments.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("idempotency_key"),
    )
    op.create_index("ix_commerce_refunds_payment", "commerce_refunds", ["payment_id"], unique=False)
    op.create_index(
        "ix_commerce_refunds_retry", "commerce_refunds", ["status", "next_attempt_at"], unique=False
    )
    op.create_table(
        "commerce_student_passes",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("offer_id", sa.Uuid(), nullable=True),
        sa.Column("student_user_id", sa.Uuid(), nullable=False),
        sa.Column("payment_id", sa.Uuid(), nullable=True),
        sa.Column("purchased_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("valid_from", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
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
            "status in ('active', 'exhausted', 'expired', 'refunded', 'revoked')",
            name="ck_commerce_student_passes_status",
        ),
        sa.CheckConstraint("expires_at > valid_from", name="ck_commerce_student_passes_validity"),
        sa.ForeignKeyConstraint(
            ["payment_id"],
            ["commerce_payments.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("payment_id"),
    )
    op.create_index(
        "ix_commerce_student_passes_student",
        "commerce_student_passes",
        ["student_user_id", "status"],
        unique=False,
    )
    op.create_table(
        "commerce_pass_applications",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("booking_id", sa.Uuid(), nullable=False),
        sa.Column("student_pass_id", sa.Uuid(), nullable=False),
        sa.Column("student_user_id", sa.Uuid(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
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
            "status in ('pending', 'confirmed', 'rejected', 'restored')",
            name="ck_commerce_pass_applications_status",
        ),
        sa.ForeignKeyConstraint(
            ["student_pass_id"],
            ["commerce_student_passes.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "uq_commerce_pass_applications_active_booking",
        "commerce_pass_applications",
        ["booking_id"],
        unique=True,
        postgresql_where=sa.text("status IN ('pending', 'confirmed')"),
        sqlite_where=sa.text("status IN ('pending', 'confirmed')"),
    )
    op.create_index(
        "uq_commerce_pass_applications_idempotency",
        "commerce_pass_applications",
        ["student_user_id", "idempotency_key"],
        unique=True,
    )
    op.create_table(
        "commerce_pass_ledger_entries",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("student_pass_id", sa.Uuid(), nullable=False),
        sa.Column("booking_reference", sa.Uuid(), nullable=True),
        sa.Column("class_cancellation_reference", sa.Uuid(), nullable=True),
        sa.Column("entry_type", sa.String(length=16), nullable=False),
        sa.Column("session_delta", sa.Integer(), nullable=False),
        sa.Column("idempotency_key", sa.String(length=160), nullable=False),
        sa.Column("created_by", sa.String(length=64), nullable=False),
        sa.Column("reason", sa.String(length=64), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "(entry_type = 'grant' AND session_delta > 0) OR (entry_type = 'consume' AND "
            "session_delta = -1) OR (entry_type = 'restore' AND session_delta = 1) OR "
            "(entry_type = 'refund' AND session_delta <= 0) OR (entry_type = 'adjustment' AND "
            "session_delta <> 0)",
            name="ck_commerce_pass_ledger_delta",
        ),
        sa.CheckConstraint(
            "entry_type in ('grant', 'consume', 'restore', 'refund', 'adjustment')",
            name="ck_commerce_pass_ledger_entry_type",
        ),
        sa.ForeignKeyConstraint(
            ["student_pass_id"],
            ["commerce_student_passes.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("idempotency_key"),
    )
    op.create_index(
        "ix_commerce_pass_ledger_pass",
        "commerce_pass_ledger_entries",
        ["student_pass_id", "created_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_commerce_pass_ledger_pass", table_name="commerce_pass_ledger_entries")
    op.drop_table("commerce_pass_ledger_entries")
    op.drop_index(
        "uq_commerce_pass_applications_idempotency", table_name="commerce_pass_applications"
    )
    op.drop_index(
        "uq_commerce_pass_applications_active_booking",
        table_name="commerce_pass_applications",
        postgresql_where=sa.text("status IN ('pending', 'confirmed')"),
        sqlite_where=sa.text("status IN ('pending', 'confirmed')"),
    )
    op.drop_table("commerce_pass_applications")
    op.drop_index("ix_commerce_student_passes_student", table_name="commerce_student_passes")
    op.drop_table("commerce_student_passes")
    op.drop_index("ix_commerce_refunds_retry", table_name="commerce_refunds")
    op.drop_index("ix_commerce_refunds_payment", table_name="commerce_refunds")
    op.drop_table("commerce_refunds")
    op.drop_table("commerce_provider_events")
    op.drop_index(
        "uq_commerce_payments_active_purchase",
        table_name="commerce_payments",
        postgresql_where=sa.text(
            "status IN ('pending', 'confirmed', 'partially_refunded') AND purchase_type = "
            "'class_booking'"
        ),
        sqlite_where=sa.text(
            "status IN ('pending', 'confirmed', 'partially_refunded') AND purchase_type = "
            "'class_booking'"
        ),
    )
    op.drop_index("ix_commerce_payments_settlement_due", table_name="commerce_payments")
    op.drop_table("commerce_payments")
