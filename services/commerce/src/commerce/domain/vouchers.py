"""Voucher validation, discount calculation, and transactional redemption limits."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, tzinfo
from typing import Literal
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from iris_security.attempts import ITEM_LOCK_THRESHOLD, Caller, record_failure
from sqlalchemy import Select, and_, case, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from commerce.api.problems import (
    VOUCHER_CODE_TAKEN,
    VOUCHER_CURRENCY_MISMATCH,
    VOUCHER_DATES_INVALID,
    VOUCHER_PERCENTAGE_TOO_HIGH,
    VOUCHER_PROBLEMS_007,
)
from commerce.models import FailedAttempt, Payment, VoucherOffer, VoucherRedemption
from commerce.voucher_crypto import decrypt_code, encrypt_code, lookup_digest

_COUNTED = ("reserved", "redeemed")
VOUCHER_SCOPE = "voucher"


class VoucherError(Exception):
    """A voucher was invalid, expired, exhausted, or ineligible for the purchase."""

    def __init__(
        self, detail: str, status_code: int = 409, *, voucher_id: UUID | None = None
    ) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code
        # Set when the code matched an existing voucher, so the rejection counts against it.
        self.voucher_id = voucher_id


def normalize_code(code: str) -> str:
    """Trim and upper-case a voucher code; lookup, storage, and search all use this form."""
    return code.strip().upper()


def code_digest(code: str) -> str:
    """Keyed digest (HMAC) of a voucher code; lookup and redemption go through it."""
    return lookup_digest(normalize_code(code))


def voucher_code(voucher: VoucherOffer) -> str | None:
    """The readable code of a voucher, decrypted; ``None`` on retired pre-007 rows."""
    if voucher.code_ciphertext is None:
        return None
    return decrypt_code(voucher.code_ciphertext, voucher.id)


def discount_for(voucher: VoucherOffer, amount_minor: int, currency: str) -> int:
    """Compute the discount in minor units, never exceeding the price.

    Percentages are basis points; the discount is floored to whole minor units.
    """
    if voucher.discount_type == "fixed":
        if voucher.currency != currency:
            raise VoucherError("Voucher currency does not match this purchase")
        return min(voucher.discount_value, amount_minor)
    return min(amount_minor * voucher.discount_value // 10000, amount_minor)


async def find_valid_voucher(
    session: AsyncSession,
    code: str,
    purchase_type: str,
    now: datetime | None = None,
    *,
    lock: bool = False,
    student_id: UUID | None = None,
) -> VoucherOffer:
    """Return an active, in-window, eligible voucher with remaining redemptions.

    With ``student_id``, also enforce the voucher's per-student limit (FR-012).
    """
    current_time = now or datetime.now(UTC)
    statement = select(VoucherOffer).where(VoucherOffer.code_digest == code_digest(code))
    if lock:
        statement = statement.with_for_update()
    voucher = await session.scalar(statement)
    if voucher is None or voucher.locked_at is not None:
        # A locked voucher looks exactly like an unknown code (FR-022).
        raise VoucherError("Voucher is not valid", 422)
    if voucher.status != "active":
        raise VoucherError("Voucher is not valid", 422, voucher_id=voucher.id)
    if _utc(voucher.valid_from) > current_time or (
        voucher.valid_until is not None and _utc(voucher.valid_until) <= current_time
    ):
        raise VoucherError("Voucher is expired or not yet valid", voucher_id=voucher.id)
    if voucher.eligibility not in ("all", purchase_type):
        raise VoucherError("Voucher does not apply to this purchase", voucher_id=voucher.id)
    used = await session.scalar(
        select(func.count()).where(
            VoucherRedemption.voucher_offer_id == voucher.id,
            VoucherRedemption.status.in_(_COUNTED),
        )
    )
    if int(used or 0) >= voucher.redemption_limit:
        raise VoucherError("Voucher redemption limit has been reached", voucher_id=voucher.id)
    if student_id is not None:
        own = await session.scalar(
            select(func.count()).where(
                VoucherRedemption.voucher_offer_id == voucher.id,
                VoucherRedemption.student_user_id == student_id,
                VoucherRedemption.status.in_(_COUNTED),
            )
        )
        if int(own or 0) >= voucher.per_student_limit:
            raise VoucherError(
                "You have already used this voucher as many times as allowed",
                voucher_id=voucher.id,
            )
    return voucher


async def apply_voucher_to_checkout(
    session: AsyncSession, payment: Payment, code: str, student_id: UUID, now: datetime
) -> VoucherRedemption:
    """Reserve one redemption under the voucher row lock and discount the payment."""
    voucher = await find_valid_voucher(
        session, code, payment.purchase_type, now, lock=True, student_id=student_id
    )
    discount = discount_for(voucher, payment.amount_minor, payment.currency)
    redemption = VoucherRedemption(
        voucher_offer_id=voucher.id,
        student_user_id=student_id,
        payment_id=payment.id,
        discount_minor=discount,
        currency=payment.currency,
        status="reserved",
        redeemed_at=now,
    )
    session.add(redemption)
    payment.discount_minor = discount
    payment.amount_minor -= discount
    await session.flush()
    return redemption


async def settle_redemption(session: AsyncSession, payment: Payment) -> None:
    """Finalize on confirmed payment; release on failure so the limit is restored."""
    redemption = await session.scalar(
        select(VoucherRedemption).where(VoucherRedemption.payment_id == payment.id)
    )
    if redemption is None or redemption.status != "reserved":
        return
    if payment.status == "confirmed":
        redemption.status = "redeemed"
    elif payment.status in ("failed", "cancelled"):
        redemption.status = "released"


@dataclass(frozen=True, slots=True)
class RejectionOutcome:
    """What a rejected voucher attempt changed: newly throttled subject, newly locked voucher."""

    throttled: str | None
    locked_voucher_id: UUID | None


async def record_rejection(
    session: AsyncSession, error: VoucherError, caller: Caller, now: datetime
) -> RejectionOutcome:
    """Count a rejected attempt per account/address and against the matched voucher (FR-022)."""
    newly = await record_failure(session, FailedAttempt, VOUCHER_SCOPE, caller, now)
    locked: UUID | None = None
    if error.voucher_id is not None:
        voucher = await session.scalar(
            select(VoucherOffer).where(VoucherOffer.id == error.voucher_id).with_for_update()
        )
        if voucher is not None and voucher.locked_at is None:
            voucher.failed_attempt_count += 1
            if voucher.failed_attempt_count >= ITEM_LOCK_THRESHOLD:
                voucher.locked_at = now
                voucher.version += 1
                locked = voucher.id
    await session.flush()
    return RejectionOutcome(throttled=newly, locked_voucher_id=locked)


DisplayStatus = Literal["active", "not_yet_valid", "expired", "used_up", "deactivated"]
DISPLAY_STATUSES: tuple[DisplayStatus, ...] = (
    "deactivated",
    "not_yet_valid",
    "expired",
    "used_up",
    "active",
)
MAX_QUERY_LENGTH = 64
_PERCENTAGE_CEILING = 10000  # basis points: 100 %


class VoucherValidationError(Exception):
    """A voucher input broke a rule; carries the stable problem ``code`` and its ``field``."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail
        self.status_code, self.field = VOUCHER_PROBLEMS_007[code]


