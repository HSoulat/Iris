"""Feature 002: VAT settings and snapshots, report dates and references, local dates, owner
partial refunds, immutable finance adjustments, and payment-party snapshots.

Revision ID: 0004_finance_vat
Revises: 0003_pass_offers_and_vouchers
"""

import os
from collections.abc import Sequence
from datetime import UTC, datetime
from uuid import uuid4
from zoneinfo import ZoneInfo

import sqlalchemy as sa
from alembic import op

revision: str = "0004_finance_vat"
down_revision: str | None = "0003_pass_offers_and_vouchers"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

# CHECK passes on NULL, so every rate test states IS NOT NULL explicitly.
# Existing rows predate per-transaction time zones. Commerce cannot ask studio during a
# migration, so the operator states the studio time zone in force (configuration.md).
BACKFILL_TIMEZONE = os.environ.get("COMMERCE_BACKFILL_TIMEZONE", "Europe/Paris")

_VAT_SNAPSHOT = (
    "(vat_status = 'exempt' AND vat_rate_bp IS NULL) OR "
    "(vat_status = 'registered' AND vat_rate_bp IS NOT NULL AND vat_rate_bp BETWEEN 1 AND 10000)"
)
_REFUND_REASONS_BEFORE = (
    "reason in ('student_cancellation', 'class_cancellation', "
    "'late_payment_after_reservation_expiry', 'unused_pass')"
)
_REFUND_REASONS_AFTER = (
    "reason in ('student_cancellation', 'class_cancellation', "
    "'late_payment_after_reservation_expiry', 'unused_pass', 'owner_partial')"
)
_CONFIRMED_ONCE = ("confirmed", "partially_refunded", "refunded")

_IMMUTABLE_FUNCTION = """
CREATE FUNCTION commerce_refuse_adjustment_change() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'commerce finance adjustments are immutable';
END
$$ LANGUAGE plpgsql
"""
_IMMUTABLE_TRIGGER = """
CREATE TRIGGER trg_commerce_finance_adjustments_immutable
BEFORE UPDATE OR DELETE ON commerce_finance_adjustments
FOR EACH ROW EXECUTE FUNCTION commerce_refuse_adjustment_change()
"""


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def _vat_columns() -> list[sa.Column]:
    return [
        sa.Column("vat_status", sa.String(length=16), nullable=True),
        sa.Column("vat_rate_bp", sa.Integer(), nullable=True),
        sa.Column("local_timezone", sa.String(length=64), nullable=True),
        sa.Column("local_date", sa.Date(), nullable=True),
    ]


def _backfill() -> None:
    bind = op.get_bind()
    zone = ZoneInfo(BACKFILL_TIMEZONE)
    payments = sa.table(
        "commerce_payments",
        sa.column("id", sa.Uuid()),
        sa.column("status", sa.String()),
        sa.column("created_at", sa.DateTime(timezone=True)),
        sa.column("updated_at", sa.DateTime(timezone=True)),
        sa.column("confirmed_at", sa.DateTime(timezone=True)),
        sa.column("reference", sa.String()),
        sa.column("vat_status", sa.String()),
        sa.column("local_timezone", sa.String()),
        sa.column("local_date", sa.Date()),
    )
    used: set[str] = set()
    for row in bind.execute(
        sa.select(payments.c.id, payments.c.status, payments.c.created_at, payments.c.updated_at)
    ).all():
        created = _utc(row.created_at).astimezone(zone)
        reference = f"PAY-{created:%Y%m%d}-{row.id.hex[:6].upper()}"
        while reference in used:
            reference = f"PAY-{created:%Y%m%d}-{uuid4().hex[:6].upper()}"
        used.add(reference)
        confirmed_at = _utc(row.updated_at) if row.status in _CONFIRMED_ONCE else None
        bind.execute(
            payments.update()
            .where(payments.c.id == row.id)
            .values(
                reference=reference,
                vat_status="exempt",
                local_timezone=BACKFILL_TIMEZONE,
                confirmed_at=confirmed_at,
                local_date=confirmed_at.astimezone(zone).date() if confirmed_at else None,
            )
        )

    refunds = sa.table(
        "commerce_refunds",
        sa.column("id", sa.Uuid()),
        sa.column("status", sa.String()),
        sa.column("updated_at", sa.DateTime(timezone=True)),
        sa.column("completed_at", sa.DateTime(timezone=True)),
        sa.column("vat_status", sa.String()),
        sa.column("local_timezone", sa.String()),
        sa.column("local_date", sa.Date()),
    )
    for row in bind.execute(sa.select(refunds.c.id, refunds.c.status, refunds.c.updated_at)).all():
        completed_at = _utc(row.updated_at) if row.status == "succeeded" else None
        bind.execute(
            refunds.update()
            .where(refunds.c.id == row.id)
            .values(
                vat_status="exempt",
                local_timezone=BACKFILL_TIMEZONE,
                completed_at=completed_at,
                local_date=completed_at.astimezone(zone).date() if completed_at else None,
            )
        )


