"""Store the readable voucher code and retire vouchers created before it (feature 007, T068).

Adds nullable ``code_display`` (the normalised code, FR-021, FR-022) with an index for the
owner's search. Vouchers without a stored code cannot be shown, so they are retired
(FR-021a): ``status = inactive`` and ``code_digest = 'retired:<id>'``, which frees the code for
a new voucher and keeps the unique constraint on ``code_digest``. Redemptions and purchases are
untouched. The downgrade drops the column and leaves the rows retired.

Revision ID: 0010_voucher_code_display
Revises: 0009_admin_list_indexes
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0010_voucher_code_display"
down_revision: str | None = "0009_admin_list_indexes"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_INDEX = "ix_commerce_voucher_offers_code_display"


def upgrade() -> None:
    op.add_column(
        "commerce_voucher_offers",
        sa.Column("code_display", sa.String(length=64), nullable=True),
    )
    op.create_index(_INDEX, "commerce_voucher_offers", ["code_display"])
    # Portable: CAST works on SQLite and PostgreSQL (uuid column).
    op.execute(
        "UPDATE commerce_voucher_offers "
        "SET status = 'inactive', code_digest = 'retired:' || CAST(id AS VARCHAR(36)) "
        "WHERE code_display IS NULL"
    )


def downgrade() -> None:
    op.drop_index(_INDEX, table_name="commerce_voucher_offers")
    with op.batch_alter_table("commerce_voucher_offers") as batch:
        batch.drop_column("code_display")