def _zone(tz: str | tzinfo) -> tzinfo:
    return ZoneInfo(tz) if isinstance(tz, str) else tz


def display_status(
    voucher: VoucherOffer, used: int, now: datetime, tz: str | tzinfo = "UTC"
) -> DisplayStatus:
    """The owner-facing status; the first match wins (feature 007, research R4).

    Deactivated (stored inactive, or locked after failed attempts), not yet valid, expired,
    used up, then active. Validity instants are compared in the studio time zone ``tz``,
    as redemption does; ``used`` counts reserved and redeemed redemptions.
    """
    zone = _zone(tz)
    local_now = now.astimezone(zone)
    if voucher.status != "active" or voucher.locked_at is not None:
        return "deactivated"
    if _utc(voucher.valid_from).astimezone(zone) > local_now:
        return "not_yet_valid"
    if voucher.valid_until is not None and _utc(voucher.valid_until).astimezone(zone) <= local_now:
        return "expired"
    if used >= voucher.redemption_limit:
        return "used_up"
    return "active"


def redemption_count_expr():
    """Correlated scalar subquery: reserved plus redeemed redemptions of ``VoucherOffer``."""
    return (
        select(func.count())
        .where(
            VoucherRedemption.voucher_offer_id == VoucherOffer.id,
            VoucherRedemption.status.in_(_COUNTED),
        )
        .correlate(VoucherOffer)
        .scalar_subquery()
    )


