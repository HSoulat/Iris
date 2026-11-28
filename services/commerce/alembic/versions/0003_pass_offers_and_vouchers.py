"""Add pass offers, voucher offers, redemptions, and payment discounts.

Revision ID: 0003_pass_offers_and_vouchers
Revises: 0002_financial_and_pass_ledger
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0003_pass_offers_and_vouchers"
down_revision: str | None = "0002_financial_and_pass_ledger"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "commerce_pass_offers",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("description", sa.String(length=2000), nullable=False),
        sa.Column("session_count", sa.Integer(), nullable=False),
        sa.Column("validity_days", sa.Integer(), nullable=False),
        sa.Column("price_minor", sa.Integer(), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("eligibility", sa.String(length=32), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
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
            "status in ('draft', 'published', 'archived')", name="ck_commerce_pass_offers_status"
        ),
        sa.CheckConstraint(
            "currency = upper(currency) AND length(currency) = 3",
            name="ck_commerce_pass_offers_currency",
        ),
        sa.CheckConstraint("price_minor >= 0", name="ck_commerce_pass_offers_price"),
        sa.CheckConstraint("session_count > 0", name="ck_commerce_pass_offers_sessions"),
        sa.CheckConstraint("validity_days > 0", name="ck_commerce_pass_offers_validity"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_table(
        "commerce_voucher_offers",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("code_digest", sa.String(length=64), nullable=False),
        sa.Column("discount_type", sa.String(length=16), nullable=False),
        sa.Column("discount_value", sa.Integer(), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=True),
        sa.Column("eligibility", sa.String(length=16), nullable=False),
        sa.Column("valid_from", sa.DateTime(timezone=True), nullable=False),
        sa.Column("valid_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("redemption_limit", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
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
            "discount_type <> 'fixed' OR currency IS NOT NULL",
            name="ck_commerce_vouchers_fixed_currency",
        ),
        sa.CheckConstraint(
            "discount_type in ('fixed', 'percentage')", name="ck_commerce_vouchers_type"
        ),
        sa.CheckConstraint(
            "eligibility in ('all', 'class_booking', 'session_pass')",
            name="ck_commerce_vouchers_eligibility",
        ),
        sa.CheckConstraint("status in ('active', 'inactive')", name="ck_commerce_vouchers_status"),
        sa.CheckConstraint(
            "discount_value > 0 AND discount_value <= 10000", name="ck_commerce_vouchers_value"
        ),
        sa.CheckConstraint("redemption_limit > 0", name="ck_commerce_vouchers_limit"),
        sa.CheckConstraint(
            "valid_until IS NULL OR valid_until > valid_from", name="ck_commerce_vouchers_validity"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("code_digest"),
    )
    op.create_table(
        "commerce_voucher_redemptions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("voucher_offer_id", sa.Uuid(), nullable=False),
        sa.Column("student_user_id", sa.Uuid(), nullable=False),
        sa.Column("payment_id", sa.Uuid(), nullable=False),
        sa.Column("discount_minor", sa.Integer(), nullable=False),
        sa.Column("currency", sa.String(length=3), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("redeemed_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "status in ('reserved', 'redeemed', 'released')",
            name="ck_commerce_voucher_redemptions_status",
        ),
        sa.CheckConstraint("discount_minor >= 0", name="ck_commerce_voucher_redemptions_amount"),
        sa.ForeignKeyConstraint(
            ["payment_id"],
            ["commerce_payments.id"],
        ),
        sa.ForeignKeyConstraint(
            ["voucher_offer_id"],
            ["commerce_voucher_offers.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("payment_id", name="uq_commerce_voucher_redemptions_payment"),
    )
    op.create_index(
        "ix_commerce_voucher_redemptions_offer",
        "commerce_voucher_redemptions",
        ["voucher_offer_id", "status"],
        unique=False,
    )
    op.add_column(
        "commerce_payments",
        sa.Column("discount_minor", sa.Integer(), server_default="0", nullable=False),
    )
    with op.batch_alter_table("commerce_student_passes") as batch:
        batch.create_foreign_key(
            "fk_commerce_student_passes_offer", "commerce_pass_offers", ["offer_id"], ["id"]
        )


def downgrade() -> None:
    with op.batch_alter_table("commerce_student_passes") as batch:
        batch.drop_constraint("fk_commerce_student_passes_offer", type_="foreignkey")
    op.drop_column("commerce_payments", "discount_minor")
    op.drop_index(
        "ix_commerce_voucher_redemptions_offer", table_name="commerce_voucher_redemptions"
    )
    op.drop_table("commerce_voucher_redemptions")
    op.drop_table("commerce_voucher_offers")
    op.drop_table("commerce_pass_offers")
