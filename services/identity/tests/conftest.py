"""Isolated database fixtures for identity service tests."""

from collections.abc import Generator
from pathlib import Path

import pytest
from alembic.config import Config


@pytest.fixture
def identity_database_path(tmp_path: Path) -> Path:
    """Return a fresh SQLite database path for an isolated test case."""
    return tmp_path / "identity.sqlite"


@pytest.fixture
def identity_database_url(identity_database_path: Path, monkeypatch: pytest.MonkeyPatch) -> str:
    """Configure a per-test database URL for the service and Alembic."""
    database_url = f"sqlite+aiosqlite:///{identity_database_path}"
    monkeypatch.setenv("IDENTITY_DATABASE_URL", database_url)
    return database_url


@pytest.fixture
def identity_alembic_config(identity_database_url: str) -> Generator[Config, None, None]:
    """Build migration configuration with the isolated database URL."""
    migration_config = Path(__file__).parents[1] / "alembic.ini"
    yield Config(str(migration_config))