def display_status_expr(now: datetime, used=None):
    """SQL ``CASE`` equal to :func:`display_status`; ``now`` must be an aware instant.

    Instants are compared directly, which is the studio-time-zone comparison made portable.
    """
    count = used if used is not None else redemption_count_expr()
    now_utc = now.astimezone(UTC)
    return case(
        (or_(VoucherOffer.status != "active", VoucherOffer.locked_at.is_not(None)), "deactivated"),
        (VoucherOffer.valid_from > now_utc, "not_yet_valid"),
        (
            and_(VoucherOffer.valid_until.is_not(None), VoucherOffer.valid_until <= now_utc),
            "expired",
        ),
        (count >= VoucherOffer.redemption_limit, "used_up"),
        else_="active",
    )


def remaining_redemptions(voucher: VoucherOffer, used: int) -> int | None:
    """Uses left; ``None`` when the voucher has no limit."""
    if voucher.redemption_limit is None:
        return None
    return voucher.redemption_limit - used


async def redemption_count(session: AsyncSession, voucher_id: UUID) -> int:
    """Reserved plus redeemed redemptions of one voucher."""
    value = await session.scalar(
        select(func.count()).where(
            VoucherRedemption.voucher_offer_id == voucher_id,
            VoucherRedemption.status.in_(_COUNTED),
        )
    )
    return int(value or 0)


def normalize_query(q: str | None) -> str | None:
    """Trim and upper-case a search term; ``None`` when empty. Longer than 64 is a ValueError."""
    if q is None:
        return None
    term = normalize_code(q)
    if len(term) > MAX_QUERY_LENGTH:
        raise ValueError(f"q must be at most {MAX_QUERY_LENGTH} characters")
    return term or None


@dataclass(frozen=True, slots=True)
class VoucherListRow:
    """A listed voucher with its redemption count, computed in the list query."""

    voucher: VoucherOffer
    redemption_count: int

    @property
    def remaining(self) -> int | None:
        return remaining_redemptions(self.voucher, self.redemption_count)


def voucher_list_statement(
    *,
    now: datetime,
    status: Literal["active", "inactive"] | None = None,
    display: DisplayStatus | None = None,
) -> Select:
    """Select ``(VoucherOffer, redemption_count)`` for the owner list, without N+1.

    Retired pre-007 rows (no ``code_ciphertext``) are excluded. The caller adds the cursor and
    ordering; the code search happens in :func:`fetch_voucher_rows`, since codes are encrypted.
    """
    used = redemption_count_expr().label("redemption_count")
    statement = select(VoucherOffer, used).where(VoucherOffer.code_ciphertext.is_not(None))
    if status is not None:
        statement = statement.where(VoucherOffer.status == status)
    if display is not None:
        statement = statement.where(display_status_expr(now, redemption_count_expr()) == display)
    return statement


