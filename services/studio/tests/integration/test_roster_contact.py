"""Feature 011 US1 (T014): the roster contact card of a student, behind the relation check."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.booking_api import booking_api, migrated_url
from fixtures.planning import add_planning_class, teacher_headers
from fixtures.roster_contact import (
    ADDRESS,
    ContactDirectory,
    add_student_booking,
    add_waitlist_entry,
)

from studio.identity_directory import get_identity_directory
from studio.main import app
from studio.models import Booking, WaitlistEntry

STARTS = datetime.now(UTC) + timedelta(days=3)


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def url(class_id, student_id) -> str:
    return f"/api/v1/classes/{class_id}/roster/{student_id}/contact"


def test_assigned_teacher_reads_contact_of_booked_waitlisted_and_attended(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            directory = ContactDirectory()
            app.dependency_overrides[get_identity_directory] = lambda: directory
            teacher = uuid4()
            class_id = await add_planning_class(sessions, teacher_id=teacher, starts_at=STARTS)
            students = [
                await add_student_booking(sessions, class_id, status="confirmed"),
                await add_student_booking(sessions, class_id, status="attended"),
                await add_waitlist_entry(sessions, class_id),
            ]
            for student in students:
                response = await client.get(
                    url(class_id, student), headers=teacher_headers(teacher)
                )
                assert response.status_code == 200, response.text
                assert response.json() == {
                    "studentId": str(student),
                    "phone": "+33612345678",
                    "address": ADDRESS,
                    "birthDate": "1990-04-02",
                }
            assert directory.calls == [{s} for s in students]  # one student per lookup

    asyncio.run(scenario())


def test_missing_values_are_returned_as_null(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            teacher = uuid4()

            class Empty(ContactDirectory):
                async def lookup_contacts(self, ids):
                    return {
                        i: {"id": str(i), "phone": None, "address": None, "birthDate": None}
                        for i in ids
                    }

            app.dependency_overrides[get_identity_directory] = Empty
            class_id = await add_planning_class(sessions, teacher_id=teacher, starts_at=STARTS)
            student = await add_student_booking(sessions, class_id)
            response = await client.get(url(class_id, student), headers=teacher_headers(teacher))
            assert response.status_code == 200
            assert response.json() == {
                "studentId": str(student),
                "phone": None,
                "address": None,
                "birthDate": None,
            }

    asyncio.run(scenario())


def test_owner_reads_contact_in_any_class(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            app.dependency_overrides[get_identity_directory] = ContactDirectory
            class_id = await add_planning_class(sessions, teacher_id=uuid4(), starts_at=STARTS)
            student = await add_student_booking(sessions, class_id)
            response = await client.get(
                url(class_id, student), headers=teacher_headers(uuid4(), owner=True)
            )
            assert response.status_code == 200
            assert response.json()["studentId"] == str(student)

    asyncio.run(scenario())


def test_no_active_relation_is_404_and_identity_is_not_asked(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            directory = ContactDirectory()
            app.dependency_overrides[get_identity_directory] = lambda: directory
            teacher = uuid4()
            class_id = await add_planning_class(sessions, teacher_id=teacher, starts_at=STARTS)
            other_class = await add_planning_class(sessions, teacher_id=teacher, starts_at=STARTS)
            cancelled = await add_student_booking(sessions, class_id, status="cancelled")
            withdrawn = await add_waitlist_entry(sessions, class_id, status="withdrawn")
            elsewhere = await add_student_booking(sessions, other_class)
            for student in (cancelled, withdrawn, elsewhere, uuid4()):
                response = await client.get(
                    url(class_id, student), headers=teacher_headers(teacher)
                )
                assert response.status_code == 404
                assert response.json()["code"] == "roster.student_not_found"
            owner = teacher_headers(uuid4(), owner=True)
            denied = await client.get(url(class_id, cancelled), headers=owner)
            assert denied.status_code == 404
            assert directory.calls == []

    asyncio.run(scenario())


def test_unknown_class_is_404(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            app.dependency_overrides[get_identity_directory] = ContactDirectory
            response = await client.get(
                url(uuid4(), uuid4()), headers=teacher_headers(uuid4(), owner=True)
            )
            assert response.status_code == 404

    asyncio.run(scenario())


def test_identity_failure_fails_closed_with_503(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            app.dependency_overrides[get_identity_directory] = lambda: ContactDirectory(fail=True)
            teacher = uuid4()
            class_id = await add_planning_class(sessions, teacher_id=teacher, starts_at=STARTS)
            student = await add_student_booking(sessions, class_id)
            response = await client.get(url(class_id, student), headers=teacher_headers(teacher))
            assert response.status_code == 503
            assert response.json()["code"] == "identity.unavailable"
            assert "phone" not in response.text

    asyncio.run(scenario())


def test_pending_payment_booking_and_offered_waitlist_count_as_related(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            app.dependency_overrides[get_identity_directory] = ContactDirectory
            teacher = uuid4()
            class_id = await add_planning_class(sessions, teacher_id=teacher, starts_at=STARTS)
            other_class = await add_planning_class(sessions, teacher_id=teacher, starts_at=STARTS)
            pending, offered = uuid4(), uuid4()
            offer_booking = uuid4()
            async with sessions() as session, session.begin():
                for booking_id, cls, student in (
                    (uuid4(), class_id, pending),
                    (offer_booking, other_class, offered),
                ):
                    session.add(
                        Booking(
                            id=booking_id,
                            class_session_id=cls,
                            student_user_id=student,
                            status="pending_payment",
                            price_minor=0,
                            currency="EUR",
                            settlement_type="free",
                            idempotency_key=uuid4().hex,
                            expires_at=datetime.now(UTC) + timedelta(hours=1),
                            version=1,
                        )
                    )
                await session.flush()
                session.add(
                    WaitlistEntry(
                        class_session_id=class_id,
                        student_user_id=offered,
                        status="offered",
                        idempotency_key=uuid4().hex,
                        rank=Decimal(1),
                        offered_booking_id=offer_booking,
                        offer_expires_at=datetime.now(UTC) + timedelta(hours=1),
                        created_at=datetime.now(UTC),
                    )
                )
            for student in (pending, offered):
                response = await client.get(
                    url(class_id, student), headers=teacher_headers(teacher)
                )
                assert response.status_code == 200, response.text

    asyncio.run(scenario())


def test_student_missing_in_identity_is_404(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            app.dependency_overrides[get_identity_directory] = lambda: ContactDirectory(known=set())
            teacher = uuid4()
            class_id = await add_planning_class(sessions, teacher_id=teacher, starts_at=STARTS)
            student = await add_student_booking(sessions, class_id)
            response = await client.get(url(class_id, student), headers=teacher_headers(teacher))
            assert response.status_code == 404
            assert response.json()["code"] == "roster.student_not_found"

    asyncio.run(scenario())
