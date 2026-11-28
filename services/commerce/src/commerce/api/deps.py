"""Shared commerce route dependencies and contract serializers."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import Depends, Header, HTTPException, Request
from iris_security.authorization import Principal, Role
from iris_security.http import require_principal
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from commerce.db import get_session
from commerce.models import Payment, Refund
from commerce.providers.payment_provider import PaymentProvider
from commerce.studio_client import StudioClient

IdempotencyKey = Annotated[str, Header(alias="Idempotency-Key", min_length=16, max_length=128)]
Session = Annotated[AsyncSession, Depends(get_session)]


def require_student(principal: Annotated[Principal, Depends(require_principal)]) -> Principal:
    """Purchases, passes, and payments are student-owned resources."""
    if Role.STUDENT not in principal.roles:
        raise HTTPException(status_code=403, detail="A student account is required")
    return principal


Student = Annotated[Principal, Depends(require_student)]


def payment_provider(request: Request) -> PaymentProvider:
    """Return the approved adapter or fail closed."""
    provider = getattr(request.app.state, "payment_provider", None)
    if provider is None:
        raise HTTPException(status_code=503, detail="Payments are not configured")
    return provider


def studio_client(request: Request) -> StudioClient:
    """Wrap the configured Studio internal client."""
    return StudioClient(getattr(request.app.state, "studio_client", None))


Provider = Annotated[PaymentProvider, Depends(payment_provider)]
Studio = Annotated[StudioClient, Depends(studio_client)]


async def checkout_response(session: AsyncSession, payment: Payment) -> dict[str, Any]:
    """Serialize authoritative payment and latest refund state (Checkout contract)."""
    refund = await session.scalar(
        select(Refund)
        .where(Refund.payment_id == payment.id)
        .order_by(Refund.created_at.desc())
        .limit(1)
    )
    status = {"pending": "pending", "failed": "failed", "cancelled": "failed"}.get(
        payment.status, "confirmed"
    )
    return {
        "id": str(payment.id),
        "status": status,
        "amountMinor": payment.amount_minor,
        "currency": payment.currency,
        "refundStatus": refund.status if refund else None,
        "refundReason": refund.reason if refund else None,
        "providerRedirectUrl": payment.provider_redirect_url if status == "pending" else None,
    }


def utc(value: datetime) -> datetime:
    """Normalize naive SQLite timestamps and aware values to UTC."""
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def iso(value: datetime | None) -> str | None:
    """Render a UTC ISO-8601 instant with a Z suffix."""
    return utc(value).isoformat().replace("+00:00", "Z") if value else None


def parse_iso(value: str | None) -> datetime | None:
    """Parse an ISO-8601 instant from another service."""
    return utc(datetime.fromisoformat(value.replace("Z", "+00:00"))) if value else None
