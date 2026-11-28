"""Isolated database fixtures for notifications service tests."""

from collections.abc import Generator
from pathlib import Path

import pytest
from alembic.config import Config


@pytest.fixture
def notifications_database_path(tmp_path: Path) -> Path:
    """Return a fresh SQLite database path for an isolated test case."""
    return tmp_path / "notifications.sqlite"


@pytest.fixture
def notifications_database_url(
    notifications_database_path: Path, monkeypatch: pytest.MonkeyPatch
) -> str:
    """Configure a per-test database URL for the service and Alembic."""
    database_url = f"sqlite+aiosqlite:///{notifications_database_path}"
    monkeypatch.setenv("NOTIFICATIONS_DATABASE_URL", database_url)
    return database_url


@pytest.fixture
def notifications_alembic_config(
    notifications_database_url: str,
) -> Generator[Config, None, None]:
    """Build migration configuration with an isolated database URL."""
    migration_config = Path(__file__).parents[1] / "alembic.ini"
    yield Config(str(migration_config))
