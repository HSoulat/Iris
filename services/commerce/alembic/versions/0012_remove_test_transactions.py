"""Remove the test-transaction marker (feature 014: test sign-in is retired).

Drops ``commerce_payments.is_test_transaction``. The downgrade re-adds it as a non-null
boolean defaulting to false; rows are not flagged again.

Revision ID: 0012_remove_test_transactions
Revises: 0011_voucher_code_encryption
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0012_remove_test_transactions"
down_revision: str | None = "0011_voucher_code_encryption"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("commerce_payments") as batch:
        batch.drop_column("is_test_transaction")


def downgrade() -> None:
    with op.batch_alter_table("commerce_payments") as batch:
        batch.add_column(
            sa.Column(
                "is_test_transaction", sa.Boolean(), nullable=False, server_default=sa.false()
            )
        )
