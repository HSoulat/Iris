"""Shared fixtures for iris_security tests."""

import pytest


@pytest.fixture(autouse=True)
def _clean_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    """Start every test with no deployment environment or test sign-in switch set."""
    monkeypatch.delenv("IRIS_ENV", raising=False)
    monkeypatch.delenv("IRIS_TEST_SIGNIN", raising=False)
