"""Voucher management (owner), student validation/quote, and teacher-safe status."""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Request, Response, status
from iris_security.attempts import THROTTLED_DETAIL, Caller, caller_of, throttled
from iris_security.authorization import Action, Principal
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import and_, func, or_, select

from commerce.api.deps import Session, Student, Studio, iso, utc
from commerce.api.paging import (
    PAGE_SIZE,
    CursorParam,
    PageSize,
    decode_cursor,
    encode_cursor,
    parse_instant,
)
from commerce.api.passes import AnyUser, require
from commerce.api.problems import TypedProblem
from commerce.domain.pass_lifecycle import session_pass_price
from commerce.domain.vouchers import (
    VOUCHER_SCOPE,
    DisplayStatus,
    VoucherError,
    VoucherValidationError,
    check_update,
    discount_for,
    display_status,
    fetch_voucher_rows,
    find_valid_voucher,
    normalize_query,
    record_rejection,
    redemption_count,
    remaining_redemptions,
    voucher_code,
    voucher_list_statement,
)
from commerce.domain.vouchers import (
    create_voucher as create_voucher_row,
)
from commerce.identity_client import AuditUnavailable, IdentityClient
from commerce.models import FailedAttempt, VoucherOffer, VoucherRedemption
from commerce.observability import voucher_changes
from commerce.studio_client import StudioUnavailable

router = APIRouter(tags=["Commerce"])
logger = logging.getLogger(__name__)


async def audit(request: Request, event_type: str, actor_id: UUID, **metadata: str) -> None:
    """Best-effort security audit in Identity; never blocks the attempt-limit response."""
    try:
        await IdentityClient(getattr(request.app.state, "identity_client", None)).record_audit(
            event_type,
            actor_id=actor_id,
            request_id=getattr(request.state, "request_id", "unknown"),
            metadata=dict(metadata),
        )
    except AuditUnavailable:
        logger.warning("voucher_audit_unavailable", extra={"event_type": event_type})


async def refuse_if_throttled(request: Request, session, principal: Principal) -> Caller:
    """429 before any lookup, identical whether or not the code exists (FR-022)."""
    caller = caller_of(request, principal.user_id)
    if await throttled(session, FailedAttempt, VOUCHER_SCOPE, caller):
        raise HTTPException(429, THROTTLED_DETAIL)
    return caller


async def note_rejection(
    request: Request, session, error: VoucherError, caller: Caller, principal: Principal
) -> None:
    """Persist the failure counters in their own commit, then audit what changed."""
    outcome = await record_rejection(session, error, caller, datetime.now(UTC))
    await session.commit()
    if outcome.throttled:
        await audit(
            request,
            "abuse.attempts_throttled",
            principal.user_id,
            scope=VOUCHER_SCOPE,
            subject=outcome.throttled,
        )
    if outcome.locked_voucher_id:
        await audit(
            request,
            "abuse.voucher_locked",
            principal.user_id,
            voucher_id=str(outcome.locked_voucher_id),
        )


class VoucherInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: Annotated[str, Field(min_length=4, max_length=64)]
    discountType: Literal["fixed", "percentage"]  # noqa: N815
    # The 100 % ceiling, the date order, and the fixed-discount currency are checked in the
    # domain, which answers with the coded voucher_* problems.
    discountValue: Annotated[int, Field(ge=1)]  # noqa: N815
    currency: Annotated[str | None, Field(pattern="^[A-Z]{3}$")] = None
    eligibility: Literal["all", "class_booking", "session_pass"] = "all"
    validFrom: AwareDatetime  # noqa: N815
    validUntil: AwareDatetime | None = None  # noqa: N815
    redemptionLimit: Annotated[int, Field(ge=1)]  # noqa: N815
    perStudentLimit: Annotated[int, Field(ge=1)] = 1  # noqa: N815

    @model_validator(mode="after")
    def per_student_within_limit(self) -> VoucherInput:
        if self.perStudentLimit > self.redemptionLimit:
            raise ValueError("perStudentLimit cannot exceed redemptionLimit")
        return self


class VoucherPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    validUntil: AwareDatetime | None = None  # noqa: N815
    redemptionLimit: Annotated[int | None, Field(ge=1)] = None  # noqa: N815
    perStudentLimit: Annotated[int | None, Field(ge=1)] = None  # noqa: N815
    status: Literal["active", "inactive"] | None = None


class ValidateInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: Annotated[str, Field(min_length=1, max_length=64)]
    purchaseType: Literal["class_booking", "session_pass"]  # noqa: N815
    purchaseReference: UUID  # noqa: N815


def voucher_problem(error: VoucherValidationError) -> TypedProblem:
    """The typed problem (stable ``code`` and ``field``) for a domain validation error."""
    return TypedProblem(
        error.status_code,
        error.code.replace("_", "-"),
        error.detail,
        code=error.code,
        field=error.field,
    )


@router.get("/vouchers", operation_id="listVouchers")
async def list_vouchers(
    principal: AnyUser,
    session: Session,
    q: Annotated[str | None, Query()] = None,
    status_filter: Annotated[Literal["active", "inactive"] | None, Query(alias="status")] = None,
    display_status_filter: Annotated[DisplayStatus | None, Query(alias="displayStatus")] = None,
    cursor: CursorParam = None,
    limit: PageSize = PAGE_SIZE,
) -> dict[str, Any]:
    """Newest first by ``(createdAt, id)`` in cursor pages of 50 (FR-028).

    Owner and professor (read-only, FR-041) get the same items, each with its full ``code``,
    ``displayStatus``, ``redemptionCount``, and ``remainingRedemptions``. ``q`` searches the
    code (at most 64 characters, else 422); ``status`` filters on the stored status and
    ``displayStatus`` on the derived one. Vouchers retired by the 007 migration are not listed.
    The response ``status`` may still report ``locked`` or ``expired`` for an active voucher.
    """
    require(principal, Action.READ_OFFER_STATUS)
    try:
        normalize_query(q)
    except ValueError:
        raise TypedProblem(422, "about:blank", "q must be at most 64 characters") from None
    now = datetime.now(UTC)
    statement = voucher_list_statement(now=now, status=status_filter, display=display_status_filter)
    if cursor:
        created_at, voucher_id = decode_cursor(cursor, parse_instant, UUID)
        statement = statement.where(
            or_(
                VoucherOffer.created_at < created_at,
                and_(VoucherOffer.created_at == created_at, VoucherOffer.id < voucher_id),
            )
        )
    rows = await fetch_voucher_rows(
        session,
        statement.order_by(VoucherOffer.created_at.desc(), VoucherOffer.id.desc()),
        limit=limit + 1,
        q=q,
    )
    visible = rows[:limit]
    next_cursor = (
        encode_cursor(iso(visible[-1].voucher.created_at), str(visible[-1].voucher.id))
        if len(rows) > limit
        else None
    )
    return {
        "items": [voucher_response(row.voucher, row.redemption_count) for row in visible],
        "page": {"nextCursor": next_cursor},
    }


@router.post("/vouchers", operation_id="createVoucher", status_code=status.HTTP_201_CREATED)
async def create_voucher(
    body: VoucherInput, principal: AnyUser, session: Session, studio: Studio
) -> dict[str, Any]:
    """Create a voucher; the code is stored normalised and returned, never logged."""
    require(principal, Action.MANAGE_OFFERS)
    studio_currency = None
    if body.discountType == "fixed":
        try:
            studio_currency = (await studio.get_studio()).currency
        except StudioUnavailable:
            voucher_changes.labels(action="create", outcome="rejected").inc()
            raise HTTPException(503, "Studio currency is temporarily unavailable") from None
    try:
        voucher = await create_voucher_row(
            session,
            code=body.code,
            discount_type=body.discountType,
            discount_value=body.discountValue,
            currency=body.currency,
            eligibility=body.eligibility,
            valid_from=body.validFrom,
            valid_until=body.validUntil,
            redemption_limit=body.redemptionLimit,
            per_student_limit=body.perStudentLimit,
            created_by=principal.user_id,
            studio_currency=studio_currency,
        )
    except VoucherValidationError as error:
        await session.rollback()
        voucher_changes.labels(action="create", outcome="rejected").inc()
        raise voucher_problem(error) from None
    await session.commit()
    voucher_changes.labels(action="create", outcome="done").inc()
    return voucher_response(voucher, 0)


