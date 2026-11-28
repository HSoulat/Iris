"""Feature 011 US1 (T014): who may read a student's contact card, and the recent-MFA rule."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.booking_api import booking_api, headers, migrated_url
from fixtures.planning import add_planning_class, teacher_headers
from fixtures.roster_contact import ContactDirectory, add_student_booking

from studio.identity_directory import get_identity_directory
from studio.main import app

STARTS = datetime.now(UTC) + timedelta(days=3)


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def test_denied_callers_never_reach_identity(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            directory = ContactDirectory()
            app.dependency_overrides[get_identity_directory] = lambda: directory
            teacher = uuid4()
            class_id = await add_planning_class(sessions, teacher_id=teacher, starts_at=STARTS)
            student = await add_student_booking(sessions, class_id)
            path = f"/api/v1/classes/{class_id}/roster/{student}/contact"
            cases = [
                ("another teacher", teacher_headers(uuid4()), 403),
                ("the student themself", headers(student), 403),
                ("another student", headers(uuid4()), 403),
                ("assigned teacher without recent MFA", teacher_headers(teacher, mfa=False), 403),
                (
                    "owner without recent MFA",
                    teacher_headers(uuid4(), owner=True, mfa=False),
                    403,
                ),
                ("signed out", {}, 401),
            ]
            for label, case_headers, expected in cases:
                response = await client.get(path, headers=case_headers)
                assert response.status_code == expected, label
                assert "phone" not in response.text, label
            assert directory.calls == []
            allowed = await client.get(path, headers=teacher_headers(teacher))
            assert allowed.status_code == 200

    asyncio.run(scenario())


def test_reassignment_moves_contact_access_to_the_substitute(database_url: str) -> None:
    async def scenario() -> None:
        from studio.models import ClassSession

        async with booking_api(database_url) as (client, sessions):
            app.dependency_overrides[get_identity_directory] = ContactDirectory
            previous, substitute = uuid4(), uuid4()
            class_id = await add_planning_class(sessions, teacher_id=previous, starts_at=STARTS)
            student = await add_student_booking(sessions, class_id)
            path = f"/api/v1/classes/{class_id}/roster/{student}/contact"
            assert (await client.get(path, headers=teacher_headers(previous))).status_code == 200
            async with sessions() as session, session.begin():
                (await session.get(ClassSession, class_id)).teacher_user_id = substitute
            assert (await client.get(path, headers=teacher_headers(previous))).status_code == 403
            assert (await client.get(path, headers=teacher_headers(substitute))).status_code == 200

    asyncio.run(scenario())
