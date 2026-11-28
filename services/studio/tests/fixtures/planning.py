"""Planning (feature 004) test helpers: locations, teacher headers, and seeded weeks of classes.

Use with :func:`fixtures.booking_api.booking_api`. Teacher requests carry a fresh multi-factor
sign-in unless ``mfa=False``, which sends ``X-Test-No-MFA`` (the stand-in for an expired one).
"""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest

from fixtures.booking_api import migrated_url
from studio.domain.locations import location_name_key
from studio.models import Booking, ClassSession, Location


@pytest.fixture(params=["sqlite", "postgresql"])
def planning_database_url(
    request: pytest.FixtureRequest, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Iterator[str]:
    """A migrated database on SQLite and, when ``STUDIO_TEST_POSTGRES_URL`` is set, PostgreSQL."""
    yield from migrated_url(request.param, tmp_path, monkeypatch)


def teacher_headers(
    user_id: UUID, *, owner: bool = False, mfa: bool = True, key: str | None = None
) -> dict[str, str]:
    """Headers for an owner or professor request through the test principal stub."""
    values = {"X-Test-User": str(user_id), "X-Test-Roles": "owner" if owner else "professor"}
    if not mfa:
        values["X-Test-No-MFA"] = "1"
    if key is not None:
        values["Idempotency-Key"] = key
    return values


async def add_location(sessions, name: str = "Salle 1", *, status: str = "active") -> UUID:
    """Insert a location and return its ID."""
    location_id = uuid4()
    async with sessions() as session, session.begin():
        position = 1 + len((await session.scalars(Location.__table__.select())).all())
        session.add(
            Location(
                id=location_id,
                name=name,
                name_key=location_name_key(name),
                status=status,
                position=position,
            )
        )
    return location_id


async def add_planning_class(
    sessions,
    *,
    teacher_id: UUID,
    starts_at: datetime,
    minutes: int = 60,
    title: str = "Flow",
    location_id: UUID | None = None,
    status: str = "scheduled",
    capacity: int = 10,
) -> UUID:
    """Insert one class at an exact instant and return its ID."""
    class_id = uuid4()
    async with sessions() as session, session.begin():
        session.add(
            ClassSession(
                id=class_id,
                teacher_user_id=teacher_id,
                title=title,
                starts_at=starts_at,
                ends_at=starts_at + timedelta(minutes=minutes),
                studio_timezone="Europe/Paris",
                location_id=location_id,
                capacity=capacity,
                status=status,
                version=1,
                created_by_user_id=teacher_id,
            )
        )
    return class_id


async def seed_two_teachers(
    sessions, owner_id: UUID, professor_id: UUID, *, weeks: int = 3
) -> dict[UUID, list[UUID]]:
    """Two classes per week for each teacher, starting next week; returns IDs by teacher."""
    start = datetime.now(UTC).replace(hour=9, minute=0, second=0, microsecond=0) + timedelta(days=7)
    created: dict[UUID, list[UUID]] = {owner_id: [], professor_id: []}
    for week in range(weeks):
        for offset, teacher in ((0, owner_id), (1, professor_id), (2, owner_id), (3, professor_id)):
            created[teacher].append(
                await add_planning_class(
                    sessions,
                    teacher_id=teacher,
                    starts_at=start + timedelta(days=7 * week + offset),
                    title=f"W{week} {offset}",
                )
            )
    return created


async def add_planning_booking(sessions, class_id: UUID, *, settlement: str = "free") -> UUID:
    """Insert a confirmed booking for a fresh student (``free``, ``payment``, or ``pass``)."""
    booking_id = uuid4()
    async with sessions() as session, session.begin():
        session.add(
            Booking(
                id=booking_id,
                class_session_id=class_id,
                student_user_id=uuid4(),
                status="confirmed",
                price_minor=0 if settlement == "free" else 1500,
                currency="EUR",
                settlement_type=settlement,
                payment_reference=uuid4() if settlement == "payment" else None,
                pass_reference=uuid4() if settlement == "pass" else None,
                idempotency_key=uuid4().hex,
                confirmed_at=datetime.now(UTC),
                version=1,
            )
        )
    return booking_id
