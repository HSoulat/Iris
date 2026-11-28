"""Indexes behind admin list search, filters and cursor pages (feature 002, T110, FR-028).

Pass offers: ``lower(name)`` prefix search and ``(status, created_at, id)``. Vouchers:
``(status, created_at, id)``. Finance adjustments: ``lower(reference)`` and the
``(recorded_at, id)`` page order. Indexes only; the adjustments table stays immutable.

Revision ID: 0009_admin_list_indexes
Revises: 0008_report_snapshots
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0009_admin_list_indexes"
down_revision: str | None = "0008_report_snapshots"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_INDEXES = (
    ("ix_commerce_pass_offers_name_lower", "commerce_pass_offers", [sa.text("lower(name)")]),
    (
        "ix_commerce_pass_offers_admin_order",
        "commerce_pass_offers",
        ["status", "created_at", "id"],
    ),
    (
        "ix_commerce_voucher_offers_admin_order",
        "commerce_voucher_offers",
        ["status", "created_at", "id"],
    ),
    (
        "ix_commerce_finance_adjustments_reference_lower",
        "commerce_finance_adjustments",
        [sa.text("lower(reference)")],
    ),
    (
        "ix_commerce_finance_adjustments_recorded",
        "commerce_finance_adjustments",
        ["recorded_at", "id"],
    ),
)


def upgrade() -> None:
    for name, table, columns in _INDEXES:
        op.create_index(name, table, columns)


def downgrade() -> None:
    for name, table, _ in reversed(_INDEXES):
        op.drop_index(name, table_name=table)
