"""Shared helpers for admin lists: page size and case-insensitive prefix search (FR-028)."""

from typing import Annotated

from fastapi import Query
from sqlalchemy import ColumnElement, func, or_

PAGE_SIZE = 50
MAX_PAGE_SIZE = 100
MAX_CURSOR_LENGTH = 512

SearchText = Annotated[str | None, Query(max_length=100, alias="q")]
PageSize = Annotated[int, Query(ge=1, le=MAX_PAGE_SIZE)]


def prefix_match(text: str | None, *columns) -> ColumnElement[bool] | None:
    """``lower(column) LIKE 'text%'`` for any column; ``%`` and ``_`` in ``text`` are literal."""
    needle = (text or "").strip().lower()
    if not needle:
        return None
    return or_(*(func.lower(column).startswith(needle, autoescape=True) for column in columns))
