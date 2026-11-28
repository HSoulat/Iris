"""Secondary-language setting access control (feature 007, FR-052, FR-057; T103).

The internal read is notifications-only. The owner flag write needs the owner role and a recent
multi-factor sign-in, and a denied write changes nothing.
"""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import jwt
import pytest
from fixtures.appearance import recording_audit
from fixtures.booking_api import STUDIO_ID, booking_api, migrated_url, student
from fixtures.planning import teacher_headers

from studio.main import app
from studio.models import Studio

PATH = "/internal/v1/studio/language-settings"
OPERATION = "studio.language_settings.read"


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


class _Verifier:
    def verify_access_token(self, token: str) -> dict:
        if token == "bad":
            raise jwt.InvalidTokenError("invalid token")
        _, _, rest = token.partition(":")
        service, _, operation = rest.partition(":")
        now = datetime.now(UTC)
        return {
            "sub": f"service:{service}",
            "client_id": service,
            "token_use": "service",
            "iat": now.timestamp(),
            "exp": (now + timedelta(minutes=4)).timestamp(),
            "scope": operation,
        }


def test_language_settings_read_is_notifications_only(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(app.state, "workload_token_verifier", _Verifier(), raising=False)

    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            allowed = {"Authorization": f"Bearer service:notifications:{OPERATION}"}
            response = await client.get(PATH, headers=allowed)
            assert response.status_code == 200, response.text
            assert response.json() == {"defaultLanguage": "fr", "secondaryLanguageEnabled": True}

            for service in ("identity", "commerce"):
                bearer = {"Authorization": f"Bearer service:{service}:{OPERATION}"}
                assert (await client.get(PATH, headers=bearer)).status_code == 403
            wrong_scope = {"Authorization": "Bearer service:notifications:studio.other.read"}
            assert (await client.get(PATH, headers=wrong_scope)).status_code == 403
            assert (await client.get(PATH)).status_code == 401
            assert (
                await client.get(PATH, headers={"Authorization": "Bearer bad"})
            ).status_code == 401

    asyncio.run(scenario())


def test_language_flag_write_is_owner_with_recent_mfa(database_url: str) -> None:
    async def flag(sessions) -> bool:
        async with sessions() as session:
            return (await session.get(Studio, STUDIO_ID)).secondary_language_enabled

    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            with recording_audit():
                denied = {
                    "student": student(uuid4()),
                    "professor": teacher_headers(uuid4()),
                    "owner without recent MFA": teacher_headers(uuid4(), owner=True, mfa=False),
                }
                for name, headers in denied.items():
                    response = await client.patch(
                        "/api/v1/admin/studio",
                        json={"secondaryLanguageEnabled": False},
                        headers=headers,
                    )
                    assert response.status_code == 403, (name, response.text)
                    assert await flag(sessions) is True, name

    asyncio.run(scenario())