def upgrade() -> None:
    with op.batch_alter_table("commerce_payments") as batch:
        batch.add_column(sa.Column("confirmed_at", sa.DateTime(timezone=True), nullable=True))
        batch.add_column(sa.Column("reference", sa.String(length=32), nullable=True))
        for column in _vat_columns():
            batch.add_column(column)
    with op.batch_alter_table("commerce_refunds") as batch:
        batch.add_column(sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True))
        batch.add_column(
            sa.Column("policy_override", sa.Boolean(), nullable=False, server_default=sa.false())
        )
        batch.add_column(sa.Column("note", sa.String(length=500), nullable=True))
        for column in _vat_columns():
            batch.add_column(column)

    _backfill()

    with op.batch_alter_table("commerce_payments") as batch:
        batch.alter_column("reference", existing_type=sa.String(length=32), nullable=False)
        batch.alter_column("vat_status", existing_type=sa.String(length=16), nullable=False)
        batch.alter_column("local_timezone", existing_type=sa.String(length=64), nullable=False)
        batch.create_unique_constraint("uq_commerce_payments_reference", ["reference"])
        batch.create_check_constraint("ck_commerce_payments_vat", _VAT_SNAPSHOT)
        batch.create_index("ix_commerce_payments_local_date", ["local_date"])
    with op.batch_alter_table("commerce_refunds") as batch:
        batch.alter_column("vat_status", existing_type=sa.String(length=16), nullable=False)
        batch.alter_column("local_timezone", existing_type=sa.String(length=64), nullable=False)
        batch.drop_constraint("ck_commerce_refunds_reason", type_="check")
        batch.create_check_constraint("ck_commerce_refunds_reason", _REFUND_REASONS_AFTER)
        batch.create_check_constraint("ck_commerce_refunds_vat", _VAT_SNAPSHOT)
        batch.create_check_constraint(
            "ck_commerce_refunds_note",
            "(note IS NULL OR length(note) BETWEEN 1 AND 500) AND "
            "(reason <> 'owner_partial' OR note IS NOT NULL)",
        )
        batch.create_index("ix_commerce_refunds_local_date", ["local_date"])

    vat_settings = op.create_table(
        "commerce_vat_settings",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("rate_bp", sa.Integer(), nullable=True),
        sa.Column("effective_from", sa.DateTime(timezone=True), nullable=False),
        sa.Column("set_by_user_id", sa.Uuid(), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint(
            "(status = 'exempt' AND rate_bp IS NULL) OR "
            "(status = 'registered' AND rate_bp IS NOT NULL AND rate_bp BETWEEN 1 AND 10000)",
            name="ck_commerce_vat_settings_rate",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_commerce_vat_settings_effective", "commerce_vat_settings", ["effective_from"]
    )
    # Seeded exempt and in force since before any payment (data-model VatSetting).
    op.bulk_insert(
        vat_settings,
        [
            {
                "id": uuid4(),
                "status": "exempt",
                "rate_bp": None,
                "effective_from": datetime(2000, 1, 1, tzinfo=UTC),
                "set_by_user_id": None,
            }
        ],
    )

    op.create_table(
        "commerce_finance_adjustments",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("reference", sa.String(length=32), nullable=False),
        sa.Column("payment_id", sa.Uuid(), nullable=False),
        sa.Column("amount_minor", sa.Integer(), nullable=False),
        sa.Column("reason", sa.String(length=500), nullable=False),
        sa.Column("vat_status", sa.String(length=16), nullable=False),
        sa.Column("vat_rate_bp", sa.Integer(), nullable=True),
        sa.Column("local_timezone", sa.String(length=64), nullable=False),
        sa.Column("local_date", sa.Date(), nullable=False),
        sa.Column("recorded_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("recorded_by_user_id", sa.Uuid(), nullable=False),
        sa.CheckConstraint("amount_minor <> 0", name="ck_commerce_finance_adjustments_amount"),
        sa.CheckConstraint(
            "length(reason) BETWEEN 1 AND 500", name="ck_commerce_finance_adjustments_reason"
        ),
        sa.CheckConstraint(_VAT_SNAPSHOT, name="ck_commerce_finance_adjustments_vat"),
        sa.ForeignKeyConstraint(["payment_id"], ["commerce_payments.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("reference", name="uq_commerce_finance_adjustments_reference"),
    )
    op.create_index(
        "ix_commerce_finance_adjustments_local_date",
        "commerce_finance_adjustments",
        ["local_date"],
    )
    op.create_index(
        "ix_commerce_finance_adjustments_payment", "commerce_finance_adjustments", ["payment_id"]
    )
    if op.get_bind().dialect.name == "postgresql":
        op.execute(_IMMUTABLE_FUNCTION)
        op.execute(_IMMUTABLE_TRIGGER)

    op.create_table(
        "commerce_payment_party_snapshots",
        sa.Column("student_user_id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=200), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=False),
        sa.Column("retain_until", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.PrimaryKeyConstraint("student_user_id"),
    )
    op.create_index(
        "ix_commerce_payment_party_snapshots_retain",
        "commerce_payment_party_snapshots",
        ["retain_until"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_commerce_payment_party_snapshots_retain",
        table_name="commerce_payment_party_snapshots",
    )
    op.drop_table("commerce_payment_party_snapshots")
    if op.get_bind().dialect.name == "postgresql":
        op.execute(
            "DROP TRIGGER IF EXISTS trg_commerce_finance_adjustments_immutable "
            "ON commerce_finance_adjustments"
        )
        op.execute("DROP FUNCTION IF EXISTS commerce_refuse_adjustment_change()")
    op.drop_index(
        "ix_commerce_finance_adjustments_payment", table_name="commerce_finance_adjustments"
    )
    op.drop_index(
        "ix_commerce_finance_adjustments_local_date", table_name="commerce_finance_adjustments"
    )
    op.drop_table("commerce_finance_adjustments")
    op.drop_index("ix_commerce_vat_settings_effective", table_name="commerce_vat_settings")
    op.drop_table("commerce_vat_settings")

    # Owner partial refunds have no meaning before this revision.
    op.execute("DELETE FROM commerce_refunds WHERE reason = 'owner_partial'")
    with op.batch_alter_table("commerce_refunds") as batch:
        batch.drop_index("ix_commerce_refunds_local_date")
        batch.drop_constraint("ck_commerce_refunds_note", type_="check")
        batch.drop_constraint("ck_commerce_refunds_vat", type_="check")
        batch.drop_constraint("ck_commerce_refunds_reason", type_="check")
        batch.create_check_constraint("ck_commerce_refunds_reason", _REFUND_REASONS_BEFORE)
        for name in ("local_date", "local_timezone", "vat_rate_bp", "vat_status"):
            batch.drop_column(name)
        batch.drop_column("note")
        batch.drop_column("policy_override")
        batch.drop_column("completed_at")
    with op.batch_alter_table("commerce_payments") as batch:
        batch.drop_index("ix_commerce_payments_local_date")
        batch.drop_constraint("ck_commerce_payments_vat", type_="check")
        batch.drop_constraint("uq_commerce_payments_reference", type_="unique")
        for name in ("local_date", "local_timezone", "vat_rate_bp", "vat_status"):
            batch.drop_column(name)
        batch.drop_column("reference")
        batch.drop_column("confirmed_at")
