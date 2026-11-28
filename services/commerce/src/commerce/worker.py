"""Background loop: retry Studio settlement, refunds, pass applications, and events.

Run as ``python -m commerce.worker`` in a separate Deployment from the API.
"""

import asyncio
import logging
from datetime import UTC, datetime

import httpx
from fastapi import FastAPI
from iris_events.orm import deliver_due_events
from iris_security.environment import assert_startup_configuration
from iris_security.tls import ssl_context
from sqlalchemy import select

from commerce import db
from commerce.api.pass_applications import settle_pass_application
from commerce.domain.payment_events import settle_with_studio, submit_refund
from commerce.events.outbox import OutboxEvent
from commerce.models import PassApplication, Payment, Refund
from commerce.observability import configure_logging
from commerce.providers.payment_provider import provider_from_environment
from commerce.security.setup import configure_security
from commerce.studio_client import StudioClient

logger = logging.getLogger(__name__)
_INTERVAL_SECONDS = 2.0
_BATCH = 50


async def run_once(state, provider) -> None:
    """One pass over pending settlements, due refunds, pending pass applications, events."""
    if db.session_factory is None:
        raise RuntimeError("COMMERCE_DATABASE_URL must be configured")
    studio = StudioClient(state.studio_client)
    async with db.session_factory() as session:
        payments = await session.scalars(
            select(Payment).where(Payment.settlement_status == "pending").limit(_BATCH)
        )
        for payment in list(payments):
            await settle_with_studio(session, payment, studio, provider)
            await session.commit()
        refunds = await session.scalars(
            select(Refund)
            .where(Refund.status == "pending", Refund.next_attempt_at <= datetime.now(UTC))
            .limit(_BATCH)
        )
        for refund in list(refunds):
            payment = await session.get(Payment, refund.payment_id)
            if payment is not None:
                await submit_refund(session, refund, payment, provider)
                await session.commit()
        applications = await session.scalars(
            select(PassApplication).where(PassApplication.status == "pending").limit(_BATCH)
        )
        for application in list(applications):
            await settle_pass_application(session, application, studio)
    if state.notifications_client is not None:
        async with db.session_factory() as session:
            await deliver_due_events(session, OutboxEvent, state.notifications_client)


async def main() -> None:
    assert_startup_configuration(logger)
    configure_logging()
    holder = FastAPI()
    provider = provider_from_environment()
    if provider is None:
        raise RuntimeError("PAYMENT_PROVIDER must be configured for the commerce worker")
    async with httpx.AsyncClient(timeout=5, trust_env=False, verify=ssl_context()) as http_client:
        configure_security(holder, http_client)
        while True:
            try:
                await run_once(holder.state, provider)
            except Exception:
                logger.exception("Commerce worker iteration failed")
            await asyncio.sleep(_INTERVAL_SECONDS)


if __name__ == "__main__":
    asyncio.run(main())
