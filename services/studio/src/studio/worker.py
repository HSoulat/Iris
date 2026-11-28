"""Background loop: expire overdue reservations, dispatch settlements, deliver events.

Run as ``python -m studio.worker`` in a separate Deployment from the API.
"""

import asyncio
import logging

import httpx
from fastapi import FastAPI
from iris_events.orm import deliver_due_events
from iris_security.environment import assert_startup_configuration
from iris_security.tls import ssl_context

from studio import db
from studio.domain.bookings import expire_all_overdue
from studio.domain.class_cancellation import refresh_cancellation_progress
from studio.domain.settlement_dispatch import dispatch_due
from studio.events.outbox import OutboxEvent
from studio.observability import configure_logging
from studio.security.setup import configure_security

logger = logging.getLogger(__name__)
_INTERVAL_SECONDS = 2.0


async def run_once(state) -> None:
    """One pass; each step commits independently so one failure does not block others."""
    if db.session_factory is None:
        raise RuntimeError("STUDIO_DATABASE_URL must be configured")
    async with db.session_factory() as session:
        await expire_all_overdue(session)
        await session.commit()
    if state.commerce_client is not None:
        async with db.session_factory() as session:
            await dispatch_due(session, state.commerce_client)
    async with db.session_factory() as session:
        await refresh_cancellation_progress(session)
    if state.notifications_client is not None:
        async with db.session_factory() as session:
            await deliver_due_events(session, OutboxEvent, state.notifications_client)


async def main() -> None:
    assert_startup_configuration(logger)
    configure_logging()
    holder = FastAPI()
    async with httpx.AsyncClient(timeout=5, trust_env=False, verify=ssl_context()) as http_client:
        configure_security(holder, http_client)
        while True:
            try:
                await run_once(holder.state)
            except Exception:
                logger.exception("Studio worker iteration failed")
            await asyncio.sleep(_INTERVAL_SECONDS)


if __name__ == "__main__":
    asyncio.run(main())
