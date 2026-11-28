"""Operational statistics for the admin Overview (FR-025, FR-026, FR-068).

Owner: the whole studio. Professor: their own classes only. Business figures (finance) come
from commerce; this endpoint counts bookings, cancellations, fill rate, and waitlist offers.
"""

from datetime import UTC, date, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from studio.db import get_session
from studio.domain.periods import in_period, utc_window, validate_period
from studio.models import Booking, ClassSession, WaitlistEntry
from studio.security.teacher import Teacher, is_owner

router = APIRouter(tags=["Classes and bookings"])

_HELD = ("confirmed", "attended", "absent")
_FILLED = ("confirmed", "attended")
_OFFERED = ("offered", "converted", "expired")


@router.get("/admin/stats", operation_id="getOperationalStats")
async def get_operational_stats(
    principal: Teacher,
    session: Annotated[AsyncSession, Depends(get_session)],
    from_date: Annotated[date, Query(alias="fromDate")],
    to_date: Annotated[date, Query(alias="toDate")],
) -> dict[str, Any]:
    """Counts for classes whose local start date falls in [fromDate, toDate]."""
    validate_period(from_date, to_date)
    start, end = utc_window(from_date, to_date)
    statement = select(ClassSession).where(
        ClassSession.starts_at >= start, ClassSession.starts_at < end
    )
    if not is_owner(principal):
        statement = statement.where(ClassSession.teacher_user_id == principal.user_id)
    classes = [
        item
        for item in (await session.scalars(statement)).all()
        if in_period(item.starts_at, item.studio_timezone, from_date, to_date)
    ]
    ids = [item.id for item in classes]
    counts: dict[tuple, int] = {}
    offers: dict[str, int] = {}
    if ids:
        rows = await session.execute(
            select(Booking.class_session_id, Booking.status, func.count())
            .where(Booking.class_session_id.in_(ids))
            .group_by(Booking.class_session_id, Booking.status)
        )
        counts = {(class_id, status): count for class_id, status, count in rows}
        offer_rows = await session.execute(
            select(WaitlistEntry.status, func.count())
            .where(WaitlistEntry.class_session_id.in_(ids), WaitlistEntry.status.in_(_OFFERED))
            .group_by(WaitlistEntry.status)
        )
        offers = dict(offer_rows.all())

    def booked(class_id, statuses) -> int:
        return sum(counts.get((class_id, status), 0) for status in statuses)

    now = datetime.now(UTC)
    started = [
        item
        for item in classes
        if item.status != "cancelled"
        and (
            item.starts_at.replace(tzinfo=UTC) if item.starts_at.tzinfo is None else item.starts_at
        )
        <= now
    ]
    fill_rates = [min(booked(item.id, _FILLED) / item.capacity, 1.0) for item in started]
    return {
        "bookings": sum(booked(item.id, _HELD) for item in classes),
        "cancellations": sum(booked(item.id, ("cancelled",)) for item in classes),
        "averageFillRate": round(sum(fill_rates) / len(fill_rates), 4) if fill_rates else 0.0,
        "waitlistOffersMade": sum(offers.values()),
        "waitlistOffersClaimed": offers.get("converted", 0),
    }
