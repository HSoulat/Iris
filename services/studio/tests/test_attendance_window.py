"""Attendance window end (feature 007, T019, FR-016a)."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

from iris_security.authorization import Principal, Role

from studio.domain.attendance import (
    attendance_opens_at,
    attendance_window_end,
    read_only_reason,
    within_attendance_window,
)
from studio.models import ClassSession

PARIS = "Europe/Paris"


def local(value: datetime) -> datetime:
    from zoneinfo import ZoneInfo

    return value.astimezone(ZoneInfo(PARIS))


def test_tuesday_class_closes_next_tuesday_same_wall_time() -> None:
    ends_at = datetime(2026, 6, 2, 17, 30, tzinfo=UTC)  # Tuesday 19:30 Paris (CEST)
    end = local(attendance_window_end(ends_at, PARIS))
    assert (end.year, end.month, end.day, end.hour, end.minute) == (2026, 6, 9, 19, 30)


def test_wall_time_kept_across_march_dst_change() -> None:
    ends_at = datetime(2026, 3, 24, 18, 30, tzinfo=UTC)  # Tue 19:30 CET, change on 29 March
    window_end = attendance_window_end(ends_at, PARIS)
    assert (local(window_end).day, local(window_end).hour) == (31, 19)
    assert window_end - ends_at == timedelta(days=7) - timedelta(hours=1)


def test_wall_time_kept_across_october_dst_change() -> None:
    ends_at = datetime(2026, 10, 20, 17, 30, tzinfo=UTC)  # Tue 19:30 CEST, change on 25 Oct
    window_end = attendance_window_end(ends_at, PARIS)
    assert (local(window_end).day, local(window_end).hour) == (27, 19)
    assert window_end - ends_at == timedelta(days=7) + timedelta(hours=1)


def test_missing_wall_time_resolves_with_fold_zero() -> None:
    # Sunday 22 March 2026 02:30 CET exists; 29 March 02:30 does not (clocks jump 02:00 -> 03:00).
    ends_at = datetime(2026, 3, 22, 1, 30, tzinfo=UTC)
    window_end = attendance_window_end(ends_at, PARIS)
    # fold=0 uses the offset before the change (+01:00): 02:30 CET == 01:30 UTC.
    assert window_end == datetime(2026, 3, 29, 1, 30, tzinfo=UTC)


def test_window_end_instant_is_inside_and_one_second_later_is_outside() -> None:
    ends_at = datetime(2026, 6, 2, 17, 30, tzinfo=UTC)
    window_end = attendance_window_end(ends_at, PARIS)
    assert within_attendance_window(window_end, window_end)
    assert within_attendance_window(window_end - timedelta(seconds=1), window_end)
    assert not within_attendance_window(window_end + timedelta(seconds=1), window_end)


def test_naive_ends_at_is_read_as_utc() -> None:
    naive = datetime(2026, 6, 2, 17, 30)
    assert attendance_window_end(naive, PARIS) == attendance_window_end(
        naive.replace(tzinfo=UTC), PARIS
    )


def _item(starts_at: datetime) -> ClassSession:
    return ClassSession(
        status="scheduled",
        starts_at=starts_at,
        ends_at=starts_at + timedelta(hours=1),
        studio_timezone=PARIS,
    )


def test_attendance_opens_thirty_minutes_before_start() -> None:
    starts_at = datetime(2026, 6, 2, 16, 0, tzinfo=UTC)
    assert attendance_opens_at(starts_at) == starts_at - timedelta(minutes=30)


def test_read_only_reason_not_started_until_thirty_minutes_before() -> None:
    starts_at = datetime(2026, 6, 2, 16, 0, tzinfo=UTC)
    item = _item(starts_at)
    for roles in ({Role.PROFESSOR}, {Role.OWNER}):
        principal = Principal(user_id=uuid4(), roles=frozenset(roles), active=True)
        assert read_only_reason(item, principal, starts_at - timedelta(minutes=31)) == "not_started"
        assert read_only_reason(item, principal, starts_at - timedelta(minutes=30)) is None
        assert read_only_reason(item, principal, starts_at - timedelta(minutes=29)) is None