@router.patch("/vouchers/{voucher_id}", operation_id="updateVoucher")
async def update_voucher(
    voucher_id: UUID, body: VoucherPatch, principal: AnyUser, session: Session
) -> dict[str, Any]:
    """Change the end date, limits, or status; the discount and currency are not patchable."""
    require(principal, Action.MANAGE_OFFERS)
    voucher = await session.scalar(
        select(VoucherOffer).where(VoucherOffer.id == voucher_id).with_for_update()
    )
    if voucher is None:
        raise HTTPException(404, "Voucher not found")
    changes = body.model_dump(exclude_unset=True, exclude_none=True)
    deactivating = changes.get("status") == "inactive" and voucher.status == "active"
    try:
        if "validUntil" in changes:
            check_update(voucher, changes["validUntil"])
    except VoucherValidationError as error:
        await session.rollback()
        if deactivating:
            voucher_changes.labels(action="deactivate", outcome="rejected").inc()
        raise voucher_problem(error) from None
    total = changes.get("redemptionLimit", voucher.redemption_limit)
    per_student = changes.get("perStudentLimit", voucher.per_student_limit)
    if per_student > total:
        await session.rollback()
        if deactivating:
            voucher_changes.labels(action="deactivate", outcome="rejected").inc()
        raise HTTPException(422, "perStudentLimit cannot exceed redemptionLimit")
    if "validUntil" in changes:
        voucher.valid_until = changes["validUntil"]
    voucher.redemption_limit = total
    voucher.per_student_limit = per_student
    if "status" in changes:
        voucher.status = changes["status"]
    voucher.version += 1
    await session.commit()
    if deactivating:
        voucher_changes.labels(action="deactivate", outcome="done").inc()
    return voucher_response(voucher, await redemption_count(session, voucher.id))


@router.delete(
    "/vouchers/{voucher_id}", operation_id="deleteVoucher", status_code=status.HTTP_204_NO_CONTENT
)
async def delete_voucher(voucher_id: UUID, principal: AnyUser, session: Session) -> Response:
    """Owner: remove a voucher never redeemed; 409 ``voucher_in_use`` otherwise."""
    require(principal, Action.MANAGE_OFFERS)
    voucher = await session.scalar(
        select(VoucherOffer).where(VoucherOffer.id == voucher_id).with_for_update()
    )
    if voucher is None:
        raise HTTPException(404, "Voucher not found")
    used = await session.scalar(
        select(func.count())
        .select_from(VoucherRedemption)
        .where(VoucherRedemption.voucher_offer_id == voucher.id)
    )
    if used:
        await session.rollback()
        voucher_changes.labels(action="delete", outcome="rejected").inc()
        raise TypedProblem(
            409,
            "voucher-in-use",
            "This voucher was used; deactivate it instead of deleting it",
            code="voucher_in_use",
        )
    await session.delete(voucher)
    await session.commit()
    voucher_changes.labels(action="delete", outcome="done").inc()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/vouchers/validate", operation_id="validateVoucher")
