"""T052: the geocoder failure log carries the error type and upstream status, never the query."""

import asyncio
import json
import logging

import httpx
import pytest
from iris_observability.logging import RedactedJSONFormatter

from studio.api.geocode import Geocoder, GeocodeUnavailable

SECRET_QUERY = "12 rue Secrete Lyon"


def _failure_line(handler) -> dict:
    geocoder = Geocoder(
        base_url="https://geo.example",
        contact="ops@example.test",
        transport=httpx.MockTransport(handler),
    )
    # A handler on the logger itself: earlier tests (Alembic, configure_logging) replace the
    # root handlers and disable existing loggers, which would hide caplog's records.
    records: list[logging.LogRecord] = []
    handler = logging.Handler(logging.WARNING)
    handler.emit = records.append  # type: ignore[method-assign]
    logger = logging.getLogger("studio.api.geocode")
    was_disabled, logger.disabled = logger.disabled, False
    logger.addHandler(handler)
    try:
        with pytest.raises(GeocodeUnavailable):
            asyncio.run(geocoder.search(SECRET_QUERY, None))
    finally:
        logger.removeHandler(handler)
        logger.disabled = was_disabled
    record = next(r for r in records if r.getMessage() == "Geocoder call failed")
    line = RedactedJSONFormatter().format(record)
    assert SECRET_QUERY not in line
    assert "geo.example" not in line
    return json.loads(line)


def test_http_status_failure_logs_type_and_status() -> None:
    payload = _failure_line(lambda request: httpx.Response(403, text="Access denied"))
    assert payload["exception_type"] == "HTTPStatusError"
    assert payload["upstream_status"] == 403


def test_timeout_failure_logs_type_only() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    payload = _failure_line(handler)
    assert payload["exception_type"] == "ReadTimeout"
    assert "upstream_status" not in payload
