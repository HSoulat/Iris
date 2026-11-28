"""Feature 014: startup refuses IRIS_MFA_OPTIONAL in staging/production."""

import asyncio

import pytest
from iris_security.environment import ForbiddenConfigurationError

import notifications.main as service_main


def _isolate(monkeypatch: pytest.MonkeyPatch, *, guard_first: bool) -> None:
    def logging_stub() -> None:
        if guard_first:
            raise AssertionError("guard must run first")

    monkeypatch.setattr(service_main, "configure_logging", logging_stub)
    monkeypatch.setattr(service_main, "configure_tracing", lambda *args, **kwargs: None)
    monkeypatch.setattr(service_main, "configure_security", lambda *args, **kwargs: None)


@pytest.mark.parametrize("environment", ["staging", "production"])
def test_forbidden_configuration_stops_startup(
    monkeypatch: pytest.MonkeyPatch, environment: str
) -> None:
    monkeypatch.setenv("IRIS_ENV", environment)
    monkeypatch.setenv("IRIS_MFA_OPTIONAL", "true")
    _isolate(monkeypatch, guard_first=True)
    critical: list[str] = []
    monkeypatch.setattr(service_main.logger, "critical", critical.append)

    async def start() -> None:
        async with service_main.lifespan(service_main.app):
            raise AssertionError("lifespan must not yield")

    with pytest.raises(ForbiddenConfigurationError, match="IRIS_MFA_OPTIONAL"):
        asyncio.run(start())
    # The startup report names the forbidden setting (US2 AS1).
    assert len(critical) == 1
    assert f"IRIS_ENV={environment}" in critical[0]


def test_development_with_switch_on_passes_the_guard(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("IRIS_ENV", "development")
    monkeypatch.setenv("IRIS_MFA_OPTIONAL", "true")
    _isolate(monkeypatch, guard_first=False)

    class Reached(Exception):
        pass

    def reached() -> None:
        raise Reached

    # Stop right after the guard so no real startup work runs.
    monkeypatch.setattr(service_main, "configure_logging", reached)

    async def start() -> None:
        async with service_main.lifespan(service_main.app):
            pass

    with pytest.raises(Reached):
        asyncio.run(start())


def test_obsolete_test_signin_does_not_stop_startup(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("IRIS_ENV", "production")
    monkeypatch.delenv("IRIS_MFA_OPTIONAL", raising=False)
    # Feature 014: the obsolete switch is only warned about, never a refusal.
    monkeypatch.setenv("IRIS_TEST_SIGNIN", "true")
    _isolate(monkeypatch, guard_first=False)

    class Reached(Exception):
        pass

    def reached() -> None:
        raise Reached

    monkeypatch.setattr(service_main, "configure_logging", reached)

    async def start() -> None:
        async with service_main.lifespan(service_main.app):
            pass

    with pytest.raises(Reached):
        asyncio.run(start())
