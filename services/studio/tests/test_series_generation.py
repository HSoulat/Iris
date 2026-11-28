"""Weekly series dates in the studio time zone (feature 004, research §2 and §7, T066).

Each class of a series keeps the same local weekday and wall-clock time, so the UTC instant
moves by an hour across a DST change. No database is needed.
"""

from datetime import UTC, date, datetime, time, timedelta

import pytest

from studio.api.errors import PlanningProblem
from studio.domain.class_series import weekly_occurrences

PARIS = "Europe/Paris"


def test_ten_tuesdays_keep_their_wall_time_across_the_autumn_change() -> None:
    occurrences = weekly_occurrences(date(2026, 10, 13), time(18, 0), 60, 10, PARIS)

    assert [item.position for item in occurrences] == list(range(1, 11))
    assert [item.starts_at.date() for item in occurrences] == [
        date(2026, 10, 13) + timedelta(weeks=week) for week in range(10)
    ]
    # Before 25 October Paris is UTC+2, after it UTC+1.
    assert occurrences[0].starts_at == datetime(2026, 10, 13, 16, 0, tzinfo=UTC)
    assert occurrences[1].starts_at == datetime(2026, 10, 20, 16, 0, tzinfo=UTC)
    assert occurrences[2].starts_at == datetime(2026, 10, 27, 17, 0, tzinfo=UTC)
    assert all(item.starts_at.tzinfo == UTC for item in occurrences)
    assert all(item.ends_at - item.starts_at == timedelta(minutes=60) for item in occurrences)


def test_a_start_in_the_spring_gap_is_refused_with_its_position() -> None:
    with pytest.raises(PlanningProblem) as caught:
        weekly_occurrences(date(2026, 3, 22), time(2, 30), 60, 3, PARIS)

    problem = caught.value
    assert problem.status_code == 422
    assert problem.code == "series.nonexistent_local_time"
    assert problem.field == "startsAt"
    assert [item["position"] for item in problem.items] == [2]
    assert problem.items[0]["code"] == "series.nonexistent_local_time"


def test_an_ambiguous_autumn_time_uses_the_first_occurrence() -> None:
    (only, _next) = weekly_occurrences(date(2026, 10, 25), time(2, 30), 30, 2, PARIS)

    # fold=0: 02:30 summer time (UTC+2), not the repeated 02:30 winter time.
    assert only.starts_at == datetime(2026, 10, 25, 0, 30, tzinfo=UTC)


@pytest.mark.parametrize("count", [1, 53])
def test_count_must_be_between_2_and_52(count: int) -> None:
    with pytest.raises(PlanningProblem) as caught:
        weekly_occurrences(date(2026, 10, 13), time(18, 0), 60, count, PARIS)

    assert caught.value.code == "series.count_out_of_range"
    assert caught.value.field == "count"


def test_the_weekday_comes_from_the_first_date() -> None:
    occurrences = weekly_occurrences(date(2026, 10, 16), time(9, 0), 45, 4, PARIS)

    assert {item.local_date.isoweekday() for item in occurrences} == {5}
