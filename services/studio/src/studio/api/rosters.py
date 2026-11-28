"""Roster and attendance routes for the owner and the assigned professor only."""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from iris_security.authorization import Action
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

from studio.api.bookings import Session
from studio.api.errors import PlanningProblem
from studio.api.public_catalog import (
    _decode_cursor,
    _encode_cursor,
    _iso,
    _parse_cursor_datetime,
)
from studio.api.support_actions import Audit
from studio.domain.attendance import (
    attendance_opens_at,
    attendance_window_end,
    read_only_reason,
    record_attendance,
    roster_bookings,
    roster_payment_status,
)
from studio.domain.listing import MAX_CURSOR_LENGTH, PAGE_SIZE, PageSize
from studio.identity_directory import (
    AuditUnavailable,
    IdentityDirectory,
    IdentityDirectoryUnavailable,
    get_identity_directory,
)
from studio.models import AttendanceRecord, Booking, ClassSession, WaitlistEntry
from studio.observability import attendance_owner_overrides, attendance_saves
from studio.security.teacher import Teacher, authorize, is_owner

router = APIRouter(tags=["Classes and bookings"])
FORMER_STUDENT = "Former student"
PROFILE_OPERATION = "identity.profiles.read"
logger = logging.getLogger("studio.attendance")


def get_now() -> datetime:
    """The request clock; tests override it to hit the attendance window edges exactly."""
    return datetime.now(UTC)


Now = Annotated[datetime, Depends(get_now)]


class AttendanceItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    bookingId: UUID  # noqa: N815
    status: Literal["attended", "absent", "not_marked"]


class AttendanceInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    records: Annotated[list[AttendanceItem], Field(min_length=1, max_length=500)]


@router.get("/classes/{class_id}/roster", operation_id="getClassRoster")
async def get_class_roster(
    class_id: UUID,
    principal: Teacher,
    session: Session,
    request: Request,
    now: Now,
    status_filter: Annotated[
        Literal["pending_payment", "confirmed", "attended", "absent"] | None,
        Query(alias="status"),
    ] = None,
    cursor: Annotated[str | None, Query(max_length=MAX_CURSOR_LENGTH)] = None,
    limit: PageSize = PAGE_SIZE,
) -> JSONResponse:
    """Attendee name, email, and booking/payment status only; nothing else is exposed.

    Oldest booking first, in cursor pages of 50 (FR-028); ``status`` narrows the roster.
    """
    item = await _class_for(session, principal, class_id, roster=True)
    after = _decode_cursor(cursor, _parse_cursor_datetime, UUID) if cursor else None
    rows = await roster_bookings(
        session, item.id, status=status_filter, after=after, limit=limit + 1
    )
    bookings = rows[:limit]
    next_cursor = (
        _encode_cursor(_iso(bookings[-1].created_at), str(bookings[-1].id))
        if len(rows) > limit
        else None
    )
    profiles = await _profiles(request, {booking.student_user_id for booking in bookings})
    marked = {
        record.booking_id: record.status
        for record in (
            await session.scalars(
                select(AttendanceRecord).where(
                    AttendanceRecord.booking_id.in_([booking.id for booking in bookings])
                )
            )
        ).all()
    }
    owner = is_owner(principal)
    body = {
        "classId": str(item.id),
        "class": {
            "id": str(item.id),
            "title": {"fr": item.title, "en": item.title_en},
            "startsAt": _iso(item.starts_at),
            "endsAt": _iso(item.ends_at),
            "attendanceOpensAt": _iso(attendance_opens_at(item.starts_at)),
            "status": item.status,
            "attendanceEditableUntil": (
                None if owner else _iso(attendance_window_end(item.ends_at, item.studio_timezone))
            ),
            "readOnlyReason": read_only_reason(item, principal, now),
        },
        "page": {"nextCursor": next_cursor},
        "attendees": [
            {
                "bookingId": str(booking.id),
                "studentId": str(booking.student_user_id),
                # Identity has no profile for a deleted student (FR-061).
                "name": profiles.get(booking.student_user_id, {}).get(
                    "displayName", FORMER_STUDENT
                ),
                "email": profiles.get(booking.student_user_id, {}).get("email", ""),
                "deletedStudent": booking.student_user_id not in profiles,
                "bookingStatus": booking.status,
                "paymentStatus": roster_payment_status(booking),
                # Feature 003 (FR-006): Identity's optional flag; older Identity omits it.
                "attendanceStatus": (
                    marked.get(booking.id) if booking.status in ("attended", "absent") else None
                ),
            }
            for booking in bookings
        ],
    }
    return JSONResponse(body, headers={"ETag": _etag(item.attendance_version)})


