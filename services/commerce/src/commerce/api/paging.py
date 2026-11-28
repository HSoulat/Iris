"""Cursor pages of 50 and prefix search for admin lists (feature 002, FR-028)."""

from __future__ import annotations

import base64
import binascii
import json
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import HTTPException, Query
from sqlalchemy import ColumnElement, func, or_

PAGE_SIZE = 50
MAX_PAGE_SIZE = 100

SearchText = Annotated[str | None, Query(max_length=100, alias="q")]
CursorParam = Annotated[str | None, Query(max_length=512)]
PageSize = Annotated[int, Query(ge=1, le=MAX_PAGE_SIZE)]


def prefix_match(text: str | None, *columns) -> ColumnElement[bool] | None:
    """``lower(column) LIKE 'text%'``; ``%`` and ``_`` in ``text`` are literal."""
    needle = (text or "").strip().lower()
    if not needle:
        return None
    return or_(*(func.lower(column).startswith(needle, autoescape=True) for column in columns))


def encode_cursor(*parts: object) -> str:
    payload = json.dumps(parts, separators=(",", ":"), ensure_ascii=True).encode("utf-8")
    return base64.urlsafe_b64encode(payload).decode("ascii").rstrip("=")


def decode_cursor(cursor: str, *converters: Any) -> tuple[Any, ...]:
    """Decode a cursor into typed parts; any malformed value is a 400 (existing behaviour)."""
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        values = json.loads(base64.b64decode(padded, altchars=b"-_", validate=True))
        if not isinstance(values, list) or len(values) != len(converters):
            raise ValueError
        return tuple(convert(value) for convert, value in zip(converters, values, strict=True))
    except (binascii.Error, json.JSONDecodeError, TypeError, ValueError) as error:
        raise HTTPException(status_code=400, detail="Invalid pagination cursor") from error


def parse_instant(value: object) -> datetime:
    if not isinstance(value, str):
        raise ValueError("Cursor timestamp must be a string")
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("Cursor timestamp needs a time zone")
    return parsed.astimezone(UTC)
