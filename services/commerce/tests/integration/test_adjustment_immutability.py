"""Finance adjustments are immutable in PostgreSQL (FR-067): a trigger refuses UPDATE and
DELETE. SQLite test databases rely on the absence of any update or delete code path."""

import asyncio
import os
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import create_async_engine

POSTGRES_URL = os.environ.get("COMMERCE_TEST_POSTGRES_URL")
ALEMBIC_INI = Path(__file__).parents[2] / "alembic.ini"

pytestmark = pytest.mark.skipif(not POSTGRES_URL, reason="COMMERCE_TEST_POSTGRES_URL is not set")


@pytest.fixture
def migrated(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("COMMERCE_DATABASE_URL", POSTGRES_URL)
    config = Config(str(ALEMBIC_INI))
    command.downgrade(config, "base")
    command.upgrade(config, "head")
    yield POSTGRES_URL
    command.downgrade(config, "base")


def test_adjustments_refuse_update_and_delete(migrated: str) -> None:
    asyncio.run(_scenario(migrated))


async def _scenario(migrated: str) -> None:
    engine = create_async_engine(migrated)
    payment_id, adjustment_id = uuid4(), uuid4()
    async with engine.begin() as connection:
        await connection.execute(
            text(
                "INSERT INTO commerce_payments (id, student_user_id, purchase_type, "
                "purchase_reference, provider, amount_minor, discount_minor, currency, status, "
                "idempotency_key, version, reference, vat_status, local_timezone) VALUES "
                "(:id, :id, 'class_booking', :id, 'sandbox', 2000, 0, 'EUR', 'confirmed', 'k', "
                "1, 'PAY-20261001-AAAAAA', 'exempt', 'Europe/Paris')"
            ),
            {"id": payment_id},
        )
        await connection.execute(
            text(
                "INSERT INTO commerce_finance_adjustments (id, reference, payment_id, "
                "amount_minor, reason, vat_status, local_timezone, local_date, recorded_at, "
                "recorded_by_user_id) VALUES (:id, 'ADJ-20261001-AAAAAA', :payment, -200, "
                "'Rounding correction', 'exempt', 'Europe/Paris', :day, :now, :id)"
            ),
            {
                "id": adjustment_id,
                "payment": payment_id,
                "day": datetime(2026, 10, 1).date(),
                "now": datetime.now(UTC),
            },
        )
    for statement in (
        "UPDATE commerce_finance_adjustments SET amount_minor = -100 WHERE id = :id",
        "DELETE FROM commerce_finance_adjustments WHERE id = :id",
    ):
        with pytest.raises(DBAPIError, match="immutable"):
            async with engine.begin() as connection:
                await connection.execute(text(statement), {"id": adjustment_id})
    await engine.dispose()