@router.get(
    "/classes/{class_id}/roster/{student_id}/contact", operation_id="getRosterStudentContact"
)
async def get_roster_student_contact(
    class_id: UUID,
    student_id: UUID,
    principal: Teacher,
    session: Session,
    directory: Annotated[IdentityDirectory, Depends(get_identity_directory)],
) -> JSONResponse:
    """Phone, address and birth date of one student related to the class (US1).

    The relation is checked here first; Identity is only asked for a related student.
    """
    await _class_for(session, principal, class_id, roster=True)
    booked = await session.scalar(
        select(Booking.id)
        .where(
            Booking.class_session_id == class_id,
            Booking.student_user_id == student_id,
            Booking.status.in_(("confirmed", "attended", "pending_payment")),
        )
        .limit(1)
    )
    if booked is None:
        booked = await session.scalar(
            select(WaitlistEntry.class_session_id)
            .where(
                WaitlistEntry.class_session_id == class_id,
                WaitlistEntry.student_user_id == student_id,
                WaitlistEntry.status.in_(("waiting", "offered")),
            )
            .limit(1)
        )
    if booked is None:
        raise _student_not_found()
    try:
        contacts = await directory.lookup_contacts({student_id})
    except IdentityDirectoryUnavailable:
        raise PlanningProblem(
            503, "identity.unavailable", None, "Student contact details are unavailable"
        ) from None
    contact = contacts.get(student_id)
    if contact is None:  # e.g. a deleted account
        raise _student_not_found()
    return JSONResponse(
        {
            "studentId": str(student_id),
            "phone": contact.get("phone"),
            "address": contact.get("address"),
            "birthDate": contact.get("birthDate"),
        }
    )


def _student_not_found() -> PlanningProblem:
    return PlanningProblem(404, "roster.student_not_found", None, "Student not found")


@router.put("/classes/{class_id}/attendance", operation_id="recordAttendance")
async def put_attendance(
    class_id: UUID,
    body: AttendanceInput,
    principal: Teacher,
    session: Session,
    now: Now,
    audit: Audit,
    request: Request,
    if_match: Annotated[str | None, Header(alias="If-Match")] = None,
) -> JSONResponse:
    """Record attendance; the professor window, version check, and skips are in the domain."""
    role = "owner" if is_owner(principal) else "professor"
    try:
        item = await _class_for(session, principal, class_id, roster=False)
    except HTTPException as error:
        if error.status_code == 403:
            attendance_saves.labels(outcome="denied", role=role).inc()
        raise
    expected = _version(if_match) if if_match is not None else None
    try:
        result = await record_attendance(
            session,
            item.id,
            principal.user_id,
            [record.model_dump() for record in body.records],
            now,
            owner=role == "owner",
            expected_version=expected,
        )
        await _audit(audit, principal, request, class_id, result)
        await session.commit()
    except AuditUnavailable:
        await session.rollback()
        attendance_saves.labels(outcome="invalid", role=role).inc()
        raise HTTPException(
            503, "The save could not be recorded in the audit trail; nothing was changed"
        ) from None
    except PlanningProblem as error:
        await session.rollback()
        attendance_saves.labels(outcome=_refusal_outcome(error), role=role).inc()
        logger.info(
            "attendance save refused",
            extra={"class_id": str(class_id), "code": error.code, "role": role},
        )
        raise
    outcome = "ok" if expected is not None else "no_version"
    attendance_saves.labels(outcome=outcome, role=role).inc()
    if result.after_window:
        attendance_owner_overrides.inc()
    logger.info(
        "attendance saved",
        extra={
            "class_id": str(class_id),
            "user_id": str(principal.user_id),
            "changed": result.changed,
            "skipped": len(result.skipped),
        },
    )
    return JSONResponse(
        {
            "classId": str(item.id),
            "attended": result.attended,
            "absent": result.absent,
            "cleared": result.cleared,
            "skipped": result.skipped,
            "records": [
                {
                    "bookingId": str(record.booking_id),
                    "status": record.status,
                    "recordedAt": _iso(record.recorded_at),
                }
                for record in result.saved
            ],
        },
        headers={"ETag": _etag(result.version)},
    )


