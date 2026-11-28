"""Daily job: ``python -m commerce.jobs.retention_purge`` (Kubernetes CronJob, FR-061).

Deletes payer snapshots whose ``retain_until`` has passed and logs only the count.
"""

import asyncio
import logging
from datetime import UTC, datetime

from iris_security.environment import assert_startup_configuration
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from commerce import db
from commerce.models import PaymentPartySnapshot

logger = logging.getLogger(__name__)


async def purge_expired(session: AsyncSession, now: datetime | None = None) -> int:
    """Delete snapshots whose retention date is in the past; return how many went."""
    result = await session.execute(
        delete(PaymentPartySnapshot).where(
            PaymentPartySnapshot.retain_until < (now or datetime.now(UTC))
        )
    )
    await session.commit()
    return int(result.rowcount or 0)


async def main() -> int:
    assert_startup_configuration(logger)
    if db.session_factory is None:
        raise RuntimeError("COMMERCE_DATABASE_URL must be configured")
    async with db.session_factory() as session:
        deleted = await purge_expired(session)
    logger.info("Purged expired payment party snapshots", extra={"deleted": deleted})
    return deleted


if __name__ == "__main__":
    asyncio.run(main())
