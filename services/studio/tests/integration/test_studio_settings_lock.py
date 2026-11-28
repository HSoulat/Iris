"""Currency lock and time-zone history on the studio settings update (FR-068)."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.booking_api import add_class, booking_api, migrated_url
from fixtures.planning import teacher_headers
from sqlalchemy import select

from studio.commerce_client import CommerceUnavailable, get_commerce_facts
from studio.domain.class_admin import create_class
from studio.main import app
from studio.models import ClassSession

URL = "/api/v1/admin/studio"


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


class FakeCommerce:
    def __init__(self, outcome: bool | Exception) -> None:
        self.outcome = outcome
        self.calls = 0

    async def payment_facts(self) -> bool:
        self.calls += 1
        if isinstance(self.outcome, Exception):
            raise self.outcome
        return self.outcome


def _commerce(outcome: bool | Exception) -> FakeCommerce:
    fake = FakeCommerce(outcome)
    app.dependency_overrides[get_commerce_facts] = lambda: fake
    return fake


def test_currency_change_is_refused_once_payments_exist(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            commerce = _commerce(True)
            response = await client.patch(
                URL, json={"currency": "USD"}, headers=teacher_headers(uuid4(), owner=True)
            )
            assert response.status_code == 409, response.text
            body = response.json()
            assert body["code"] == "currency-locked"
            assert body["field"] == "currency"
            assert commerce.calls == 1
            studio = await client.get(URL, headers=teacher_headers(uuid4(), owner=True))
            assert studio.json()["currency"] == "EUR"

    asyncio.run(scenario())


def test_currency_change_fails_closed_when_commerce_is_unreachable(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            _commerce(CommerceUnavailable("down"))
            response = await client.patch(
                URL, json={"currency": "USD"}, headers=teacher_headers(uuid4(), owner=True)
            )
            assert response.status_code == 503
            owner = teacher_headers(uuid4(), owner=True)
            assert (await client.get(URL, headers=owner)).json()["currency"] == "EUR"

    asyncio.run(scenario())


def test_currency_change_succeeds_without_payments(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            _commerce(False)
            response = await client.patch(
                URL, json={"currency": "USD"}, headers=teacher_headers(uuid4(), owner=True)
            )
            assert response.status_code == 200, response.text
            assert response.json()["currency"] == "USD"

    asyncio.run(scenario())


def test_unchanged_currency_and_other_fields_do_not_ask_commerce(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            commerce = _commerce(CommerceUnavailable("down"))
            owner = teacher_headers(uuid4(), owner=True)
            same = await client.patch(URL, json={"currency": "EUR"}, headers=owner)
            renamed = await client.patch(URL, json={"name": "Iris Yoga"}, headers=owner)
            assert same.status_code == 200 and renamed.status_code == 200
            assert commerce.calls == 0

    asyncio.run(scenario())


def test_timezone_change_always_succeeds_and_only_applies_to_new_classes(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            commerce = _commerce(True)  # payments exist: the time zone is not locked
            old_class = await add_class(sessions)
            response = await client.patch(
                URL,
                json={"timezone": "Asia/Tokyo"},
                headers=teacher_headers(uuid4(), owner=True),
            )
            assert response.status_code == 200, response.text
            assert response.json()["timezone"] == "Asia/Tokyo"
            assert commerce.calls == 0
            starts_at = datetime.now(UTC) + timedelta(days=5)
            async with sessions() as session, session.begin():
                new_class = await create_class(
                    session,
                    uuid4(),
                    {
                        "title": "Flow",
                        "startsAt": starts_at,
                        "endsAt": starts_at + timedelta(hours=1),
                        "capacity": 8,
                    },
                )
                new_id = new_class.id
            async with sessions() as session:
                zones = {
                    item.id: item.studio_timezone
                    for item in await session.scalars(select(ClassSession))
                }
            assert zones[old_class] == "Europe/Paris"
            assert zones[new_id] == "Asia/Tokyo"

    asyncio.run(scenario())
