"""Student-owned waitlist listing and withdrawal routes."""

from __future__ import annotations

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import and_, or_, select

from studio.api.bookings import IdempotencyKey, Session, Student, waitlist_response
from studio.api.public_catalog import _decode_cursor, _encode_cursor, _iso, _parse_cursor_datetime
from studio.domain.bookings import BookingError
from studio.domain.waitlist import withdraw
from studio.models import WaitlistEntry

router = APIRouter()


@router.get("/waitlist", operation_id="listMyWaitlistEntries", tags=["Classes and bookings"])
async def list_my_waitlist_entries(
    principal: Student,
    session: Session,
    cursor: Annotated[str | None, Query(max_length=512)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
) -> dict[str, Any]:
    """List the caller's waitlist entries, newest first, including any active offer."""
    statement = select(WaitlistEntry).where(WaitlistEntry.student_user_id == principal.user_id)
    if cursor:
        created_at, entry_id = _decode_cursor(cursor, _parse_cursor_datetime, UUID)
        statement = statement.where(
            or_(
                WaitlistEntry.created_at < created_at,
                and_(WaitlistEntry.created_at == created_at, WaitlistEntry.id < entry_id),
            )
        )
    rows = list(
        (
            await session.scalars(
                statement.order_by(WaitlistEntry.created_at.desc(), WaitlistEntry.id.desc()).limit(
                    limit + 1
                )
            )
        ).all()
    )
    visible = rows[:limit]
    next_cursor = (
        _encode_cursor(_iso(visible[-1].created_at), str(visible[-1].id))
        if len(rows) > limit
        else None
    )
    return {
        "items": [await waitlist_response(session, entry) for entry in visible],
        "page": {"nextCursor": next_cursor},
    }


@router.delete(
    "/waitlist/{waitlist_entry_id}",
    operation_id="withdrawFromWaitlist",
    tags=["Classes and bookings"],
)
async def withdraw_from_waitlist(
    waitlist_entry_id: UUID,
    principal: Student,
    session: Session,
    idempotency_key: IdempotencyKey,
) -> dict[str, Any]:
    """Withdraw an owned entry; an offered reservation is released to the next waiter."""
    del idempotency_key  # Withdrawal is naturally idempotent on the entry's terminal state.
    try:
        entry = await withdraw(session, entry_id=waitlist_entry_id, student_id=principal.user_id)
        await session.commit()
    except BookingError as error:
        await session.rollback()
        raise HTTPException(status_code=error.status_code, detail=error.detail) from None
    return await waitlist_response(session, entry)
