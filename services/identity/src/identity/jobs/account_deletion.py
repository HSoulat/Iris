"""Scheduled job: ``python -m identity.jobs.account_deletion`` (every 5 minutes, a CronJob).

Advances student account deletions (research §16): calls commerce, studio, and notifications
in order with exponential backoff, then removes the profile. Requests stalled after eight
attempts on a step are left for the owner (attention item `account_deletion_stalled`).
"""

import asyncio
import logging

import httpx
from iris_events import ClientCredentialsTokenProvider, internal_client_from_environment
from iris_observability.logging import configure_logging
from iris_security.environment import assert_startup_configuration
from iris_security.tls import ssl_context

from identity import db
from identity.domain.account_deletion import process_open_requests
from identity.models.deletion import DELETION_STEPS

logger = logging.getLogger(__name__)


async def main() -> int:
    assert_startup_configuration(logger)
    configure_logging()
    if db.session_factory is None:
        raise RuntimeError("IDENTITY_DATABASE_URL must be configured")
    async with httpx.AsyncClient(timeout=10, trust_env=False, verify=ssl_context()) as http:
        provider = ClientCredentialsTokenProvider.from_environment(http)
        clients = {
            step: internal_client_from_environment(step.upper(), provider, http)
            for step in DELETION_STEPS
        }
        async with db.session_factory() as session:
            completed = await process_open_requests(session, clients)
    logger.info("Processed account deletions", extra={"completed": completed})
    return completed


if __name__ == "__main__":
    asyncio.run(main())
