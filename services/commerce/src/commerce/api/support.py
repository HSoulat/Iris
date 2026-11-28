"""Owner refund support actions: retry a failed refund, refund part of a payment.

Both are owner-only (recent MFA included), audited before anything changes, and fail closed
with 503 when identity cannot record the audit event (FR-055, FR-058, FR-066, SC-017).
"""

from __future__ import annotations

import hashlib
import logging
from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, Response, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from commerce.api.deps import IdempotencyKey, Provider, Session, Studio
from commerce.api.passes import AnyUser
from commerce.api.problems import forbidden
from commerce.domain.payment_events import (
    refundable_remaining,
    request_refund,
    submit_refund,
)
from commerce.identity_client import AuditUnavailable, IdentityClient
from commerce.models import Payment, Refund
from commerce.observability import support_actions
from commerce.security.authorization import Action, ResourceScope, is_authorized

router = APIRouter(tags=["Commerce"])
logger = logging.getLogger(__name__)

Reason = Annotated[str, Field(min_length=1, max_length=500)]


class RetryInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: Reason


class PartialRefundInput(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    amount_minor: Annotated[int, Field(alias="amountMinor", ge=1)]
    reason: Reason


def _require_owner(principal) -> None:
    """Owner with recent MFA only (MANAGE_STUDIO); everyone else is denied."""
    if not is_authorized(
        principal, Action.MANAGE_STUDIO, ResourceScope(studio_id=principal.studio_id)
    ):
        raise forbidden(
            principal,
            Action.MANAGE_STUDIO,
            ResourceScope(studio_id=principal.studio_id),
            "Only the owner can manage refunds",
        )


def _rejected(kind: str, status_code: int, detail: str) -> HTTPException:
    support_actions.labels(kind=kind, outcome="rejected").inc()
    return HTTPException(status_code, detail)


async def _audit(
    request: Request, kind: str, event_type: str, principal, metadata: dict[str, str | int]
) -> None:
    """Record the security event first; without it the action must not happen (503)."""
    try:
        await IdentityClient(getattr(request.app.state, "identity_client", None)).record_audit(
            event_type,
            actor_id=principal.user_id,
            request_id=getattr(request.state, "request_id", "unknown"),
            metadata=metadata,
        )
    except AuditUnavailable:
        logger.warning("refund_support_audit_unavailable", extra={"event_type": event_type})
        support_actions.labels(kind=kind, outcome="audit_unavailable").inc()
        raise HTTPException(503, "The action could not be recorded; try again") from None


def _refundable_problem(
    request: Request, status_code: int, problem_type: str, title: str, remaining: int
) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        media_type="application/problem+json",
        content={
            "type": problem_type,
            "title": title,
            "status": status_code,
            "detail": title,
            "instance": request.url.path,
            "requestId": getattr(request.state, "request_id", "unknown"),
            "remainingMinor": remaining,
        },
    )


@router.post(
    "/admin/refunds/{refund_id}/retry",
    operation_id="retryRefund",
    status_code=status.HTTP_202_ACCEPTED,
)
async def retry_refund(
    refund_id: UUID,
    body: RetryInput,
    principal: AnyUser,
    session: Session,
    provider: Provider,
    request: Request,
) -> Response:
    """Re-submit a failed refund with its stored key, so the provider never refunds twice."""
    _require_owner(principal)
    # The row lock makes a concurrent retry wait, then find the refund no longer failed (409).
    refund = await session.scalar(select(Refund).where(Refund.id == refund_id).with_for_update())
    if refund is None:
        raise _rejected("refund_retry", 404, "Refund not found")
    if refund.status != "failed":
        raise _rejected("refund_retry", 409, "Only a failed refund can be retried")
    payment = await session.scalar(
        select(Payment).where(Payment.id == refund.payment_id).with_for_update()
    )
    if payment is None:
        raise _rejected("refund_retry", 404, "Refund not found")
    # The failed refund no longer counts against the payment; others may have taken its room.
    if refund.amount_minor > await refundable_remaining(session, payment):
        raise _rejected("refund_retry", 409, "The payment no longer has enough left to refund")

    await _audit(
        request,
        "refund_retry",
        "support.refund_retried",
        principal,
        {"refund_id": str(refund.id), "payment_id": str(payment.id), "reason": body.reason},
    )
    now = datetime.now(UTC)
    refund.status = "pending"
    refund.attempts = 0
    refund.provider_refund_id = None
    refund.last_error_code = None
    refund.next_attempt_at = now
    refund.version += 1
    await session.commit()  # Releases the locks; the key already protects the provider call.
    await submit_refund(session, refund, payment, provider)
    await session.commit()
    support_actions.labels(kind="refund_retry", outcome="done").inc()
    return Response(status_code=status.HTTP_202_ACCEPTED)


@router.post(
    "/admin/payments/{payment_id}/refunds",
    operation_id="refundPaymentPartially",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=None,
)
async def refund_payment_partially(
    payment_id: UUID,
    body: PartialRefundInput,
    idempotency_key: IdempotencyKey,
    principal: AnyUser,
    session: Session,
    provider: Provider,
    studio: Studio,
    request: Request,
) -> Response:
    """Refund part of a confirmed payment; the booking or pass is left unchanged."""
    _require_owner(principal)
    payment = await session.scalar(
        select(Payment).where(Payment.id == payment_id).with_for_update()
    )
    if payment is None:
        raise _rejected("partial_refund", 404, "Payment not found")
    scoped_key = (
        f"owner-partial:{payment.id}:{hashlib.sha256(idempotency_key.encode()).hexdigest()[:32]}"
    )
    replay = await session.scalar(select(Refund).where(Refund.idempotency_key == scoped_key))
    if replay is not None:  # Same key again: the first call already audited and refunded.
        await submit_refund(session, replay, payment, provider)
        await session.commit()
        return Response(status_code=status.HTTP_202_ACCEPTED)

    remaining = await refundable_remaining(session, payment)
    if (
        payment.confirmed_at is None
        or payment.status not in ("confirmed", "partially_refunded")
        or remaining == 0
    ):
        support_actions.labels(kind="partial_refund", outcome="rejected").inc()
        return _refundable_problem(
            request,
            409,
            "payment-not-refundable",
            "The payment is fully refunded or not confirmed",
            remaining if payment.confirmed_at is not None else 0,
        )
    if body.amount_minor > remaining:
        support_actions.labels(kind="partial_refund", outcome="rejected").inc()
        return _refundable_problem(
            request,
            422,
            "refund-amount-exceeds-remaining",
            "The amount exceeds what is left to refund",
            remaining,
        )

    await _audit(
        request,
        "partial_refund",
        "support.partial_refund",
        principal,
        {
            "payment_id": str(payment.id),
            "amount_minor": body.amount_minor,
            "reason": body.reason,
        },
    )
    refund = await request_refund(
        session,
        payment,
        reason="owner_partial",
        idempotency_key=scoped_key,
        amount_minor=body.amount_minor,
        now=datetime.now(UTC),
        note=body.reason,
        studio=studio,
    )
    await session.commit()
    await submit_refund(session, refund, payment, provider)
    await session.commit()
    support_actions.labels(kind="partial_refund", outcome="done").inc()
    return Response(status_code=status.HTTP_202_ACCEPTED)
