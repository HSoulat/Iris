"""Saved interface language (FR-048): set from the client, read back on /me, used for emails."""

import asyncio
from collections.abc import Iterator
from pathlib import Path

import pytest
from fixtures.identity_api import as_user, identity_api, migrated_url

from identity.api.student_accounts import current_user_response
from identity.models.accounts import User


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


def test_patch_preferences_saves_language(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            ana = await harness.add_user("ana@iris.test", name="Ana")
            response = await harness.client.patch(
                "/api/v1/me/preferences",
                json={"preferredLanguage": "en"},
                headers=as_user(ana, "student"),
            )
            assert response.status_code == 204, response.text
            async with harness.sessions() as session:
                user = await session.get(User, ana)
                assert user.preferred_language == "en"
                assert current_user_response(user, ["student"])["preferredLanguage"] == "en"

            unknown = await harness.client.patch(
                "/api/v1/me/preferences",
                json={"preferredLanguage": "de"},
                headers=as_user(ana, "student"),
            )
            assert unknown.status_code == 422
            empty = await harness.client.patch(
                "/api/v1/me/preferences", json={}, headers=as_user(ana, "student")
            )
            assert empty.status_code == 422
            anonymous = await harness.client.patch(
                "/api/v1/me/preferences", json={"preferredLanguage": "fr"}
            )
            assert anonymous.status_code == 401

    asyncio.run(scenario())
