"""Internal personal-data slice and erase step for the student export and deletion (T128)."""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from notifications import db
from notifications.main import app
from notifications.models import DeviceRegistration, NotificationDelivery, NotificationPreference

ALEMBIC_INI = Path(__file__).parents[2] / "alembic.ini"
READ = {"Authorization": "Bearer service:identity:notifications.personal_data.read"}
ERASE = {"Authorization": "Bearer service:identity:notifications.personal_data.erase"}


class _Verifier:
    def verify_access_token(self, token: str) -> dict:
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


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    url = f"sqlite+aiosqlite:///{tmp_path / 'n.sqlite'}"
    monkeypatch.setenv("NOTIFICATIONS_DATABASE_URL", url)
    monkeypatch.delenv("REDIS_URL", raising=False)
    config = Config(str(ALEMBIC_INI))
    command.upgrade(config, "head")
    engine = create_async_engine(url)
    monkeypatch.setattr(db, "engine", engine)
    monkeypatch.setattr(db, "session_factory", async_sessionmaker(engine, expire_on_commit=False))
    yield url
    command.downgrade(config, "base")


async def _seed(user, other) -> None:
    async with db.session_factory() as session, session.begin():
        for owner in (user, other):
            session.add(
                NotificationPreference(
                    user_id=owner, category="class_reminders", channel="email", enabled=False
                )
            )
            session.add(
                DeviceRegistration(
                    user_id=owner,
                    platform="android",
                    push_provider="fcm",
                    provider_token_encrypted="secret-token-ciphertext",
                    provider_token_digest=uuid4().hex + uuid4().hex,
                )
            )
            for status in ("pending", "sent"):
                session.add(
                    NotificationDelivery(
                        event_id=uuid4(),
                        recipient_user_id=owner,
                        channel="email",
                        template_key="t",
                        status=status,
                    )
                )


def test_slice_has_preferences_and_devices_without_push_tokens(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    user, other = uuid4(), uuid4()
    path = f"/internal/v1/personal-data/{user}"
    with TestClient(app) as client:
        monkeypatch.setattr(app.state, "workload_token_verifier", _Verifier(), raising=False)
        client.portal.call(_seed, user, other)
        response = client.get(path, headers=READ)
        assert response.status_code == 200
        body = response.json()
        assert body["service"] == "notifications"
        assert body["data"]["preferences"] == [
            {"category": "class_reminders", "channel": "email", "enabled": False}
        ]
        assert len(body["data"]["devices"]) == 1
        assert "secret-token" not in response.text and "provider_token" not in response.text
        assert str(other) not in response.text
        for denied in (
            {"Authorization": "Bearer service:studio:notifications.personal_data.read"},
            {"Authorization": "Bearer service:commerce:notifications.personal_data.read"},
            {"Authorization": "Bearer service:identity:notifications.personal_data.erase"},
        ):
            assert client.get(path, headers=denied).status_code == 403
        assert client.get(path).status_code == 401


def test_erase_is_idempotent_and_leaves_other_users_alone(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    user, other = uuid4(), uuid4()
    path = f"/internal/v1/personal-data/{user}/erase"
    with TestClient(app) as client:
        monkeypatch.setattr(app.state, "workload_token_verifier", _Verifier(), raising=False)
        client.portal.call(_seed, user, other)
        assert client.post(path, headers=READ).status_code == 403
        assert client.post(path).status_code == 401
        assert client.post(path, headers=ERASE).status_code == 204
        assert client.post(path, headers=ERASE).status_code == 204

        async def remaining():
            async with db.session_factory() as session:
                return {
                    "prefs": (await session.scalars(select(NotificationPreference))).all(),
                    "devices": (await session.scalars(select(DeviceRegistration))).all(),
                    "deliveries": (await session.scalars(select(NotificationDelivery))).all(),
                }

        left = client.portal.call(remaining)
        assert [p.user_id for p in left["prefs"]] == [other]
        assert [d.user_id for d in left["devices"]] == [other]
        mine = [d for d in left["deliveries"] if d.recipient_user_id == user]
        assert [d.status for d in mine] == ["sent"]  # only pending deliveries go
        assert len(left["deliveries"]) == 3
