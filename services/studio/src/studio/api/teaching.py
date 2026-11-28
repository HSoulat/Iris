"""The professor's "My class" lookup (012 US2, FR-006, FR-007, FR-011)."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from iris_security.authorization import Action, Principal, ResourceScope, denial_code, is_authorized
from iris_security.http import require_principal
from sqlalchemy import select

from studio.api.bookings import Session
from studio.api.errors import PlanningProblem
from studio.api.public_catalog import _iso
from studio.api.rosters import Now
from studio.domain.attendance import MARKABLE_CLASS_STATUSES
from studio.domain.class_pick import PICK_WINDOW, pick_current_class
from studio.domain.presentation import localized
from studio.models import ClassSession
from studio.observability import my_class_picks
from studio.security.teacher import studio_id

router = APIRouter(tags=["Classes and bookings"])
logger = logging.getLogger("studio.teaching")


@dataclass(frozen=True)
class _Candidate:
    """A class row with UTC-aware times (SQLite returns naive datetimes)."""

    id: UUID
    title: str
    title_en: str | None
    starts_at: datetime
    ends_at: datetime


def _candidate(row: ClassSession) -> _Candidate:
    def aware(value: datetime) -> datetime:
        return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)

    return _Candidate(row.id, row.title, row.title_en, aware(row.starts_at), aware(row.ends_at))


def _count(outcome: str) -> None:
    my_class_picks.labels(outcome=outcome).inc()
    logger.info("my_class_picked", extra={"outcome": outcome})


@router.get("/me/teaching/current-class", operation_id="getMyCurrentClass")
async def get_my_current_class(
    principal: Annotated[Principal, Depends(require_principal)],
    session: Session,
    now: Now,
) -> JSONResponse:
    """The caller's class to open: running, starting soon, just ended, or the next one."""
    scope = ResourceScope(studio_id=await studio_id(session), assigned_teacher_id=principal.user_id)
    if not is_authorized(principal, Action.READ_ASSIGNED_CLASS, scope):
        _count("refused")
        raise PlanningProblem(
            403,
            denial_code(principal, Action.READ_ASSIGNED_CLASS, scope),
            None,
            "Teacher access is required",
        )
    mine = (
        ClassSession.teacher_user_id == principal.user_id,
        ClassSession.status.in_(MARKABLE_CLASS_STATUSES),
    )
    rows = await session.scalars(
        select(ClassSession).where(
            *mine,
            ClassSession.starts_at <= now + PICK_WINDOW,
            ClassSession.ends_at >= now - PICK_WINDOW,
        )
    )
    candidates = [_candidate(row) for row in rows]
    pick = pick_current_class(candidates, None, now)
    if pick.klass is None:
        upcoming = await session.scalar(
            select(ClassSession)
            .where(*mine, ClassSession.starts_at > now)
            .order_by(ClassSession.starts_at, ClassSession.id)
            .limit(1)
        )
        pick = pick_current_class([], _candidate(upcoming) if upcoming else None, now)
    _count(pick.outcome)
    klass: Any = pick.klass
    body = {
        "outcome": pick.outcome,
        "class": None
        if klass is None
        else {
            "id": str(klass.id),
            "title": localized(klass.title, klass.title_en),
            "startsAt": _iso(klass.starts_at),
            "endsAt": _iso(klass.ends_at),
        },
    }
    return JSONResponse(body, headers={"Cache-Control": "no-store"})
