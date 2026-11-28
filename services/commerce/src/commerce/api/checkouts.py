"""Student checkout creation and authoritative checkout/payment reads."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, status
from pydantic import AnyUrl, BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from commerce.api.deps import (
    IdempotencyKey,
    Session,
    Student,
    Studio,
    checkout_response,
    parse_iso,
)
from commerce.api.vouchers import note_rejection, refuse_if_throttled
from commerce.domain.pass_lifecycle import session_pass_price
from commerce.domain.payment_events import complete_free_payment, settle_with_studio
from commerce.domain.vat import current_setting, studio_timezone
from commerce.domain.vouchers import VoucherError, apply_voucher_to_checkout
from commerce.models import PassOffer, Payment
from commerce.models.payment import new_reference
from commerce.studio_client import StudioUnavailable

router = APIRouter()


class CheckoutInput(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    purchase_type: Annotated[
        str, Field(alias="purchaseType", pattern="^(class_booking|session_pass)$")
    ]
    purchase_reference: Annotated[UUID, Field(alias="purchaseReference")]
    voucher_code: Annotated[str | None, Field(alias="voucherCode", max_length=64)] = None
    return_url: Annotated[AnyUrl, Field(alias="returnUrl")]


@router.post(
    "/checkouts",
    operation_id="createCheckout",
    status_code=status.HTTP_202_ACCEPTED,
    tags=["Commerce"],
)
async def create_checkout(
    body: CheckoutInput,
    principal: Student,
    session: Session,
    studio: Studio,
    idempotency_key: IdempotencyKey,
    request: Request,
) -> dict[str, Any]:
    """Start the single checkout for an owned pending booking or a published pass offer.

    An order whose final amount is 0 (a 0 EUR pass, or a voucher covering the whole price)
    never reaches a payment provider: it completes at once with provider ``free``.
    """
    provider = getattr(request.app.state, "payment_provider", None)
    caller = await refuse_if_throttled(request, session, principal) if body.voucher_code else None
    existing = await session.scalar(
        select(Payment).where(
            Payment.student_user_id == principal.user_id,
            Payment.idempotency_key == idempotency_key,
        )
    )
    if existing is not None:
        if (
            existing.purchase_type != body.purchase_type
            or existing.purchase_reference != body.purchase_reference
        ):
            raise HTTPException(422, "Idempotency key was used for a different request")
        return await checkout_response(session, existing)

    now = datetime.now(UTC)
    if body.purchase_type == "class_booking":
        try:
            quote = await studio.quote(body.purchase_reference)
        except StudioUnavailable:
            raise HTTPException(503, "Booking state is temporarily unavailable") from None
        if quote is None or quote.student_id != principal.user_id:
            raise HTTPException(404, "Booking not found")
        expires_at = parse_iso(quote.expires_at)
        if quote.status != "pending_payment" or expires_at is None or expires_at <= now:
            raise HTTPException(409, "Booking reservation is not pending or has expired")
        if quote.price_minor <= 0:
            raise HTTPException(409, "This booking does not require payment")
        amount, currency = quote.price_minor, quote.currency
        snapshot = {
            "item_title": quote.class_title,
            "item_title_en": quote.class_title_en,
            "item_starts_at": parse_iso(quote.class_starts_at),
        }
    else:
        price = await session_pass_price(session, body.purchase_reference)
        if price is None:
            raise HTTPException(409, "Pass offer is not available for purchase")
        amount, currency = price
        offer = await session.get(PassOffer, body.purchase_reference)
        snapshot = {"item_title": offer.name if offer else None}

    vat = await current_setting(session, now)
    payment = Payment(
        reference=new_reference("PAY", now),
        vat_status=vat.status,
        vat_rate_bp=vat.rate_bp,
        local_timezone=await studio_timezone(studio),
        student_user_id=principal.user_id,
        purchase_type=body.purchase_type,
        purchase_reference=body.purchase_reference,
        provider="pending",
        amount_minor=amount,
        currency=currency,
        status="pending",
        idempotency_key=idempotency_key,
        version=1,
        **snapshot,
    )
    session.add(payment)
    try:
        await session.flush()
    except IntegrityError:
        await session.rollback()
        raise HTTPException(409, "An active checkout already exists for this booking") from None

    if body.voucher_code:
        try:
            await apply_voucher_to_checkout(
                session, payment, body.voucher_code, principal.user_id, now
            )
        except VoucherError as error:
            await session.rollback()
            assert caller is not None
            await note_rejection(request, session, error, caller, principal)
            raise HTTPException(error.status_code, error.detail) from None

    if payment.amount_minor == 0:
        payment.provider = "free"
        await complete_free_payment(session, payment, now)
        await session.commit()
        await settle_with_studio(session, payment, studio, None)
        await session.commit()
        return await checkout_response(session, payment)

    if provider is None:
        await session.rollback()
        raise HTTPException(503, "Payments are not configured")
    payment.provider = provider.name
    checkout = await provider.create_checkout(
        payment_id=payment.id,
        amount_minor=payment.amount_minor,
        currency=payment.currency,
        return_url=str(body.return_url),
    )
    payment.provider_payment_id = checkout.provider_payment_id
    payment.provider_redirect_url = checkout.redirect_url
    await session.commit()
    return await checkout_response(session, payment)


@router.get("/checkouts/{checkout_id}", operation_id="getCheckout", tags=["Commerce"])
async def get_checkout(checkout_id: UUID, principal: Student, session: Session) -> dict[str, Any]:
    """Return the caller's checkout with current payment and refund status."""
    return await checkout_response(session, await _owned_payment(session, checkout_id, principal))


@router.get("/payments/{payment_id}", operation_id="getMyPayment", tags=["Commerce"])
async def get_payment(payment_id: UUID, principal: Student, session: Session) -> dict[str, Any]:
    """Return the caller's payment status without card or provider secrets."""
    return await checkout_response(session, await _owned_payment(session, payment_id, principal))


async def _owned_payment(session, payment_id: UUID, principal) -> Payment:
    payment = await session.get(Payment, payment_id)
    if payment is None or payment.student_user_id != principal.user_id:
        raise HTTPException(404, "Checkout not found")
    return payment
