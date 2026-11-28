"""Immutable session-pass ledger: grant, consume, restore, refund, and adjustment.

Every entry records the studio time zone in force and the local date it gives (FR-068);
callers with a studio client pass ``timezone=await studio_timezone(studio)``.

Balances are always derived from entries. Every write carries an idempotency key; a retry
with the same key returns the original entry instead of moving another session.
"""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from commerce.models import PassLedgerEntry, StudentPass
from commerce.models.payment import default_timezone


class PassLedgerError(Exception):
    """A ledger rule rejected the movement; ``status_code`` maps it to the API."""

    def __init__(self, detail: str, status_code: int = 409) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code


def utc(value: datetime) -> datetime:
    """Normalize naive SQLite timestamps and aware values to UTC."""
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def zone_of(name: str) -> ZoneInfo:
    """The named zone, or the configured default when the name is unknown."""
    try:
        return ZoneInfo(name)
    except ZoneInfoNotFoundError:
        return ZoneInfo(default_timezone())


async def balance(session: AsyncSession, pass_id: UUID) -> int:
    """Return remaining sessions as the sum of all ledger deltas."""
    total = await session.scalar(
        select(func.coalesce(func.sum(PassLedgerEntry.session_delta), 0)).where(
            PassLedgerEntry.student_pass_id == pass_id
        )
    )
    return int(total or 0)


async def sessions_used(session: AsyncSession, pass_id: UUID) -> int:
    """Return consumed sessions not later restored (zero-use refund eligibility)."""
    consumed = await session.scalar(
        select(func.count()).where(
            PassLedgerEntry.student_pass_id == pass_id, PassLedgerEntry.entry_type == "consume"
        )
    )
    restored = await session.scalar(
        select(func.count()).where(
            PassLedgerEntry.student_pass_id == pass_id, PassLedgerEntry.entry_type == "restore"
        )
    )
    return int(consumed or 0) - int(restored or 0)


async def lock_pass(session: AsyncSession, pass_id: UUID) -> StudentPass:
    """Load a pass under a row lock so concurrent movements serialize."""
    student_pass = await session.scalar(
        select(StudentPass).where(StudentPass.id == pass_id).with_for_update()
    )
    if student_pass is None:
        raise PassLedgerError("Pass not found", 404)
    return student_pass


async def grant(
    session: AsyncSession,
    student_pass: StudentPass,
    sessions: int,
    *,
    idempotency_key: str,
    created_by: str,
    now: datetime | None = None,
    timezone: str | None = None,
) -> PassLedgerEntry:
    """Grant purchased or seeded sessions exactly once."""
    if sessions < 1:
        raise PassLedgerError("A grant must add at least one session", 422)
    return await _append(
        session,
        student_pass,
        "grant",
        sessions,
        idempotency_key=idempotency_key,
        created_by=created_by,
        now=now,
        timezone=timezone,
    )


async def consume(
    session: AsyncSession,
    student_pass: StudentPass,
    *,
    booking_id: UUID,
    idempotency_key: str,
    now: datetime | None = None,
    timezone: str | None = None,
) -> PassLedgerEntry:
    """Consume one session for a booking from an active, unexpired pass with balance."""
    current_time = now or datetime.now(UTC)
    existing = await _by_key(session, idempotency_key)
    if existing is not None:
        return existing
    if student_pass.status != "active":
        raise PassLedgerError(f"Pass is {student_pass.status}")
    if not utc(student_pass.valid_from) <= current_time < utc(student_pass.expires_at):
        raise PassLedgerError("Pass is not valid at this time")
    if await balance(session, student_pass.id) < 1:
        raise PassLedgerError("Pass has no remaining sessions")
    entry = await _append(
        session,
        student_pass,
        "consume",
        -1,
        idempotency_key=idempotency_key,
        created_by="student",
        booking_id=booking_id,
        now=current_time,
        timezone=timezone,
    )
    if await balance(session, student_pass.id) == 0:
        student_pass.status = "exhausted"
    return entry


