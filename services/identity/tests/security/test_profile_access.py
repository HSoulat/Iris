"""Own profile access rules (feature 011, T011): authentication, FR-005, MFA, audit and logs."""

import asyncio
import json
import logging
from collections.abc import Iterator
from datetime import date
from pathlib import Path

import pytest
from fixtures.identity_api import as_user, identity_api, migrated_url
from sqlalchemy import select

from identity.domain import profile as profile_domain
from identity.models.accounts import SecurityAuditEvent, User

URL = "/api/v1/me/profile"
GIVEN = "Zéphyrine"
FAMILY = "Quxbarbaz"
PHONE = "+33 6 12 34 56 78"
LINE1 = "99 avenue Secretissime"
CITY = "Gotham-sur-Marne"
BIRTH = "1990-04-17"
BODY = {
    "givenName": GIVEN,
    "familyName": FAMILY,
    "phone": PHONE,
    "address": {
        "line1": LINE1,
        "line2": None,
        "postcode": "75011",
        "city": CITY,
        "country": "France",
    },
    "birthDate": BIRTH,
}
SECRETS = (GIVEN, FAMILY, PHONE, LINE1, CITY, BIRTH, "34 56 78")


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


@pytest.fixture(autouse=True)
def fixed_today(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(profile_domain, "today_paris", lambda: date(2026, 11, 8))


def _h(user, roles: str, *, no_mfa: bool = False, version: int | None = 1) -> dict[str, str]:
    values = as_user(user, roles)
    if version is not None:
        values["If-Match"] = f'"{version}"'
    if no_mfa:
        values["X-Test-No-MFA"] = "1"
    return values


def test_unauthenticated_requests_get_401(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            assert (await harness.client.get(URL)).status_code == 401
            response = await harness.client.patch(URL, json={"phone": PHONE})
            assert response.status_code == 401

    asyncio.run(scenario())


def test_no_way_to_reach_another_profile(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test", name="Ana Dupont")
            bob = await harness.add_user("bob@iris.test", name="Bob Martin")
            for key in ("userId", "user_id", "id", "email"):
                response = await harness.client.patch(
                    URL, json={key: str(bob), "phone": PHONE}, headers=_h(ana, "student")
                )
                assert response.status_code == 422, (key, response.text)
            saved = await harness.client.patch(URL, json=BODY, headers=_h(ana, "student"))
            assert saved.status_code == 200, saved.text
            ana_view = (await harness.client.get(URL, headers=_h(ana, "student"))).json()
            bob_view = (await harness.client.get(URL, headers=_h(bob, "student"))).json()
            assert ana_view["email"] == "ana@iris.test"
            assert ana_view["phone"] == PHONE
            assert bob_view["email"] == "bob@iris.test"
            assert bob_view["phone"] is None
            assert bob_view["address"] is None
            assert bob_view["birthDate"] is None
            assert bob_view["givenName"] == "Bob"
            assert PHONE not in json.dumps(bob_view)
            async with harness.sessions() as session:
                stored = await session.get(User, bob)
                assert stored is not None and stored.profile_version == 1

    asyncio.run(scenario())


@pytest.mark.parametrize("roles", ["professor", "owner"])
def test_staff_need_recent_mfa(database_url: str, roles: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            staff = await harness.add_user("staff@iris.test", (roles,), name="Sam Staff")
            denied_get = await harness.client.get(URL, headers=_h(staff, roles, no_mfa=True))
            assert denied_get.status_code == 403, denied_get.text
            denied_patch = await harness.client.patch(
                URL, json={"phone": PHONE}, headers=_h(staff, roles, no_mfa=True)
            )
            assert denied_patch.status_code == 403, denied_patch.text
            async with harness.sessions() as session:
                stored = await session.get(User, staff)
                assert stored is not None and stored.profile_version == 1
                events = (await session.scalars(select(SecurityAuditEvent))).all()
                assert events == []
            allowed_get = await harness.client.get(URL, headers=_h(staff, roles))
            assert allowed_get.status_code == 200, allowed_get.text
            allowed_patch = await harness.client.patch(
                URL, json={"phone": PHONE}, headers=_h(staff, roles)
            )
            assert allowed_patch.status_code == 200, allowed_patch.text

    asyncio.run(scenario())


def test_students_do_not_need_mfa(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test", name="Ana Dupont")
            headers = _h(ana, "student", no_mfa=True)
            assert (await harness.client.get(URL, headers=headers)).status_code == 200
            response = await harness.client.patch(URL, json={"phone": PHONE}, headers=headers)
            assert response.status_code == 200, response.text

    asyncio.run(scenario())


def test_audit_entry_carries_field_names_only(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test", name="Ana Dupont")
            response = await harness.client.patch(URL, json=BODY, headers=_h(ana, "student"))
            assert response.status_code == 200, response.text
            async with harness.sessions() as session:
                events = (
                    await session.scalars(
                        select(SecurityAuditEvent).where(
                            SecurityAuditEvent.event_type == "profile.changed"
                        )
                    )
                ).all()
            assert len(events) == 1
            event = events[0]
            assert event.actor_user_id == ana and event.subject_user_id == ana
            assert event.event_metadata["fields"] == (
                "address,birthDate,familyName,givenName,phone"
            )
            row = json.dumps(
                {
                    "metadata": event.event_metadata,
                    "type": event.event_type,
                    "request_id": event.request_id,
                    "source_ip": event.source_ip,
                },
                ensure_ascii=False,
            )
            for secret in SECRETS:
                assert secret not in row

    asyncio.run(scenario())


def test_logs_never_carry_submitted_values(
    database_url: str, caplog: pytest.LogCaptureFixture
) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test", name="Ana Dupont")
            # Alembic's fileConfig() disables loggers that existed before the migration ran,
            # which would make this check pass vacuously; switch the identity loggers back on.
            for name, logger in logging.root.manager.loggerDict.items():
                if name.startswith("identity") and isinstance(logger, logging.Logger):
                    logger.disabled = False
            with caplog.at_level(logging.DEBUG):
                logging.getLogger("identity.api.profile").debug("capture-sentinel")
                ok = await harness.client.patch(URL, json=BODY, headers=_h(ana, "student"))
                assert ok.status_code == 200, ok.text
                await harness.client.get(URL, headers=_h(ana, "student"))
                stale = await harness.client.patch(
                    URL, json={**BODY, "phone": "+33 7 98 76 54 32"}, headers=_h(ana, "student")
                )
                assert stale.status_code == 412
                bad = await harness.client.patch(
                    URL,
                    json={"phone": "not-a-phone-Zéphyrine"},
                    headers=_h(ana, "student", version=2),
                )
                assert bad.status_code == 422

    asyncio.run(scenario())
    text = "\n".join(
        record.getMessage() + " " + json.dumps(record.__dict__, default=str, ensure_ascii=False)
        for record in caplog.records
    )
    assert "capture-sentinel" in text
    for secret in (*SECRETS, "98 76 54 32", "not-a-phone"):
        assert secret not in text
