"""notifications service observability."""

import pytest


@pytest.mark.parametrize(
    ("environment", "switch", "expected"),
    [
        ("development", "true", 1.0),
        ("test", "TRUE", 1.0),
        ("production", "true", 0.0),
        ("development", None, 0.0),
    ],
)
def test_mfa_optional_gauge_reports_state(
    monkeypatch: pytest.MonkeyPatch, environment: str, switch: str | None, expected: float
) -> None:
    """Feature 014 (constitution VI): dashboards show where optional MFA is effective."""
    from prometheus_client import generate_latest

    from notifications.observability import registry

    monkeypatch.setenv("IRIS_ENV", environment)
    if switch is None:
        monkeypatch.delenv("IRIS_MFA_OPTIONAL", raising=False)
    else:
        monkeypatch.setenv("IRIS_MFA_OPTIONAL", switch)
    exposition = generate_latest(registry).decode()
    assert f'iris_mfa_optional_enabled{{service="notifications"}} {expected}' in exposition
