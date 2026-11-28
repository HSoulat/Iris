import json
import logging

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from iris_observability.http import install_http_observability, request_context_headers
from iris_observability.logging import RedactedJSONFormatter
from opentelemetry import context, trace
from opentelemetry.trace import NonRecordingSpan, SpanContext, TraceFlags
from prometheus_client import CollectorRegistry

from identity.main import app as identity_app


def test_logging_formatter_does_not_emit_format_arguments_or_exception_text() -> None:
    record = logging.LogRecord(
        "identity.auth",
        logging.WARNING,
        __file__,
        1,
        "Rejected credential %s",
        ("sensitive-token",),
        None,
    )
    record.request_id = "request-123"

    formatted = RedactedJSONFormatter().format(record)
    assert "sensitive-token" not in formatted
    assert json.loads(formatted) == {
        "timestamp": json.loads(formatted)["timestamp"],
        "level": "WARNING",
        "logger": "identity.auth",
        "event": "identity.auth.warning",
        "request_id": "request-123",
    }


def test_request_metrics_use_route_templates_and_metrics_are_scrapable() -> None:
    app = FastAPI()
    registry = CollectorRegistry()
    install_http_observability(app, service_name="test-service", registry=registry)

    @app.get("/records/{record_id}")
    def get_record(record_id: int) -> dict[str, int]:
        return {"record_id": record_id}

    client = TestClient(app)
    response = client.get(
        "/records/7",
        headers={"traceparent": "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"},
    )
    assert response.status_code == 200

    metrics = client.get("/metrics")
    assert metrics.status_code == 200
    assert metrics.headers["content-type"].startswith("text/plain")
    assert 'route="/records/{record_id}"' in metrics.text
    assert 'status="200"' in metrics.text


def test_service_registers_a_metrics_endpoint() -> None:
    assert any(getattr(route, "path", None) == "/metrics" for route in identity_app.routes)


def test_outbound_headers_propagate_request_and_trace_context() -> None:
    span_context = SpanContext(
        trace_id=0x4BF92F3577B34DA6A3CE929D0E0E4736,
        span_id=0x00F067AA0BA902B7,
        is_remote=False,
        trace_flags=TraceFlags(TraceFlags.SAMPLED),
    )
    context_token = context.attach(trace.set_span_in_context(NonRecordingSpan(span_context)))
    try:
        headers = request_context_headers("request-123")
    finally:
        context.detach(context_token)

    assert headers["X-Request-ID"] == "request-123"
    assert headers["traceparent"] == ("00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01")

    with pytest.raises(ValueError, match="Request ID"):
        request_context_headers("invalid/id")


@pytest.mark.parametrize(
    ("environment", "switch", "expected"),
    [
        ("development", "true", 1.0),
        ("development", None, 0.0),
        ("test", "TRUE", 1.0),
        ("production", "true", 0.0),
    ],
)
def test_mfa_optional_gauge_reports_effectiveness(
    monkeypatch: pytest.MonkeyPatch, environment: str, switch: str | None, expected: float
) -> None:
    """Feature 014 (constitution VI): dashboards show where MFA-optional mode is effective."""
    from prometheus_client import generate_latest

    from identity.observability import registry

    monkeypatch.setenv("IRIS_ENV", environment)
    if switch is None:
        monkeypatch.delenv("IRIS_MFA_OPTIONAL", raising=False)
    else:
        monkeypatch.setenv("IRIS_MFA_OPTIONAL", switch)
    exposition = generate_latest(registry).decode()
    assert f'iris_mfa_optional_enabled{{service="identity"}} {expected}' in exposition
