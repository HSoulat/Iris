"""The shared JSON formatter keeps only allowlisted metadata fields (feature 014 T015a)."""

import json
import logging

from iris_observability.logging import RedactedJSONFormatter


def _record(**extra: object) -> logging.LogRecord:
    record = logging.LogRecord(
        "identity.api.web_sign_in",
        logging.WARNING,
        __file__,
        1,
        "auth.web_sign_in.failed",
        None,
        None,
    )
    for key, value in extra.items():
        setattr(record, key, value)
    return record


def test_code_and_latency_ms_survive_formatting() -> None:
    formatted = json.loads(
        RedactedJSONFormatter().format(_record(code="sign_in_failed", latency_ms=12.5))
    )

    assert formatted["code"] == "sign_in_failed"
    assert formatted["latency_ms"] == 12.5


def test_disallowed_field_is_dropped() -> None:
    formatted = json.loads(
        RedactedJSONFormatter().format(
            _record(email="person@example.test", code="sign_in_failed", latency_ms=3)
        )
    )

    assert "email" not in formatted
    assert "person@example.test" not in json.dumps(formatted)
    assert formatted["code"] == "sign_in_failed"


def test_non_numeric_latency_and_bool_are_dropped() -> None:
    formatted = json.loads(
        RedactedJSONFormatter().format(_record(latency_ms="slow", code=["not", "a", "code"]))
    )

    assert "latency_ms" not in formatted
    assert "code" not in formatted
