"""Isolated database fixtures for commerce service tests."""

from collections.abc import Generator
from pathlib import Path

import pytest
from alembic.config import Config


@pytest.fixture
def commerce_database_path(tmp_path: Path) -> Path:
    """Return a fresh SQLite database path for an isolated test case."""
    return tmp_path / "commerce.sqlite"


@pytest.fixture
def commerce_database_url(commerce_database_path: Path, monkeypatch: pytest.MonkeyPatch) -> str:
    """Configure a per-test database URL for the service and Alembic."""
    database_url = f"sqlite+aiosqlite:///{commerce_database_path}"
    monkeypatch.setenv("COMMERCE_DATABASE_URL", database_url)
    return database_url


@pytest.fixture
def commerce_alembic_config(commerce_database_url: str) -> Generator[Config, None, None]:
    """Build migration configuration with an isolated database URL."""
    migration_config = Path(__file__).parents[1] / "alembic.ini"
    yield Config(str(migration_config))


# Fixed, obviously fake master key (32 bytes of 0x2a) for the voucher code encryption.
TEST_VOUCHER_CODE_KEY = "KioqKioqKioqKioqKioqKioqKioqKioqKioqKioqKio="


@pytest.fixture(autouse=True)
def voucher_code_key(monkeypatch: pytest.MonkeyPatch) -> str:
    """Set the voucher code key every test needs (the service fails closed without it)."""
    monkeypatch.setenv("COMMERCE_VOUCHER_CODE_KEY", TEST_VOUCHER_CODE_KEY)
    return TEST_VOUCHER_CODE_KEY