async def restore(
    session: AsyncSession,
    student_pass: StudentPass,
    *,
    booking_id: UUID,
    idempotency_key: str,
    reason: str,
    class_cancellation_id: UUID | None = None,
    now: datetime | None = None,
    timezone: str | None = None,
) -> PassLedgerEntry:
    """Restore the session consumed for a booking once; never restores unconsumed sessions."""
    existing = await _by_key(session, idempotency_key)
    if existing is not None:
        return existing
    consumed = await session.scalar(
        select(func.count()).where(
            PassLedgerEntry.student_pass_id == student_pass.id,
            PassLedgerEntry.booking_reference == booking_id,
            PassLedgerEntry.entry_type == "consume",
        )
    )
    restored = await session.scalar(
        select(func.count()).where(
            PassLedgerEntry.student_pass_id == student_pass.id,
            PassLedgerEntry.booking_reference == booking_id,
            PassLedgerEntry.entry_type == "restore",
        )
    )
    if int(consumed or 0) <= int(restored or 0):
        raise PassLedgerError("No consumed session is available to restore for this booking")
    entry = await _append(
        session,
        student_pass,
        "restore",
        1,
        idempotency_key=idempotency_key,
        created_by="system",
        booking_id=booking_id,
        reason=reason,
        class_cancellation_id=class_cancellation_id,
        now=now,
        timezone=timezone,
    )
    if student_pass.status == "exhausted":
        student_pass.status = "active"
    return entry


async def refund_unused(
    session: AsyncSession,
    student_pass: StudentPass,
    *,
    idempotency_key: str,
    now: datetime | None = None,
    timezone: str | None = None,
) -> PassLedgerEntry:
    """Zero out an unused pass for refund and mark it refunded; allowed only at zero use."""
    existing = await _by_key(session, idempotency_key)
    if existing is not None:
        return existing
    if student_pass.status not in ("active", "expired"):
        raise PassLedgerError(f"Pass is {student_pass.status}")
    if await sessions_used(session, student_pass.id) != 0:
        raise PassLedgerError("Only passes with no sessions used can be refunded")
    remaining = await balance(session, student_pass.id)
    entry = await _append(
        session,
        student_pass,
        "refund",
        -remaining,
        idempotency_key=idempotency_key,
        created_by="student",
        reason="unused_pass",
        now=now,
        timezone=timezone,
    )
    student_pass.status = "refunded"
    return entry


async def forfeit_remaining(
    session: AsyncSession,
    student_pass: StudentPass,
    *,
    idempotency_key: str,
    now: datetime | None = None,
    timezone: str | None = None,
) -> PassLedgerEntry | None:
    """Zero a pass whose owner deleted their account and revoke it (FR-060); once per key.

    Returns ``None`` when nothing remains to forfeit.
    """
    existing = await _by_key(session, idempotency_key)
    if existing is not None:
        return existing
    remaining = await balance(session, student_pass.id)
    student_pass.status = "revoked"
    if remaining <= 0:
        return None
    return await _append(
        session,
        student_pass,
        "adjustment",
        -remaining,
        idempotency_key=idempotency_key,
        created_by="account_deletion",
        reason="account_deleted",
        now=now,
        timezone=timezone,
    )


async def _by_key(session: AsyncSession, key: str) -> PassLedgerEntry | None:
    return await session.scalar(
        select(PassLedgerEntry).where(PassLedgerEntry.idempotency_key == key)
    )


async def _append(
    session: AsyncSession,
    student_pass: StudentPass,
    entry_type: str,
    delta: int,
    *,
    idempotency_key: str,
    created_by: str,
    booking_id: UUID | None = None,
    reason: str | None = None,
    class_cancellation_id: UUID | None = None,
    now: datetime | None = None,
    timezone: str | None = None,
) -> PassLedgerEntry:
    existing = await _by_key(session, idempotency_key)
    if existing is not None:
        if existing.student_pass_id != student_pass.id or existing.entry_type != entry_type:
            raise PassLedgerError("Idempotency key was used for a different movement", 422)
        return existing
    moment = now or datetime.now(UTC)
    zone_name = timezone or default_timezone()
    entry = PassLedgerEntry(
        student_pass_id=student_pass.id,
        booking_reference=booking_id,
        class_cancellation_reference=class_cancellation_id,
        entry_type=entry_type,
        session_delta=delta,
        idempotency_key=idempotency_key,
        created_by=created_by,
        reason=reason,
        created_at=moment,
        local_timezone=zone_name,
        local_date=utc(moment).astimezone(zone_of(zone_name)).date(),
    )
    session.add(entry)
    await session.flush()
    return entry
