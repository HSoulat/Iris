"""Pass offers (public list, owner CRUD, teacher status) and unused-pass refunds."""

from __future__ import annotations

from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from iris_security.authorization import Action, Principal, ResourceScope, is_authorized
from iris_security.http import require_principal
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, or_, select

from commerce.api.deps import IdempotencyKey, Provider, Session, Student, Studio, iso
from commerce.api.paging import (
    PAGE_SIZE,
    CursorParam,
    PageSize,
    SearchText,
    decode_cursor,
    encode_cursor,
    parse_instant,
    prefix_match,
)
from commerce.api.problems import TypedProblem, forbidden
from commerce.domain.pass_ledger import PassLedgerError
from commerce.domain.passes import (
    OfferError,
    create_offer,
    offer_in_use,
    offer_redemptions,
    refund_pass,
    update_offer,
)
from commerce.domain.payment_events import submit_refund
from commerce.models import PassOffer, Payment

router = APIRouter(tags=["Commerce"])
AnyUser = Annotated[Principal, Depends(require_principal)]


def require(principal: Principal, action: Action) -> None:
    """Shared deny-by-default policy incl. owner/professor recent-MFA checks."""
    if not is_authorized(principal, action, ResourceScope(studio_id=principal.studio_id)):
        raise forbidden(
            principal,
            action,
            ResourceScope(studio_id=principal.studio_id),
            "You are not allowed to manage offers",
        )


class OfferInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Annotated[str, Field(min_length=1, max_length=160)]
    sessionCount: Annotated[int, Field(ge=1, le=500)]  # noqa: N815
    validityDays: Annotated[int, Field(ge=1, le=3650)]  # noqa: N815
    priceMinor: Annotated[int, Field(ge=0)]  # noqa: N815
    currency: Annotated[str, Field(pattern="^[A-Za-z]{3}$")]
    status: Literal["draft", "published"] = "draft"


class OfferPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Annotated[str | None, Field(min_length=1, max_length=160)] = None
    sessionCount: Annotated[int | None, Field(ge=1, le=500)] = None  # noqa: N815
    validityDays: Annotated[int | None, Field(ge=1, le=3650)] = None  # noqa: N815
    priceMinor: Annotated[int | None, Field(ge=0)] = None  # noqa: N815
    status: Literal["draft", "published", "archived"] | None = None


@router.get("/pass-offers", operation_id="listPassOffers")
async def list_pass_offers(session: Session) -> dict[str, Any]:
    """Public: published offers only."""
    offers = await session.scalars(
        select(PassOffer).where(PassOffer.status == "published").order_by(PassOffer.price_minor)
    )
    return {"items": [offer_response(offer) for offer in offers]}


@router.post("/pass-offers", operation_id="createPassOffer", status_code=status.HTTP_201_CREATED)
async def create_pass_offer(
    body: OfferInput, principal: AnyUser, session: Session
) -> dict[str, Any]:
    require(principal, Action.MANAGE_OFFERS)
    offer = await create_offer(session, principal.user_id, body.model_dump())
    await session.commit()
    return offer_response(offer)


@router.get("/admin/pass-offers", operation_id="listAdminPassOffers")
async def list_admin_pass_offers(
    principal: AnyUser,
    session: Session,
    q: SearchText = None,
    status_filter: Annotated[
        Literal["draft", "published", "archived"] | None, Query(alias="status")
    ] = None,
    cursor: CursorParam = None,
    limit: PageSize = PAGE_SIZE,
) -> dict[str, Any]:
    """Newest first by ``(createdAt, id)`` in cursor pages of 50 (FR-028).

    ``q`` is a case-insensitive prefix match on the name; ``status`` filters.
    """
    require(principal, Action.MANAGE_OFFERS)
    statement = select(PassOffer)
    if status_filter is not None:
        statement = statement.where(PassOffer.status == status_filter)
    match = prefix_match(q, PassOffer.name)
    if match is not None:
        statement = statement.where(match)
    if cursor:
        created_at, offer_id = decode_cursor(cursor, parse_instant, UUID)
        statement = statement.where(
            or_(
                PassOffer.created_at < created_at,
                and_(PassOffer.created_at == created_at, PassOffer.id < offer_id),
            )
        )
    rows = list(
        (
            await session.scalars(
                statement.order_by(PassOffer.created_at.desc(), PassOffer.id.desc()).limit(
                    limit + 1
                )
            )
        ).all()
    )
    visible = rows[:limit]
    next_cursor = (
        encode_cursor(iso(visible[-1].created_at), str(visible[-1].id))
        if len(rows) > limit
        else None
    )
    return {
        "items": [offer_response(offer) for offer in visible],
        "page": {"nextCursor": next_cursor},
    }


