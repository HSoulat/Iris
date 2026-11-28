"""Personal data export (FR-059, research §15): aggregation, PDF, limit, audit, failure."""

import asyncio
import json
from collections.abc import Iterator
from pathlib import Path

import pytest
from fixtures.identity_api import as_user, migrated_url
from fixtures.personal_data import SLICES, FakeServices, api_with_services
from sqlalchemy import select

from identity.main import app
from identity.models import SecurityAuditEvent
from identity.observability import registry


def _exports(fmt: str, outcome: str) -> float:
    labels = {"format": fmt, "outcome": outcome}
    return registry.get_sample_value("iris_data_exports_total", labels) or 0.0


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


@pytest.fixture
def services() -> FakeServices:
    return FakeServices()


async def _audit(harness, event_type: str) -> list[SecurityAuditEvent]:
    async with harness.sessions() as session:
        return list(
            await session.scalars(
                select(SecurityAuditEvent).where(SecurityAuditEvent.event_type == event_type)
            )
        )


def test_json_export_aggregates_every_slice_with_a_schema_version(
    database_url: str, services: FakeServices
) -> None:
    async def scenario() -> None:
        async with api_with_services(database_url, services) as harness:
            user = await harness.add_user("lea@iris.test", name="Lea Martin")
            response = await harness.client.get(
                "/api/v1/me/data-export?format=json", headers=as_user(user, "student")
            )
            assert response.status_code == 200, response.text
            assert response.headers["content-type"].startswith("application/json")
            assert "attachment" in response.headers["content-disposition"]
            body = response.json()
            assert body["schemaVersion"] == 1
            assert body["profile"]["email"] == "lea@iris.test"
            assert body["profile"]["displayName"] == "Lea Martin"
            assert body["preferences"] == {"preferredLanguage": "fr"}
            for name, data in SLICES.items():
                assert body[name] == data
            # Each service is read for this user only; nothing is erased.
            assert {(name, kind) for name, kind, _ in services.log} == {
                (name, "read") for name in SLICES
            }
            assert all(str(user) in path for _, _, path in services.log)
            # Nothing is stored: the only new rows are the audit event.
            assert len(await _audit(harness, "privacy.data_exported")) == 1

    asyncio.run(scenario())


@pytest.mark.parametrize(
    ("language", "title"),
    [("fr", b"Vos donn\\351es personnelles"), ("en", b"Your personal data")],
)
def test_pdf_export_uses_the_students_language(
    database_url: str, services: FakeServices, language: str, title: bytes
) -> None:
    async def scenario() -> None:
        async with api_with_services(database_url, services) as harness:
            user = await harness.add_user(f"{language}@iris.test")
            patched = await harness.client.patch(
                "/api/v1/me/preferences",
                json={"preferredLanguage": language},
                headers=as_user(user, "student"),
            )
            assert patched.status_code == 204
            response = await harness.client.get(
                "/api/v1/me/data-export?format=pdf", headers=as_user(user, "student")
            )
            assert response.status_code == 200, response.text
            assert response.headers["content-type"] == "application/pdf"
            assert "attachment" in response.headers["content-disposition"]
            assert response.content.startswith(b"%PDF")
            assert title in response.content

    asyncio.run(scenario())


def test_unknown_format_is_rejected(database_url: str, services: FakeServices) -> None:
    async def scenario() -> None:
        async with api_with_services(database_url, services) as harness:
            user = await harness.add_user("fmt@iris.test")
            response = await harness.client.get(
                "/api/v1/me/data-export?format=csv", headers=as_user(user, "student")
            )
            assert response.status_code == 422
            assert response.json()["code"] == "privacy.export_format_invalid"
            assert response.json()["field"] == "format"
            assert services.log == []

    asyncio.run(scenario())


def test_sixth_export_in_an_hour_is_limited_and_each_one_is_audited(
    database_url: str, services: FakeServices
) -> None:
    async def scenario() -> None:
        async with api_with_services(database_url, services) as harness:
            user = await harness.add_user("rate@iris.test")
            other = await harness.add_user("other@iris.test")
            headers = as_user(user, "student")
            delivered, limited = _exports("json", "delivered"), _exports("json", "rate_limited")
            for _ in range(5):
                ok = await harness.client.get("/api/v1/me/data-export?format=json", headers=headers)
                assert ok.status_code == 200
            sixth = await harness.client.get("/api/v1/me/data-export?format=json", headers=headers)
            assert sixth.status_code == 429
            assert sixth.json()["code"] == "privacy.export_rate_limited"
            assert "retry-after" in sixth.headers
            assert _exports("json", "delivered") - delivered >= 5
            assert _exports("json", "rate_limited") - limited == 1
            events = await _audit(harness, "privacy.data_exported")
            assert len(events) == 5
            assert {event.actor_user_id for event in events} == {user}
            assert events[0].event_metadata["format"] == "json"
            # The limit is per student.
            fine = await harness.client.get(
                "/api/v1/me/data-export?format=json", headers=as_user(other, "student")
            )
            assert fine.status_code == 200

    asyncio.run(scenario())


@pytest.mark.parametrize("failing", ["studio", "commerce", "notifications"])
def test_a_failing_slice_gets_503_and_is_not_audited(
    database_url: str, services: FakeServices, failing: str
) -> None:
    async def scenario() -> None:
        async with api_with_services(database_url, services) as harness:
            user = await harness.add_user("down@iris.test")
            services[failing].fail_reads = True
            before = _exports("json", "unavailable")
            response = await harness.client.get(
                "/api/v1/me/data-export?format=json", headers=as_user(user, "student")
            )
            assert response.status_code == 503
            assert response.json()["code"] == "privacy.export_unavailable"
            assert "service down" not in response.text
            assert _exports("json", "unavailable") - before == 1
            assert await _audit(harness, "privacy.data_exported") == []

    asyncio.run(scenario())


def test_an_unconfigured_service_fails_closed(database_url: str, services: FakeServices) -> None:
    async def scenario() -> None:
        async with api_with_services(database_url, services) as harness:
            user = await harness.add_user("none@iris.test")
            app.state.commerce_client = None
            response = await harness.client.get(
                "/api/v1/me/data-export?format=json", headers=as_user(user, "student")
            )
            assert response.status_code == 503
            assert response.json()["code"] == "privacy.export_unavailable"

    asyncio.run(scenario())


def test_export_requires_a_signed_in_student(database_url: str, services: FakeServices) -> None:
    async def scenario() -> None:
        async with api_with_services(database_url, services) as harness:
            anonymous = await harness.client.get("/api/v1/me/data-export?format=json")
            assert anonymous.status_code == 401
            assert json.dumps(services.log) == "[]"

    asyncio.run(scenario())
