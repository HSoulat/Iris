"""Structured logging with a strict allowlist of non-sensitive fields."""

import json
import logging
import os
import sys
from datetime import UTC, datetime


class RedactedJSONFormatter(logging.Formatter):
    """Serialize only fixed log metadata and never exception text or format arguments."""

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, str | int | float] = {
            "timestamp": datetime.fromtimestamp(record.created, UTC).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "event": f"{record.name}.{record.levelname.lower()}",
        }
        request_id = getattr(record, "request_id", None)
        if isinstance(request_id, str) and len(request_id) <= 128:
            payload["request_id"] = request_id
        exception_type = getattr(record, "exception_type", None)
        if isinstance(exception_type, str):
            payload["exception_type"] = exception_type
        upstream_status = getattr(record, "upstream_status", None)
        if isinstance(upstream_status, int) and not isinstance(upstream_status, bool):
            payload["upstream_status"] = upstream_status
        code = getattr(record, "code", None)
        if isinstance(code, str) and len(code) <= 128:
            payload["code"] = code
        latency_ms = getattr(record, "latency_ms", None)
        if isinstance(latency_ms, int | float) and not isinstance(latency_ms, bool):
            payload["latency_ms"] = latency_ms
        return json.dumps(payload, ensure_ascii=True)


def configure_logging() -> None:
    """Configure one structured stderr handler and validate the requested log level."""
    level_name = os.environ.get("LOG_LEVEL", "INFO").upper()
    level = logging.getLevelName(level_name)
    if not isinstance(level, int):
        raise ValueError("LOG_LEVEL must be a valid Python logging level")
    handler = logging.StreamHandler(sys.stderr)
    handler.setFormatter(RedactedJSONFormatter())
    root = logging.getLogger()
    root.handlers.clear()
    root.addHandler(handler)
    root.setLevel(level)
