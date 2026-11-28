"""Owner-set per-student voucher redemption limit, default 1 (feature 001 FR-012).

Revision ID: 0006_voucher_per_student_limit
Revises: 0005_test_transactions
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0006_voucher_per_student_limit"
down_revision: str | None = "0005_test_transactions"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("commerce_voucher_offers") as batch:
        batch.add_column(
            sa.Column("per_student_limit", sa.Integer(), nullable=False, server_default="1")
        )
        batch.create_check_constraint(
            "ck_commerce_vouchers_per_student_limit",
            "per_student_limit > 0 AND per_student_limit <= redemption_limit",
        )
    op.create_index(
        "ix_commerce_voucher_redemptions_student",
        "commerce_voucher_redemptions",
        ["voucher_offer_id", "student_user_id", "status"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_commerce_voucher_redemptions_student", table_name="commerce_voucher_redemptions"
    )
    with op.batch_alter_table("commerce_voucher_offers") as batch:
        batch.drop_constraint("ck_commerce_vouchers_per_student_limit", type_="check")
        batch.drop_column("per_student_limit")
