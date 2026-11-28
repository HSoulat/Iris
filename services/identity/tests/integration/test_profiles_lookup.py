"""Internal profile lookup used for rosters, notifications, and financial reports
(FR-031, FR-048): name, email, and the saved interface language."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.identity_api import as_service, identity_api, migrated_url
from sqlalchemy import update

from identity.models.accounts import User

PATH = "/internal/v1/users/profiles"
OPERATION = "identity.profiles.read"


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


@pytest.mark.parametrize("caller", ["studio", "notifications", "commerce"])
def test_profiles_include_preferred_language_for_allowed_callers(
    database_url: str, caller: str
) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test", name="Ana")
            ben = await harness.add_user("ben@iris.test", name="Ben")
            async with harness.sessions() as session:
                await session.execute(
                    update(User).where(User.id == ben).values(preferred_language="en")
                )
                await session.commit()

            response = await harness.client.post(
                PATH,
                json={"userIds": [str(ana), str(ben), str(uuid4())]},
                headers=as_service(caller, OPERATION),
            )
            assert response.status_code == 200
            items = sorted(response.json()["items"], key=lambda item: item["email"])
            # Unknown IDs are omitted.
            assert items == [
                {
                    "id": str(ana),
                    "displayName": "Ana",
                    "email": "ana@iris.test",
                    "preferredLanguage": "fr",
                },
                {
                    "id": str(ben),
                    "displayName": "Ben",
                    "email": "ben@iris.test",
                    "preferredLanguage": "en",
                },
            ]

    asyncio.run(scenario())


def test_profiles_refuse_other_callers(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            response = await harness.client.post(
                PATH, json={"userIds": [str(uuid4())]}, headers=as_service("identity", OPERATION)
            )
            assert response.status_code == 403

    asyncio.run(scenario())
