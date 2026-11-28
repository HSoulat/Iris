"""Feature 003 (FR-008a): mark payments made by development/test accounts.

Revision ID: 0005_test_transactions
Revises: 0004_finance_vat

Feature 002's `0004_finance_vat` landed first, so this chains after it.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0005_test_transactions"
down_revision: str | None = "0004_finance_vat"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("commerce_payments") as batch:
        batch.add_column(
            sa.Column(
                "is_test_transaction", sa.Boolean(), nullable=False, server_default=sa.false()
            )
        )


def downgrade() -> None:
    with op.batch_alter_table("commerce_payments") as batch:
        batch.drop_column("is_test_transaction")
