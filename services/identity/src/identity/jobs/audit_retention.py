"""Scheduled job: ``python -m identity.jobs.audit_retention`` (run daily, e.g. a CronJob)."""

import asyncio
import logging

from iris_security.environment import assert_startup_configuration

from identity import db
from identity.auth.web_sign_in import purge_expired_requests
from identity.domain.security_audit import purge_expired

logger = logging.getLogger(__name__)


async def main() -> int:
    assert_startup_configuration(logger)
    if db.session_factory is None:
        raise RuntimeError("IDENTITY_DATABASE_URL must be configured")
    async with db.session_factory() as session:
        deleted = await purge_expired(session)
        requests = await purge_expired_requests(session)
        await session.commit()
    logger.info("Purged expired web sign-in requests", extra={"deleted": requests})
    logger.info("Purged expired security audit events", extra={"deleted": deleted})
    return deleted


if __name__ == "__main__":
    asyncio.run(main())
