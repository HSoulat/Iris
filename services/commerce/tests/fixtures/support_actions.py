"""Helpers for the owner refund support actions (retry, partial refund) and settlements."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import select

from commerce.domain.payment_events import request_refund
from commerce.main import app
from commerce.models import Payment, Refund
from commerce.providers.payment_provider import RefundSubmission, SandboxPaymentProvider

from .commerce_api import WEBHOOK_SECRET, headers, key

SETTLEMENT_PATH = "/internal/v1/commerce/booking-settlements"


class SpyProvider(SandboxPaymentProvider):
    """Sandbox provider that records refund calls and can fail or stall them."""

    def __init__(self) -> None:
        super().__init__(WEBHOOK_SECRET, "https://sandbox.example.test")
        self.refund_calls: list[dict] = []
        self.fail = False
        self.delay = 0.0

    async def refund(
        self, *, provider_payment_id: str, amount_minor: int, idempotency_key: str
    ) -> RefundSubmission:
        import asyncio

        self.refund_calls.append({"amount": amount_minor, "key": idempotency_key})
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.fail:
            raise RuntimeError("provider down")
        return await super().refund(
            provider_payment_id=provider_payment_id,
            amount_minor=amount_minor,
            idempotency_key=idempotency_key,
        )


def owner(user_id: UUID | None = None, idempotency_key: str | None = None) -> dict[str, str]:
    return headers(user_id or uuid4(), idempotency_key, roles="owner")


def allow_internal_studio_calls() -> None:
    """Bypass workload-token verification for the Studio-only settlement route."""
    from commerce.api.internal_compensation import router

    for route in router.routes:
        for dependency in route.dependant.dependencies:
            if "require_service" in getattr(dependency.call, "__qualname__", ""):
                app.dependency_overrides[dependency.call] = lambda: None


async def settled_payment(harness, price_minor: int = 2000) -> tuple[UUID, UUID, UUID]:
    """Pay a class booking through checkout and webhook; return (student, booking, payment)."""
    student = uuid4()
    booking = harness.studio.add_booking(student, price_minor=price_minor)
    checkout = await harness.client.post(
        "/api/v1/checkouts",
        json={
            "purchaseType": "class_booking",
            "purchaseReference": str(booking),
            "returnUrl": "https://app.example.test/bookings",
        },
        headers=headers(student, key()),
    )
    assert checkout.status_code == 202, checkout.text
    payment_id = UUID(checkout.json()["id"])
    async with harness.sessions() as session:
        payment = await session.get(Payment, payment_id)
    await harness.webhook("payment.succeeded", payment.provider_payment_id)
    return student, booking, payment_id


async def failed_refund(harness, payment_id: UUID, amount_minor: int, idempotency_key: str) -> UUID:
    """Seed a refund that has exhausted its attempts (status ``failed``)."""
    async with harness.sessions() as session:
        payment = await session.get(Payment, payment_id)
        refund = await request_refund(
            session,
            payment,
            reason="student_cancellation",
            idempotency_key=idempotency_key,
            amount_minor=amount_minor,
            now=datetime.now(UTC),
            studio=harness.studio,
        )
        refund.status = "failed"
        refund.attempts = 12
        refund.last_error_code = "provider_error"
        await session.commit()
        return refund.id


async def refunds_of(harness, payment_id: UUID) -> list[Refund]:
    async with harness.sessions() as session:
        return list(
            await session.scalars(
                select(Refund).where(Refund.payment_id == payment_id).order_by(Refund.created_at)
            )
        )
