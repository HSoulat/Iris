"""Public display name (feature 011, US3): staff-only write, public teachers, export, erasure."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.identity_api import (
    STUDIO_ID,
    add_web_session,
    as_user,
    identity_api,
    migrated_url,
)
from fixtures.personal_data import FakeServices, api_with_services
from iris_security.principal import SESSION_COOKIE_NAME
from sqlalchemy import select

from identity.domain import account_deletion
from identity.models import AgreementAcceptance, User

URL = "/api/v1/me/profile"
NOW = datetime(2026, 11, 8, 9, 0, tzinfo=UTC)


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def _h(user, roles: str, version: int = 1) -> dict[str, str]:
    return {**as_user(user, roles), "If-Match": f'"{version}"'}


async def _set(harness, user, roles: str, value, version: int = 1):
    return await harness.client.patch(
        URL, json={"publicDisplayName": value}, headers=_h(user, roles, version)
    )


@pytest.mark.parametrize("role", ["owner", "professor"])
def test_staff_set_change_and_clear_the_public_name(database_url: str, role: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            user = await harness.add_user("lea@iris.test", (role,), name="Léa Martin")
            before = (await harness.client.get(URL, headers=as_user(user, role))).json()
            assert before["publicDisplayNameAllowed"] is True
            assert before["publicDisplayName"] is None

            saved = await _set(harness, user, role, "  Léa M.  ")
            assert saved.status_code == 200, saved.text
            assert saved.json()["publicDisplayName"] == "Léa M."
            assert saved.headers["ETag"] == '"2"'
            changed = await _set(harness, user, role, "x" * 60, version=2)
            assert changed.json()["publicDisplayName"] == "x" * 60
            cleared = await _set(harness, user, role, None, version=3)
            assert cleared.status_code == 200, cleared.text
            assert cleared.json()["publicDisplayName"] is None

    asyncio.run(scenario())


def test_invalid_public_names_are_refused_with_field(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            user = await harness.add_user("lea@iris.test", ("professor",), name="Léa Martin")
            for value in ("", "   ", "Léa\nM.", "Léa\x00"):
                response = await _set(harness, user, "professor", value)
                assert response.status_code == 422, response.text
                assert response.json()["code"] == "profile.public_name_invalid"
                assert response.json()["field"] == "publicDisplayName"
            long = await _set(harness, user, "professor", "x" * 61)
            assert long.status_code == 422
            assert long.json()["code"] == "profile.public_name_too_long"
            assert long.json()["field"] == "publicDisplayName"

    asyncio.run(scenario())


def test_staff_need_recent_mfa_to_set_the_public_name(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            user = await harness.add_user("lea@iris.test", ("professor",), name="Léa Martin")
            headers = {**_h(user, "professor"), "X-Test-No-MFA": "1"}
            response = await harness.client.patch(
                URL, json={"publicDisplayName": "Léa M."}, headers=headers
            )
            assert response.status_code == 403, response.text
            assert response.json()["code"] != "profile.public_name_not_allowed"

    asyncio.run(scenario())


def test_a_student_cannot_set_the_public_name(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            user = await harness.add_user("ana@iris.test", name="Ana Dupont")
            view = (await harness.client.get(URL, headers=as_user(user, "student"))).json()
            assert view["publicDisplayNameAllowed"] is False
            assert "publicDisplayName" not in view
            for value in ("Ana D.", None):
                response = await _set(harness, user, "student", value)
                assert response.status_code == 403, response.text
                assert response.json()["code"] == "profile.public_name_not_allowed"
            async with harness.sessions() as session:
                assert (await session.get(User, user)).public_display_name is None

    asyncio.run(scenario())


def test_public_teachers_show_the_public_name_or_the_legal_name(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            lea = await harness.add_user("lea@iris.test", ("professor",), name="Léa Martin")
            paul = await harness.add_user("paul@iris.test", ("owner",), name="Paul Durand")
            assert (await _set(harness, lea, "professor", "Léa M.")).status_code == 200

            response = await harness.client.get(
                "/api/v1/public/teachers",
                params={"studioId": str(STUDIO_ID), "ids": [str(lea), str(paul)]},
            )
            assert response.status_code == 200, response.text
            names = {item["id"]: item["displayName"] for item in response.json()["items"]}
            assert names == {str(lea): "Léa M.", str(paul): "Paul Durand"}
            assert "Léa Martin" not in response.text

            # Clearing the public name brings the legal name back.
            assert (await _set(harness, lea, "professor", None, version=2)).status_code == 200
            again = await harness.client.get(
                "/api/v1/public/teachers", params={"studioId": str(STUDIO_ID), "ids": [str(lea)]}
            )
            assert again.json()["items"][0]["displayName"] == "Léa Martin"

            # An inactive former teacher stays omitted, public name or not.
            assert (await _set(harness, lea, "professor", "Léa M.", version=3)).status_code == 200
            async with harness.sessions() as session, session.begin():
                (await session.get(User, lea)).status = "disabled"
            gone = await harness.client.get(
                "/api/v1/public/teachers", params={"studioId": str(STUDIO_ID), "ids": [str(lea)]}
            )
            assert gone.json()["items"] == []

    asyncio.run(scenario())


def test_export_holds_the_public_name_and_erasure_removes_it(database_url: str) -> None:
    async def scenario() -> None:
        services = FakeServices()
        async with api_with_services(database_url, services) as harness:
            user = await harness.add_user("lea@iris.test", ("professor",), name="Léa Martin")
            assert (await _set(harness, user, "professor", "Léa M.")).status_code == 200
            exported = await harness.client.get(
                "/api/v1/me/data-export?format=json", headers=as_user(user, "professor")
            )
            assert exported.status_code == 200, exported.text
            assert exported.json()["profile"]["publicDisplayName"] == "Léa M."

    asyncio.run(scenario())


def test_erasure_removes_the_public_name(database_url: str) -> None:
    async def scenario() -> None:
        services = FakeServices()
        async with api_with_services(database_url, services, real_auth=True) as harness:
            user = await harness.add_user(f"{uuid4().hex[:8]}@iris.test", name="Léa Martin")
            async with harness.sessions() as session, session.begin():
                (await session.get(User, user)).public_display_name = "Léa M."
                session.add(
                    AgreementAcceptance(
                        user_id=user, agreement_version=1, accepted_at=NOW, method="person"
                    )
                )
            web = await add_web_session(harness.sessions, user)
            headers = {"Cookie": f"{SESSION_COOKIE_NAME}={web.cookie}", "X-CSRF-Token": web.csrf}
            started = await harness.client.post(
                "/api/v1/me/deletion", json={"confirmationPhrase": "SUPPRIMER"}, headers=headers
            )
            assert started.status_code < 300, started.text
            async with harness.sessions() as session:
                await account_deletion.process_open_requests(
                    session, {name: services[name] for name in services.clients}, now=NOW
                )
            async with harness.sessions() as session:
                assert await session.get(User, user) is None
                rows = await session.scalars(
                    select(User).where(User.public_display_name.is_not(None))
                )
                assert list(rows) == []

    asyncio.run(scenario())