async def validate_voucher(
    body: ValidateInput, principal: Student, session: Session, studio: Studio, request: Request
) -> dict[str, Any]:
    """Quote the discounted total; rejection reasons never echo the code."""
    caller = await refuse_if_throttled(request, session, principal)
    if body.purchaseType == "class_booking":
        try:
            quote = await studio.quote(body.purchaseReference)
        except StudioUnavailable:
            raise HTTPException(503, "Booking state is temporarily unavailable") from None
        if quote is None or quote.student_id != principal.user_id:
            raise HTTPException(404, "Booking not found")
        amount, currency = quote.price_minor, quote.currency
    else:
        price = await session_pass_price(session, body.purchaseReference)
        if price is None:
            raise HTTPException(404, "Pass offer not found")
        amount, currency = price
    try:
        voucher = await find_valid_voucher(
            session, body.code, body.purchaseType, student_id=principal.user_id
        )
        discount = discount_for(voucher, amount, currency)
    except VoucherError as error:
        await note_rejection(request, session, error, caller, principal)
        return {
            "accepted": False,
            "rejectionReason": error.detail,
            "originalAmountMinor": amount,
            "discountAmountMinor": 0,
            "totalAmountMinor": amount,
            "currency": currency,
        }
    return {
        "accepted": True,
        "rejectionReason": None,
        "originalAmountMinor": amount,
        "discountAmountMinor": discount,
        "totalAmountMinor": amount - discount,
        "currency": currency,
    }


@router.get("/admin/voucher-status", operation_id="getVoucherStatus")
async def voucher_status(principal: AnyUser, session: Session) -> dict[str, Any]:
    """Owner and professor: status and counts only; no codes or student data."""
    require(principal, Action.READ_OFFER_STATUS)
    rows = await session.execute(
        select(VoucherRedemption.voucher_offer_id, func.count())
        .where(VoucherRedemption.status == "redeemed")
        .group_by(VoucherRedemption.voucher_offer_id)
    )
    counts = dict(rows.all())
    vouchers = await session.scalars(select(VoucherOffer))
    return {
        "items": [
            {
                "voucherId": str(item.id),
                "status": _status(item),
                "redemptionCount": counts.get(item.id, 0),
            }
            for item in vouchers
        ]
    }


def _status(voucher: VoucherOffer) -> str:
    if voucher.locked_at is not None:
        return "locked"
    if voucher.valid_until is not None and utc(voucher.valid_until) <= datetime.now(UTC):
        return "expired"
    return voucher.status


@router.post("/vouchers/{voucher_id}/unlock", operation_id="unlockVoucher")
async def unlock_voucher(
    voucher_id: UUID, principal: AnyUser, session: Session, request: Request
) -> dict[str, Any]:
    """Owner re-enables a voucher locked after repeated rejected attempts (FR-022)."""
    require(principal, Action.MANAGE_OFFERS)
    voucher = await session.scalar(
        select(VoucherOffer).where(VoucherOffer.id == voucher_id).with_for_update()
    )
    if voucher is None:
        raise HTTPException(404, "Voucher not found")
    if voucher.locked_at is not None:
        voucher.locked_at = None
        voucher.failed_attempt_count = 0
        voucher.version += 1
        await session.commit()
        await audit(
            request, "support.voucher_unlocked", principal.user_id, voucher_id=str(voucher.id)
        )
    return voucher_response(voucher, await redemption_count(session, voucher.id))


def voucher_response(voucher: VoucherOffer, used: int) -> dict[str, Any]:
    """The ``Voucher`` schema; ``used`` is the reserved plus redeemed redemption count."""
    return {
        "id": str(voucher.id),
        "code": voucher_code(voucher),
        "displayStatus": display_status(voucher, used, datetime.now(UTC)),
        "redemptionCount": used,
        "remainingRedemptions": remaining_redemptions(voucher, used),
        "discountType": voucher.discount_type,
        "discountValue": voucher.discount_value,
        "currency": voucher.currency,
        "status": _status(voucher),
        "eligibility": voucher.eligibility,
        "validFrom": iso(voucher.valid_from),
        "validUntil": iso(voucher.valid_until),
        "redemptionLimit": voucher.redemption_limit,
        "perStudentLimit": voucher.per_student_limit,
    }