async def fetch_voucher_rows(
    session: AsyncSession, statement: Select, *, limit: int, q: str | None = None
) -> list[VoucherListRow]:
    """Run an ordered :func:`voucher_list_statement` query into at most ``limit`` rows.

    Without ``q`` the limit goes to SQL. With ``q`` the codes cannot be matched in SQL, so
    the candidate ids and ciphertexts stream in the statement's order, are decrypted here, and
    the first ``limit`` whose code contains the term (case-insensitively, literally) are kept
    before the full rows load. Callers pass ``limit + 1`` to detect a next page.
    """
    term = normalize_query(q)
    if term is None:
        result = await session.execute(statement.limit(limit))
        return [VoucherListRow(row[0], int(row[1] or 0)) for row in result]
    candidates = statement.with_only_columns(VoucherOffer.id, VoucherOffer.code_ciphertext)
    ids: list[UUID] = []
    for voucher_id, ciphertext in await session.execute(candidates):
        if term in decrypt_code(ciphertext, voucher_id):
            ids.append(voucher_id)
            if len(ids) >= limit:
                break
    if not ids:
        return []
    result = await session.execute(statement.where(VoucherOffer.id.in_(ids)))
    return [VoucherListRow(row[0], int(row[1] or 0)) for row in result]


def check_dates(valid_from: datetime, valid_until: datetime | None) -> None:
    """``validUntil`` must be after ``validFrom`` (create, and update against the stored start)."""
    if valid_until is not None and _utc(valid_until) <= _utc(valid_from):
        raise VoucherValidationError(VOUCHER_DATES_INVALID, "validUntil must be after validFrom")


def check_update(voucher: VoucherOffer, valid_until: datetime | None) -> None:
    """Validate a patched ``validUntil`` against the stored ``validFrom``."""
    check_dates(voucher.valid_from, valid_until)


async def create_voucher(
    session: AsyncSession,
    *,
    code: str,
    discount_type: str,
    discount_value: int,
    currency: str | None,
    eligibility: str,
    valid_from: datetime,
    valid_until: datetime | None,
    redemption_limit: int,
    per_student_limit: int,
    created_by: UUID,
    studio_currency: str | None = None,
) -> VoucherOffer:
    """Validate and add a voucher (flushed, not committed); the code is stored normalised.

    Raises :class:`VoucherValidationError` with ``voucher_percentage_too_high``,
    ``voucher_dates_invalid``, ``voucher_currency_mismatch`` (fixed discounts, when
    ``studio_currency`` is given), or ``voucher_code_taken`` (any case; retired pre-007 codes
    are free). The caller rolls back on error.
    """
    if discount_type == "percentage" and discount_value > _PERCENTAGE_CEILING:
        raise VoucherValidationError(
            VOUCHER_PERCENTAGE_TOO_HIGH, "A percentage discount cannot exceed 100 %"
        )
    check_dates(valid_from, valid_until)
    if discount_type == "fixed" and studio_currency is not None and currency != studio_currency:
        raise VoucherValidationError(
            VOUCHER_CURRENCY_MISMATCH, "A fixed discount must use the studio currency"
        )
    normalized = normalize_code(code)
    taken = VoucherValidationError(VOUCHER_CODE_TAKEN, "A voucher with this code already exists")
    digest = code_digest(normalized)
    if await session.scalar(select(VoucherOffer.id).where(VoucherOffer.code_digest == digest)):
        raise taken
    voucher_id = uuid4()
    voucher = VoucherOffer(
        id=voucher_id,
        code_digest=digest,
        code_ciphertext=encrypt_code(normalized, voucher_id),
        discount_type=discount_type,
        discount_value=discount_value,
        currency=currency if discount_type == "fixed" else None,
        eligibility=eligibility,
        valid_from=valid_from,
        valid_until=valid_until,
        redemption_limit=redemption_limit,
        per_student_limit=per_student_limit,
        status="active",
        version=1,
        created_by=created_by,
    )
    session.add(voucher)
    try:
        await session.flush()
    except IntegrityError:
        raise taken from None
    return voucher


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
