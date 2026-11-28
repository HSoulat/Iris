"""Pure tests for the professor's class pick (012 FR-007); no database."""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from studio.domain.class_pick import PICK_WINDOW, pick_current_class

NOW = datetime(2026, 11, 10, 10, 0, tzinfo=UTC)


@dataclass
class Cls:
    id: int
    starts_at: datetime
    ends_at: datetime


def at(minutes: int) -> datetime:
    return NOW + timedelta(minutes=minutes)


def cls(id_: int, start: int, end: int) -> Cls:
    return Cls(id_, at(start), at(end))


def test_window_is_thirty_minutes() -> None:
    assert PICK_WINDOW == timedelta(minutes=30)


def test_none_without_candidates() -> None:
    pick = pick_current_class([], None, NOW)
    assert pick.outcome == "none"
    assert pick.klass is None


def test_next_when_outside_window() -> None:
    nxt = cls(1, 31, 91)
    pick = pick_current_class([], nxt, NOW)
    assert (pick.outcome, pick.klass) == ("next", nxt)


def test_in_progress() -> None:
    c = cls(1, -10, 50)
    assert pick_current_class([c], None, NOW).outcome == "in_progress"


def test_touching_classes_at_boundary_starting_one_is_in_progress() -> None:
    ended, starting = cls(1, -60, 0), cls(2, 0, 60)
    pick = pick_current_class([ended, starting], None, NOW)
    assert (pick.outcome, pick.klass) == ("in_progress", starting)


def test_overlapping_in_progress_latest_start_then_lowest_id() -> None:
    a, b, c = cls(3, -30, 30), cls(2, -10, 30), cls(1, -10, 40)
    pick = pick_current_class([a, b, c], None, NOW)
    assert pick.klass is c


def test_two_starting_soon_earliest_start_then_lowest_id() -> None:
    a, b, c = cls(1, 20, 80), cls(3, 10, 70), cls(2, 10, 70)
    pick = pick_current_class([a, b, c], None, NOW)
    assert (pick.outcome, pick.klass) == ("starting_soon", c)


def test_starting_soon_exactly_plus_thirty() -> None:
    c = cls(1, 30, 90)
    assert pick_current_class([c], None, NOW).outcome == "starting_soon"


def test_just_after_plus_thirty_is_next_not_starting_soon() -> None:
    c = cls(1, 31, 90)
    assert pick_current_class([c], c, NOW).outcome == "next"


def test_just_ended_exactly_minus_thirty() -> None:
    c = cls(1, -90, -30)
    assert pick_current_class([c], None, NOW).outcome == "just_ended"


def test_ended_more_than_thirty_minutes_ago_is_none() -> None:
    c = cls(1, -91, -31)
    assert pick_current_class([c], None, NOW).outcome == "none"


def test_just_ended_latest_end_then_lowest_id() -> None:
    a, b, c = cls(1, -90, -20), cls(3, -80, -10), cls(2, -70, -10)
    pick = pick_current_class([a, b, c], None, NOW)
    assert (pick.outcome, pick.klass) == ("just_ended", c)


def test_in_progress_beats_starting_soon() -> None:
    running, soon = cls(1, -10, 50), cls(2, 10, 70)
    assert pick_current_class([soon, running], None, NOW).klass is running


def test_starting_soon_beats_just_ended() -> None:
    ended, soon = cls(1, -60, -5), cls(2, 10, 70)
    pick = pick_current_class([ended, soon], None, NOW)
    assert (pick.outcome, pick.klass) == ("starting_soon", soon)


def test_just_ended_beats_next() -> None:
    ended, nxt = cls(1, -60, -5), cls(2, 45, 105)
    pick = pick_current_class([ended], nxt, NOW)
    assert (pick.outcome, pick.klass) == ("just_ended", ended)
