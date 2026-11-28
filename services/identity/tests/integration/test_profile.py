"""Own profile routes (feature 011, US1): read, versioned partial save, and R9 validation."""

import asyncio
from collections.abc import Iterator
from datetime import date
from pathlib import Path
from typing import Any

import pytest
from fixtures.identity_api import as_user, identity_api, migrated_url
from sqlalchemy import select

from identity.domain import profile as profile_domain
from identity.models.accounts import SecurityAuditEvent, User

URL = "/api/v1/me/profile"
ADDRESS = {
    "line1": "12 rue des Lilas",
    "line2": None,
    "postcode": "75011",
    "city": "Paris",
    "country": "France",
}


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


@pytest.fixture(autouse=True)
def fixed_today(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(profile_domain, "today_paris", lambda: date(2026, 11, 8))


def _headers(user: Any, version: str | int | None = None, roles: str = "student") -> dict[str, str]:
    values = as_user(user, roles)
    if version is not None:
        values["If-Match"] = f'"{version}"'
    return values


async def _save(harness, user, body, version=1, roles="student"):
    return await harness.client.patch(URL, json=body, headers=_headers(user, version, roles))


def test_get_returns_every_field_with_etag_and_nulls(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test", name="Ana Marie Dupont")
            response = await harness.client.get(URL, headers=as_user(ana, "student"))
            assert response.status_code == 200, response.text
            assert response.headers["ETag"] == '"1"'
            body = response.json()
            assert body["email"] == "ana@iris.test"
            assert body["givenName"] == "Ana Marie"
            assert body["familyName"] == "Dupont"
            assert body["phone"] is None
            assert body["address"] is None
            assert body["birthDate"] is None
            assert body["pendingEmailChange"] is None
            assert body["publicDisplayNameAllowed"] is False
            assert body.get("publicDisplayName") is None
            assert body["emailChangeAllowed"] is True
            anonymous = await harness.client.get(URL)
            assert anonymous.status_code == 401

    asyncio.run(scenario())


def test_patch_saves_bumps_version_and_derives_display_name(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test", name="Ana Dupont")
            response = await _save(
                harness,
                ana,
                {
                    "givenName": "  Anaïs ",
                    "familyName": "Dupont-Martin",
                    "phone": "+33 6 12 34 56 78",
                    "address": ADDRESS,
                    "birthDate": "1990-05-17",
                },
            )
            assert response.status_code == 200, response.text
            assert response.headers["ETag"] == '"2"'
            body = response.json()
            assert body["givenName"] == "Anaïs"
            assert body["phone"] == "+33 6 12 34 56 78"
            assert body["address"] == ADDRESS
            assert body["birthDate"] == "1990-05-17"
            async with harness.sessions() as session:
                user = await session.get(User, ana)
                assert user.display_name == "Anaïs Dupont-Martin"
                assert user.profile_version == 2
                events = (
                    (
                        await session.execute(
                            select(SecurityAuditEvent).where(
                                SecurityAuditEvent.event_type == "profile.changed"
                            )
                        )
                    )
                    .scalars()
                    .all()
                )
                assert len(events) == 1
                assert events[0].subject_user_id == ana
                dump = str(events[0].event_metadata)
                assert "givenName" in dump and "phone" in dump
                assert "Anaïs" not in dump and "+33" not in dump and "Lilas" not in dump
            again = await harness.client.get(URL, headers=as_user(ana, "student"))
            assert again.headers["ETag"] == '"2"'

    asyncio.run(scenario())


def test_stale_version_conflicts_and_missing_header_is_required(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test", name="Ana Dupont")
            assert (await _save(harness, ana, {"phone": "0612345678"})).status_code == 200
            stale = await _save(harness, ana, {"phone": "0699999999"}, version=1)
            assert stale.status_code == 412
            body = stale.json()
            assert body["code"] == "profile.version_conflict"
            assert body["current"]["phone"] == "0612345678"
            assert body["current"]["email"] == "ana@iris.test"
            missing = await harness.client.patch(
                URL, json={"phone": "0600000000"}, headers=as_user(ana, "student")
            )
            assert missing.status_code == 428
            assert missing.json()["code"] == "profile.version_required"
            async with harness.sessions() as session:
                assert (await session.get(User, ana)).phone == "0612345678"

    asyncio.run(scenario())


def test_null_clears_optional_fields(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test", name="Ana Dupont")
            full = {"phone": "0612345678", "address": ADDRESS, "birthDate": "1990-05-17"}
            assert (await _save(harness, ana, full)).status_code == 200
            cleared = await _save(
                harness, ana, {"phone": None, "address": None, "birthDate": None}, version=2
            )
            assert cleared.status_code == 200, cleared.text
            body = cleared.json()
            assert body["phone"] is None and body["address"] is None
            assert body["birthDate"] is None
            assert body["givenName"] == "Ana"

    asyncio.run(scenario())


def test_unknown_fields_and_email_are_refused(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test", name="Ana Dupont")
            for body in (
                {"email": "new@iris.test"},
                {"pendingEmailChange": None},
                {"nickname": "x"},
                {"address": {**ADDRESS, "region": "IDF"}},
            ):
                response = await _save(harness, ana, body)
                assert response.status_code == 422, body
            async with harness.sessions() as session:
                user = await session.get(User, ana)
                assert user.email == "ana@iris.test" and user.profile_version == 1

    asyncio.run(scenario())


@pytest.mark.parametrize(
    ("body", "code", "field"),
    [
        ({"givenName": "   "}, "profile.name_required", "givenName"),
        ({"familyName": ""}, "profile.name_required", "familyName"),
        ({"givenName": "A" * 81}, "profile.name_too_long", "givenName"),
        ({"familyName": "B" * 81}, "profile.name_too_long", "familyName"),
        ({"givenName": "Ana3"}, "profile.name_invalid", "givenName"),
        ({"familyName": "Du<pont>"}, "profile.name_invalid", "familyName"),
        ({"phone": "abc"}, "profile.phone_invalid", "phone"),
        ({"phone": "12345"}, "profile.phone_invalid", "phone"),
        ({"phone": "+1234567890123456"}, "profile.phone_invalid", "phone"),
        ({"phone": "(((((())))))"}, "profile.phone_invalid", "phone"),
        ({"address": {"line1": "1 rue", "city": "Paris"}}, "profile.address_incomplete", "address"),
        ({"address": {**ADDRESS, "line1": " "}}, "profile.address_incomplete", "address"),
        ({"address": {**ADDRESS, "line1": "x" * 121}}, "profile.address_too_long", "address"),
        ({"address": {**ADDRESS, "line2": "x" * 121}}, "profile.address_too_long", "address"),
        ({"address": {**ADDRESS, "postcode": "1" * 21}}, "profile.address_too_long", "address"),
        ({"address": {**ADDRESS, "city": "x" * 81}}, "profile.address_too_long", "address"),
        ({"address": {**ADDRESS, "country": "x" * 61}}, "profile.address_too_long", "address"),
        ({"birthDate": "2026-11-09"}, "profile.birth_date_future", "birthDate"),
        ({"birthDate": "2010-11-09"}, "profile.birth_date_under_minimum", "birthDate"),
    ],
)
def test_validation_codes(database_url: str, body: dict, code: str, field: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test", name="Ana Dupont")
            response = await _save(harness, ana, body)
            assert response.status_code == 422, response.text
            assert response.json()["code"] == code
            assert response.json()["field"] == field
            async with harness.sessions() as session:
                assert (await session.get(User, ana)).profile_version == 1

    asyncio.run(scenario())


def test_age_boundary_in_paris_and_valid_edges(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test", name="Ana Dupont")
            sixteen = await _save(harness, ana, {"birthDate": "2010-11-08"})
            assert sixteen.status_code == 200, sixteen.text
            edge = {**ADDRESS, "line1": "x" * 120, "postcode": "1" * 20, "country": "y" * 60}
            ok = await _save(harness, ana, {"address": edge, "phone": "+33 (0)6.12-34"}, 2)
            assert ok.status_code == 200, ok.text

    asyncio.run(scenario())


def test_names_round_trip_unchanged(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test", name="Ana Dupont")
            names = [
                ("Zoë", "O'Brien"),
                ("Jean-Pierre", "de la Fontaine"),
                ("Éloïse", "Núñez"),
                ("太郎", "山田"),
                ("Ana", "St. John"),
            ]
            for index, (given, family) in enumerate(names, start=1):
                response = await _save(
                    harness, ana, {"givenName": given, "familyName": family}, version=index
                )
                assert response.status_code == 200, (given, response.text)
                assert response.json()["givenName"] == given
                assert response.json()["familyName"] == family
                again = await harness.client.get(URL, headers=as_user(ana, "student"))
                assert again.json()["givenName"] == given
                assert again.json()["familyName"] == family

    asyncio.run(scenario())


def test_public_display_name_is_hidden_for_students_and_staff_get_flag(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test", name="Ana Dupont")
            refused = await _save(harness, ana, {"publicDisplayName": "Ana"})
            assert refused.status_code == 403
            assert refused.json()["code"] == "profile.public_name_not_allowed"
            teacher = await harness.add_user("t@iris.test", ("professor",), name="Tara Teach")
            response = await harness.client.get(URL, headers=as_user(teacher, "professor"))
            assert response.status_code == 200
            assert response.json()["publicDisplayNameAllowed"] is True

    asyncio.run(scenario())
