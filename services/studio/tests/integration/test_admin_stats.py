"""Operational statistics for a studio-local period (FR-025, FR-026, FR-068)."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from uuid import uuid4
from zoneinfo import ZoneInfo

import pytest
from fixtures.booking_api import booking_api, headers, migrated_url

from studio.models import Booking, ClassSession, WaitlistEntry

PARIS = ZoneInfo("Europe/Paris")


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


def _class(teacher, starts_local: datetime, *, zone: str = "Europe/Paris", **overrides):
    starts_at = starts_local.astimezone(UTC)
    return ClassSession(
        id=uuid4(),
        teacher_user_id=teacher,
        title="Flow",
        starts_at=starts_at,
        ends_at=starts_at + timedelta(hours=1),
        studio_timezone=zone,
        capacity=overrides.pop("capacity", 4),
        status=overrides.pop("status", "scheduled"),
        created_by_user_id=teacher,
        **overrides,
    )


def _booking(item: ClassSession, status: str) -> Booking:
    return Booking(
        class_session_id=item.id,
        student_user_id=uuid4(),
        status=status,
        price_minor=0,
        currency="EUR",
        idempotency_key=uuid4().hex,
        expires_at=datetime.now(UTC) + timedelta(minutes=10)
        if status == "pending_payment"
        else None,
    )


def test_stats_for_a_period_with_professor_scope(database_url: str) -> None:
    owner, maya, leo = uuid4(), uuid4(), uuid4()
    # September 2026 (in the past): classes judged by their own recorded time zone.
    october_2 = _class(maya, datetime(2026, 9, 2, 18, 0, tzinfo=PARIS))
    # 02:30 in Paris on 1 October is still 30 September in New York: by its own zone it is
    # a September class, so a later studio time-zone change never moves it.
    halloween = _class(
        leo,
        datetime(2026, 9, 30, 20, 30, tzinfo=ZoneInfo("America/New_York")),
        zone="America/New_York",
    )
    november = _class(maya, datetime(2026, 10, 3, 9, 0, tzinfo=PARIS))
    cancelled = _class(maya, datetime(2026, 9, 5, 9, 0, tzinfo=PARIS), status="cancelled")
    records = [
        october_2,
        halloween,
        november,
        cancelled,
        _booking(october_2, "confirmed"),
        _booking(october_2, "attended"),
        _booking(october_2, "cancelled"),
        _booking(halloween, "attended"),
        _booking(halloween, "absent"),
        _booking(november, "confirmed"),
        _booking(cancelled, "cancelled"),
        WaitlistEntry(
            class_session_id=october_2.id,
            student_user_id=uuid4(),
            status="converted",
            idempotency_key=uuid4().hex,
            rank=1,
            created_at=datetime.now(UTC),
        ),
        WaitlistEntry(
            class_session_id=october_2.id,
            student_user_id=uuid4(),
            status="expired",
            idempotency_key=uuid4().hex,
            rank=2,
            created_at=datetime.now(UTC),
        ),
    ]

    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            async with sessions() as session, session.begin():
                # Classes first: PostgreSQL enforces the foreign keys of the rows that follow.
                session.add_all([r for r in records if isinstance(r, ClassSession)])
                await session.flush()
                session.add_all([r for r in records if not isinstance(r, ClassSession)])
            october = {"fromDate": "2026-09-01", "toDate": "2026-09-30"}
            response = await client.get(
                "/api/v1/admin/stats", params=october, headers=headers(owner, roles="owner")
            )
            assert response.status_code == 200, response.text
            body = response.json()
            assert body["bookings"] == 4  # confirmed, attended (x2), absent
            assert body["cancellations"] == 2  # one by a student, one by the class
            # Fill rate over scheduled classes that started: (1+1)/4 and (1+0)/4.
            assert body["averageFillRate"] == pytest.approx((0.5 + 0.25) / 2)
            assert body["waitlistOffersMade"] == 2
            assert body["waitlistOffersClaimed"] == 1

            mine = await client.get(
                "/api/v1/admin/stats", params=october, headers=headers(maya, roles="professor")
            )
            assert mine.status_code == 200
            assert mine.json()["bookings"] == 2
            assert mine.json()["cancellations"] == 2

            student = await client.get(
                "/api/v1/admin/stats", params=october, headers=headers(uuid4())
            )
            assert student.status_code == 403
            reversed_ = {"fromDate": "2026-10-31", "toDate": "2026-10-01"}
            too_long = {"fromDate": "2025-01-01", "toDate": "2026-10-31"}
            for params in (reversed_, too_long):
                bad = await client.get(
                    "/api/v1/admin/stats", params=params, headers=headers(owner, roles="owner")
                )
                assert bad.status_code == 422

    asyncio.run(scenario())


def test_period_boundaries_are_inclusive_local_dates(database_url: str) -> None:
    owner = uuid4()
    late = _class(owner, datetime(2026, 10, 31, 23, 30, tzinfo=PARIS))
    records = [late, _booking(late, "confirmed")]

    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            async with sessions() as session, session.begin():
                # Classes first: PostgreSQL enforces the foreign keys of the rows that follow.
                session.add_all([r for r in records if isinstance(r, ClassSession)])
                await session.flush()
                session.add_all([r for r in records if not isinstance(r, ClassSession)])
            for from_date, to_date, expected in (
                (date(2026, 10, 31), date(2026, 10, 31), 1),
                (date(2026, 11, 1), date(2026, 11, 30), 0),
            ):
                response = await client.get(
                    "/api/v1/admin/stats",
                    params={"fromDate": from_date.isoformat(), "toDate": to_date.isoformat()},
                    headers=headers(owner, roles="owner"),
                )
                assert response.json()["bookings"] == expected

    asyncio.run(scenario())
