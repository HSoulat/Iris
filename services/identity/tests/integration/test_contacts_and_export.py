"""Feature 011 US1: internal contacts lookup, profile fields in the export, erasure, and the
derived display name on the roster lookup (FR-008, FR-018, FR-019, SC-002)."""

import asyncio
import base64
import re
import zlib
from collections.abc import Iterator
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
import yaml
from fixtures.identity_api import add_web_session, as_service, as_user, identity_api, migrated_url
from fixtures.personal_data import FakeServices, api_with_services
from iris_security.principal import SESSION_COOKIE_NAME
from sqlalchemy import select

from identity.domain import account_deletion
from identity.domain import profile as profile_domain
from identity.models import AgreementAcceptance
from identity.models.accounts import User

CONTACTS = "/internal/v1/users/contacts"
PROFILES = "/internal/v1/users/profiles"
OPERATION = "identity.contacts.read"
CONTRACT = Path(__file__).parents[4] / "contracts/openapi.yaml"
ADDRESS = {
    "line1": "12 rue des Lilas",
    "line2": None,
    "postcode": "75011",
    "city": "Paris",
    "country": "France",
}
FIELDS = {
    "givenName": "Anais",
    "familyName": "Dupont",
    "phone": "+33 6 12 34 56 78",
    "address": ADDRESS,
    "birthDate": "1990-05-17",
}


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


