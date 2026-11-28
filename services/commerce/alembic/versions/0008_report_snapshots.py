"""Feature 002 follow-up: report item snapshot, pass-ledger local dates, adjustment keys.

* ``commerce_payments.item_title`` / ``item_title_en`` / ``item_starts_at``: what was bought,
  snapshot at checkout (research §21). Existing rows stay NULL: Commerce cannot ask Studio
  from a migration, so pre-snapshot lines show an empty item (pass sales still show the
  offer name).
* ``commerce_pass_ledger_entries.local_timezone`` / ``local_date``: the studio zone and local
  date of each movement (FR-068, research §25). Existing entries are backfilled like payments
  were in 0004: with ``COMMERCE_BACKFILL_TIMEZONE``.
* ``commerce_finance_adjustments.idempotency_key``: nullable so existing rows stay as they
  are. The table is immutable on PostgreSQL, so the column is added without any UPDATE.

Revision ID: 0008_report_snapshots
Revises: 0007_voucher_attempt_limits
"""

import os
from collections.abc import Sequence
from datetime import UTC
from zoneinfo import ZoneInfo

import sqlalchemy as sa
from alembic import op

revision: str = "0008_report_snapshots"
down_revision: str | None = "0007_voucher_attempt_limits"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

BACKFILL_TIMEZONE = os.environ.get("COMMERCE_BACKFILL_TIMEZONE", "Europe/Paris")


def upgrade() -> None:
    with op.batch_alter_table("commerce_payments") as batch:
        batch.add_column(sa.Column("item_title", sa.String(length=200), nullable=True))
        batch.add_column(sa.Column("item_title_en", sa.String(length=200), nullable=True))
        batch.add_column(sa.Column("item_starts_at", sa.DateTime(timezone=True), nullable=True))

    with op.batch_alter_table("commerce_pass_ledger_entries") as batch:
        batch.add_column(sa.Column("local_timezone", sa.String(length=64), nullable=True))
        batch.add_column(sa.Column("local_date", sa.Date(), nullable=True))
    zone = ZoneInfo(BACKFILL_TIMEZONE)
    bind = op.get_bind()
    entries = sa.table(
        "commerce_pass_ledger_entries",
        sa.column("id", sa.Uuid()),
        sa.column("created_at", sa.DateTime(timezone=True)),
        sa.column("local_timezone", sa.String()),
        sa.column("local_date", sa.Date()),
    )
    for row in bind.execute(sa.select(entries.c.id, entries.c.created_at)).all():
        created = row.created_at
        created = created.replace(tzinfo=UTC) if created.tzinfo is None else created
        bind.execute(
            entries.update()
            .where(entries.c.id == row.id)
            .values(local_timezone=BACKFILL_TIMEZONE, local_date=created.astimezone(zone).date())
        )
    with op.batch_alter_table("commerce_pass_ledger_entries") as batch:
        batch.alter_column("local_timezone", existing_type=sa.String(length=64), nullable=False)
        batch.alter_column("local_date", existing_type=sa.Date(), nullable=False)
        batch.create_index("ix_commerce_pass_ledger_local_date", ["local_date"])

    with op.batch_alter_table("commerce_finance_adjustments") as batch:
        batch.add_column(sa.Column("idempotency_key", sa.String(length=128), nullable=True))
        batch.create_check_constraint(
            "ck_commerce_finance_adjustments_key",
            "idempotency_key IS NULL OR length(idempotency_key) BETWEEN 16 AND 128",
        )
        batch.create_unique_constraint("uq_commerce_finance_adjustments_key", ["idempotency_key"])


def downgrade() -> None:
    with op.batch_alter_table("commerce_finance_adjustments") as batch:
        batch.drop_constraint("uq_commerce_finance_adjustments_key", type_="unique")
        batch.drop_constraint("ck_commerce_finance_adjustments_key", type_="check")
        batch.drop_column("idempotency_key")
    with op.batch_alter_table("commerce_pass_ledger_entries") as batch:
        batch.drop_index("ix_commerce_pass_ledger_local_date")
        batch.drop_column("local_date")
        batch.drop_column("local_timezone")
    with op.batch_alter_table("commerce_payments") as batch:
        batch.drop_column("item_starts_at")
        batch.drop_column("item_title_en")
        batch.drop_column("item_title")