@router.patch("/pass-offers/{offer_id}", operation_id="updatePassOffer")
async def update_pass_offer(
    offer_id: UUID, body: OfferPatch, principal: AnyUser, session: Session
) -> dict[str, Any]:
    require(principal, Action.MANAGE_OFFERS)
    offer = await session.scalar(
        select(PassOffer).where(PassOffer.id == offer_id).with_for_update()
    )
    if offer is None:
        raise HTTPException(404, "Pass offer not found")
    try:
        await update_offer(session, offer, body.model_dump(exclude_unset=True, exclude_none=True))
        await session.commit()
    except OfferError as error:
        await session.rollback()
        raise HTTPException(error.status_code, error.detail) from None
    return offer_response(offer)


@router.delete(
    "/pass-offers/{offer_id}",
    operation_id="deletePassOffer",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_pass_offer(offer_id: UUID, principal: AnyUser, session: Session) -> Response:
    """Owner: remove an offer nothing refers to; 409 ``pass_offer_in_use`` otherwise."""
    require(principal, Action.MANAGE_OFFERS)
    offer = await session.scalar(
        select(PassOffer).where(PassOffer.id == offer_id).with_for_update()
    )
    if offer is None:
        raise HTTPException(404, "Pass offer not found")
    if await offer_in_use(session, offer.id):
        await session.rollback()
        raise TypedProblem(
            409,
            "pass-offer-in-use",
            "This offer was sold; archive it instead of deleting it",
            code="pass_offer_in_use",
        )
    await session.delete(offer)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/admin/pass-offer-status", operation_id="getPassOfferStatus")
async def pass_offer_status(principal: AnyUser, session: Session) -> dict[str, Any]:
    """Owner and professor: status and aggregate counts only."""
    require(principal, Action.READ_OFFER_STATUS)
    counts = await offer_redemptions(session)
    offers = await session.scalars(select(PassOffer))
    return {
        "items": [
            {
                "offerId": str(offer.id),
                "status": offer.status,
                "redemptionCount": counts.get(offer.id, 0),
            }
            for offer in offers
        ]
    }


@router.post(
    "/passes/{pass_id}/refund",
    operation_id="refundUnusedPass",
    status_code=status.HTTP_202_ACCEPTED,
)
async def refund_unused_pass(
    pass_id: UUID,
    principal: Student,
    session: Session,
    provider: Provider,
    studio: Studio,
    idempotency_key: IdempotencyKey,
) -> Response:
    """Refund to the original method only when no session has been used."""
    try:
        refund = await refund_pass(
            session, pass_id, principal.user_id, idempotency_key, studio=studio
        )
        await session.commit()
    except PassLedgerError as error:
        await session.rollback()
        raise HTTPException(error.status_code, error.detail) from None
    except ValueError:
        await session.rollback()
        raise HTTPException(409, "This pass has already been refunded") from None
    payment = await session.get(Payment, refund.payment_id) if refund is not None else None
    if refund is not None and payment is not None:
        await submit_refund(session, refund, payment, provider)
        await session.commit()
    return Response(status_code=status.HTTP_202_ACCEPTED)


def offer_response(offer: PassOffer) -> dict[str, Any]:
    return {
        "id": str(offer.id),
        "name": offer.name,
        "sessionCount": offer.session_count,
        "validityDays": offer.validity_days,
        "priceMinor": offer.price_minor,
        "currency": offer.currency,
        "status": offer.status,
    }
