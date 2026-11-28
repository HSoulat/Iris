"""Payment-provider webhooks: verify, deduplicate, commit, then settle with Studio."""

from __future__ import annotations

import logging
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from commerce.db import get_session
from commerce.domain.payment_events import (
    apply_provider_event,
    record_provider_event,
    settle_with_studio,
)
from commerce.providers.payment_provider import WebhookVerificationError
from commerce.studio_client import StudioClient

router = APIRouter()
logger = logging.getLogger(__name__)
_MAX_BODY_BYTES = 64 * 1024


@router.post(
    "/provider-webhooks/{provider}",
    operation_id="acceptPaymentWebhook",
    tags=["Commerce"],
    status_code=status.HTTP_202_ACCEPTED,
)
async def accept_payment_webhook(
    provider: str,
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> Response:
    """Accept a verified provider event once; replays are a 409 idempotent no-op."""
    adapter = getattr(request.app.state, "payment_provider", None)
    if adapter is None or adapter.name != provider:
        raise HTTPException(status_code=404, detail="Unknown payment provider")
    body = await request.body()
    if len(body) > _MAX_BODY_BYTES:
        raise HTTPException(status_code=400, detail="Webhook payload is too large")
    try:
        event = adapter.verify_webhook({k.lower(): v for k, v in request.headers.items()}, body)
    except WebhookVerificationError:
        # Never log the raw body or signature.
        raise HTTPException(status_code=401, detail="Webhook verification failed") from None

    if not await record_provider_event(session, adapter.name, event):
        await session.rollback()
        return Response(status_code=status.HTTP_409_CONFLICT)
    payment = await apply_provider_event(session, adapter, event)
    await session.commit()

    if payment is not None and payment.settlement_status == "pending":
        studio = StudioClient(getattr(request.app.state, "studio_client", None))
        await settle_with_studio(session, payment, studio, adapter)
        await session.commit()
    return Response(status_code=status.HTTP_202_ACCEPTED)
