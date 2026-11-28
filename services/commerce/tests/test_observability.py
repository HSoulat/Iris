"""commerce service observability."""

import pytest


@pytest.mark.parametrize(
    ("environment", "switch", "expected"),
    [("development", "true", 1.0), ("test", "TRUE", 1.0), ("production", None, 0.0)],
)
def test_mfa_optional_gauge_reports_state(
    monkeypatch: pytest.MonkeyPatch, environment: str, switch: str | None, expected: float
) -> None:
    """Feature 014 (constitution VI): dashboards show where optional MFA is in effect."""
    from prometheus_client import generate_latest

    from commerce.observability import registry

    monkeypatch.setenv("IRIS_ENV", environment)
    if switch is None:
        monkeypatch.delenv("IRIS_MFA_OPTIONAL", raising=False)
    else:
        monkeypatch.setenv("IRIS_MFA_OPTIONAL", switch)
    exposition = generate_latest(registry).decode()
    assert f'iris_mfa_optional_enabled{{service="commerce"}} {expected}' in exposition


def test_support_action_and_report_counters_use_bounded_labels_only() -> None:
    """Constitution VI: kind, outcome, and format are the only labels; no personal data."""
    from prometheus_client import generate_latest

    from commerce.observability import registry, report_generations, support_actions

    support_actions.labels(kind="refund_retry", outcome="rejected").inc()
    report_generations.labels(format="csv").inc()
    exposition = generate_latest(registry).decode()
    assert 'iris_commerce_support_actions_total{kind="refund_retry",outcome="rejected"}' in (
        exposition
    )
    assert 'iris_commerce_report_generations_total{format="csv"}' in exposition