def _etag(version: int) -> str:
    return f'"{version}"'


def _version(if_match: str) -> int:
    try:
        return int(if_match.strip().removeprefix("W/").strip('"'))
    except ValueError:
        raise PlanningProblem(
            412,
            "attendance_version_conflict",
            None,
            "If-Match must carry the class attendance version",
        ) from None


async def _audit(audit, principal, request: Request, class_id: UUID, result) -> None:
    """Write the owner-override events before the commit; a failure refuses the save.

    ``attendance.changed_after_window``: one per owner request after the professor window,
    even with nothing changed. ``bookingIds``/``states`` list the bookings this request changed
    (clears included, state ``not_marked``), comma-joined in matching order.
    ``attendance.marks_cleared``: one per request that cleared marks.
    """
    request_id = str(getattr(request.state, "request_id", "") or "unknown")
    if result.after_window:
        await audit.record_audit(
            "attendance.changed_after_window",
            actor_id=principal.user_id,
            request_id=request_id,
            metadata={
                "classId": str(class_id),
                "changedCount": len(result.changed_bookings),
                "bookingIds": ",".join(str(b) for b, _ in result.changed_bookings),
                "states": ",".join(state for _, state in result.changed_bookings),
            },
        )
    if result.cleared_booking_ids:
        await audit.record_audit(
            "attendance.marks_cleared",
            actor_id=principal.user_id,
            request_id=request_id,
            metadata={
                "classId": str(class_id),
                "clearedCount": len(result.cleared_booking_ids),
                "bookingIds": ",".join(str(b) for b in result.cleared_booking_ids),
            },
        )


def _refusal_outcome(error: PlanningProblem) -> str:
    if error.code == "attendance_window_closed":
        return "window_closed"
    if error.code == "attendance_version_conflict":
        return "conflict"
    if error.code == "attendance_clear_owner_only":
        return "denied"
    return "invalid"


async def _class_for(session, principal, class_id: UUID, *, roster: bool) -> ClassSession:
    item = await session.get(ClassSession, class_id)
    if item is None:
        raise HTTPException(404, "Class not found")
    await authorize(
        session,
        principal,
        own_action=(Action.READ_ASSIGNED_ROSTER if roster else Action.MANAGE_ASSIGNED_ATTENDANCE),
        owner_action=Action.READ_ALL_ROSTERS if roster else Action.MANAGE_ALL_CLASSES,
        assigned_teacher_id=item.teacher_user_id,
    )
    return item


async def _profiles(request: Request, user_ids: set[UUID]) -> dict[UUID, dict[str, Any]]:
    if not user_ids:
        return {}
    client = getattr(request.app.state, "identity_client", None)
    if client is None:
        raise HTTPException(503, "Attendee details are unavailable")
    try:
        response = await client.post_json(
            "/internal/v1/users/profiles",
            {"userIds": [str(user_id) for user_id in sorted(user_ids)]},
            operation=PROFILE_OPERATION,
            expected_statuses={200},
        )
        items = response.json()["items"]
        return {UUID(item["id"]): item for item in items}
    except Exception:  # Any failure fails closed without leaking upstream detail.
        raise HTTPException(503, "Attendee details are temporarily unavailable") from None