@pytest.fixture(autouse=True)
def fixed_today(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(profile_domain, "today_paris", lambda: date(2026, 11, 8))


async def _fill_profile(harness: Any, user: Any) -> None:
    headers = {**as_user(user, "student"), "If-Match": '"1"'}
    response = await harness.client.patch("/api/v1/me/profile", json=FIELDS, headers=headers)
    assert response.status_code == 200, response.text


def _check(value: Any, schema: dict[str, Any], root: dict[str, Any]) -> None:
    """The small subset of JSON Schema the contract uses here (jsonschema is not a dependency)."""
    if "$ref" in schema:
        node = root
        for part in schema["$ref"].removeprefix("#/").split("/"):
            node = node[part]
        return _check(value, node, root)
    if "oneOf" in schema:
        errors = []
        for option in schema["oneOf"]:
            try:
                return _check(value, option, root)
            except AssertionError as error:
                errors.append(error)
        raise AssertionError(f"no oneOf branch matches {value!r}: {errors}")
    kinds = schema.get("type")
    kinds = [kinds] if isinstance(kinds, str) else kinds
    names = {
        "null": type(None),
        "string": str,
        "object": dict,
        "array": list,
        "boolean": bool,
    }
    assert any(isinstance(value, names[kind]) for kind in kinds), (value, kinds)
    if isinstance(value, dict):
        assert set(schema.get("required", [])) <= set(value), (value, schema["required"])
        properties = schema.get("properties", {})
        if schema.get("additionalProperties") is False:
            assert set(value) <= set(properties), set(value) - set(properties)
        for key, item in value.items():
            if key in properties:
                _check(item, properties[key], root)
    if isinstance(value, list):
        for item in value:
            _check(item, schema["items"], root)
    if schema.get("format") == "date" and isinstance(value, str):
        date.fromisoformat(value)
    if schema.get("format") == "uuid" and isinstance(value, str):
        assert len(value) == 36


def test_contacts_for_studio_match_the_contract_and_omit_unknown_ids(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test", name="Ana Dupont")
            ben = await harness.add_user("ben@iris.test", name="Ben")
            await _fill_profile(harness, ana)
            response = await harness.client.post(
                CONTACTS,
                json={"ids": [str(ana), str(ben), str(uuid4())]},
                headers=as_service("studio", OPERATION),
            )
            assert response.status_code == 200, response.text
            body = response.json()
            items = {item["id"]: item for item in body["items"]}
            assert set(items) == {str(ana), str(ben)}
            assert items[str(ana)] == {
                "id": str(ana),
                "phone": FIELDS["phone"],
                "address": ADDRESS,
                "birthDate": "1990-05-17",
            }
            assert items[str(ben)] == {
                "id": str(ben),
                "phone": None,
                "address": None,
                "birthDate": None,
            }
            spec = yaml.safe_load(CONTRACT.read_text())
            schema = spec["paths"][CONTACTS]["post"]["responses"]["200"]["content"][
                "application/json"
            ]["schema"]
            _check(body, schema, spec)

    asyncio.run(scenario())


@pytest.mark.parametrize("caller", ["notifications", "commerce", "identity"])
def test_contacts_refuse_every_other_workload(database_url: str, caller: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test")
            response = await harness.client.post(
                CONTACTS, json={"ids": [str(ana)]}, headers=as_service(caller, OPERATION)
            )
            assert response.status_code == 403

    asyncio.run(scenario())


def test_contacts_refuse_user_tokens_and_anonymous_callers(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test", roles=("student", "owner"))
            body = {"ids": [str(ana)]}
            for roles in ("student", "owner"):
                response = await harness.client.post(
                    CONTACTS, json=body, headers=as_user(ana, roles)
                )
                assert response.status_code in {401, 403}, roles
            assert (await harness.client.post(CONTACTS, json=body)).status_code in {401, 403}

    asyncio.run(scenario())


def test_studio_may_not_use_another_operation_on_contacts(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test")
            response = await harness.client.post(
                CONTACTS,
                json={"ids": [str(ana)]},
                headers=as_service("studio", "identity.profiles.read"),
            )
            assert response.status_code == 403

    asyncio.run(scenario())


@pytest.mark.parametrize("ids", [[], [str(uuid4()) for _ in range(51)], ["not-a-uuid"]])
def test_contacts_refuse_bad_id_lists(database_url: str, ids: list[str]) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            response = await harness.client.post(
                CONTACTS, json={"ids": ids}, headers=as_service("studio", OPERATION)
            )
            assert response.status_code == 422

    asyncio.run(scenario())


def test_fifty_ids_are_accepted(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            response = await harness.client.post(
                CONTACTS,
                json={"ids": [str(uuid4()) for _ in range(50)]},
                headers=as_service("studio", OPERATION),
            )
            assert response.status_code == 200
            assert response.json() == {"items": []}

    asyncio.run(scenario())


def test_roster_lookup_shows_the_new_names_after_a_profile_save(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test", name="Ana Dupont")
            await _fill_profile(harness, ana)
            response = await harness.client.post(
                PROFILES,
                json={"userIds": [str(ana)]},
                headers=as_service("studio", "identity.profiles.read"),
            )
            assert response.status_code == 200
            assert response.json()["items"][0]["displayName"] == "Anais Dupont"

    asyncio.run(scenario())


def _pdf_text(pdf: bytes) -> str:
    """The text of every content stream (ReportLab writes them ASCII85 and Flate encoded)."""
    out = []
    for raw in re.findall(rb"stream\r?\n(.*?)endstream", pdf, re.S):
        data = raw.strip()
        try:
            data = zlib.decompress(base64.a85decode(data, adobe=True))
        except Exception:  # noqa: S110 - not an encoded stream
            try:
                data = base64.a85decode(data, adobe=True)
            except Exception:
                pass
        out.append(data.decode("latin-1"))
    # Lines wrap between words, so join every shown string and compare on single spaces.
    shown = re.findall(r"\(((?:[^()\\]|\\.)*)\)\s*Tj", "\n".join(out))
    return " ".join(" ".join(shown).split())


def test_json_export_holds_every_profile_field(database_url: str) -> None:
    async def scenario() -> None:
        async with api_with_services(database_url, FakeServices()) as harness:
            ana = await harness.add_user("ana@iris.test", name="Ana Dupont")
            await _fill_profile(harness, ana)
            response = await harness.client.get(
                "/api/v1/me/data-export?format=json", headers=as_user(ana, "student")
            )
            assert response.status_code == 200, response.text
            profile = response.json()["profile"]
            assert profile["givenName"] == "Anais"
            assert profile["familyName"] == "Dupont"
            assert profile["phone"] == FIELDS["phone"]
            assert profile["address"] == ADDRESS
            assert profile["birthDate"] == "1990-05-17"

    asyncio.run(scenario())


def test_json_export_shows_nulls_for_an_empty_profile(database_url: str) -> None:
    async def scenario() -> None:
        async with api_with_services(database_url, FakeServices()) as harness:
            ana = await harness.add_user("ana@iris.test", name="Ana Dupont")
            response = await harness.client.get(
                "/api/v1/me/data-export?format=json", headers=as_user(ana, "student")
            )
            profile = response.json()["profile"]
            assert profile["givenName"] == "Ana"
            assert profile["familyName"] == "Dupont"
            assert profile["phone"] is None
            assert profile["address"] is None
            assert profile["birthDate"] is None

    asyncio.run(scenario())


@pytest.mark.parametrize("language", ["fr", "en"])
def test_pdf_export_holds_every_profile_field(database_url: str, language: str) -> None:
    async def scenario() -> None:
        async with api_with_services(database_url, FakeServices()) as harness:
            ana = await harness.add_user("ana@iris.test", name="Ana Dupont")
            await _fill_profile(harness, ana)
            await harness.client.patch(
                "/api/v1/me/preferences",
                json={"preferredLanguage": language},
                headers=as_user(ana, "student"),
            )
            response = await harness.client.get(
                "/api/v1/me/data-export?format=pdf", headers=as_user(ana, "student")
            )
            assert response.status_code == 200, response.text
            pdf = _pdf_text(response.content)
            for value in (
                "Anais",
                "Dupont",
                "+33 6 12 34 56 78",
                "12 rue des Lilas",
                "75011",
                "Paris",
                "France",
                "1990-05-17",
            ):
                assert value in pdf, value
            # A nested address is written as text, not as a Python dict.
            assert "{'" not in pdf

    asyncio.run(scenario())


def test_deleting_the_account_leaves_no_profile_fields(database_url: str) -> None:
    async def scenario() -> None:
        services = FakeServices()
        start = datetime(2026, 11, 8, 9, 0, tzinfo=UTC)
        async with api_with_services(database_url, services, real_auth=True) as harness:
            user_id = await harness.add_user("ana@iris.test", name="Ana Dupont")
            async with harness.sessions() as session, session.begin():
                session.add(
                    AgreementAcceptance(
                        user_id=user_id, agreement_version=1, accepted_at=start, method="person"
                    )
                )
            web = await add_web_session(harness.sessions, user_id)
            headers = {
                "Cookie": f"{SESSION_COOKIE_NAME}={web.cookie}",
                "X-CSRF-Token": web.csrf,
            }
            saved = await harness.client.patch(
                "/api/v1/me/profile", json=FIELDS, headers={**headers, "If-Match": '"1"'}
            )
            assert saved.status_code == 200, saved.text
            started = await harness.client.post(
                "/api/v1/me/deletion", json={"confirmationPhrase": "SUPPRIMER"}, headers=headers
            )
            assert started.status_code == 202, started.text
            async with harness.sessions() as session:
                await account_deletion.process_open_requests(
                    session, {name: services[name] for name in services.clients}, now=start
                )
            async with harness.sessions() as session:
                remaining = await session.scalars(
                    select(User).where(
                        (User.id == user_id)
                        | (User.phone == FIELDS["phone"])
                        | (User.address_line1 == ADDRESS["line1"])
                        | (User.birth_date == date(1990, 5, 17))
                    )
                )
                assert list(remaining) == []

    asyncio.run(scenario())
