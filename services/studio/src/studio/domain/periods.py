"""Studio-local reporting periods (FR-026, FR-068).

A period is two inclusive calendar dates. Each class is placed by its own start time in its
own recorded time zone (``ClassSession.studio_timezone``), so changing the studio's time zone
later never moves a past class into another day or month.
"""

from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi import HTTPException

MAX_PERIOD_DAYS = 366


def validate_period(from_date: date, to_date: date) -> None:
    """Reject reversed periods and periods longer than 366 days (422)."""
    if from_date > to_date:
        raise HTTPException(status_code=422, detail="fromDate must not be after toDate")
    if (to_date - from_date).days + 1 > MAX_PERIOD_DAYS:
        raise HTTPException(status_code=422, detail="A period covers at most 366 days")


def utc_window(from_date: date, to_date: date) -> tuple[datetime, datetime]:
    """A UTC range wide enough to contain every local date in the period, in any zone."""
    start = datetime(from_date.year, from_date.month, from_date.day, tzinfo=UTC)
    end = datetime(to_date.year, to_date.month, to_date.day, tzinfo=UTC) + timedelta(days=1)
    return start - timedelta(hours=14), end + timedelta(hours=14)


def local_date(instant: datetime, zone: str) -> date:
    """The calendar date of ``instant`` in ``zone``."""
    aware = instant.replace(tzinfo=UTC) if instant.tzinfo is None else instant
    return aware.astimezone(ZoneInfo(zone)).date()


def in_period(instant: datetime, zone: str, from_date: date, to_date: date) -> bool:
    return from_date <= local_date(instant, zone) <= to_date
