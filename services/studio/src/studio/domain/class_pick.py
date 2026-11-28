"""The professor's class pick (012 FR-007).

Pure and stateless: given the caller's candidate classes it chooses the one the "My class"
button should open. Outcomes are checked in this order, the first match wins:

1. ``in_progress``: ``starts_at <= now < ends_at``; latest ``starts_at``, then lowest ``id``.
2. ``starting_soon``: ``now < starts_at <= now + PICK_WINDOW``; earliest ``starts_at``, then
   lowest ``id``.
3. ``just_ended``: ``now - PICK_WINDOW <= ends_at <= now``; latest ``ends_at``, then lowest
   ``id``.
4. ``next``: the caller-supplied next class (earliest future start), if any.
5. ``none``.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Literal

PICK_WINDOW = timedelta(minutes=30)

PickOutcome = Literal["in_progress", "starting_soon", "just_ended", "next", "none"]


@dataclass(frozen=True)
class ClassPick:
    """Outcome plus the picked class; ``klass`` is ``None`` only for ``none``."""

    outcome: PickOutcome
    klass: Any | None


def pick_current_class(
    candidates: Iterable[Any], next_class: Any | None, now: datetime
) -> ClassPick:
    """Pick the class to open (012 FR-007), applying the order and tie-breaks of the module.

    Candidates need ``id``, ``starts_at`` and ``ends_at``. ``next_class`` is used only when no
    candidate matches a window outcome.
    """
    items = list(candidates)

    running = [c for c in items if c.starts_at <= now < c.ends_at]
    if running:
        best = min(running, key=lambda c: (-c.starts_at.timestamp(), c.id))
        return ClassPick("in_progress", best)

    soon = [c for c in items if now < c.starts_at <= now + PICK_WINDOW]
    if soon:
        return ClassPick("starting_soon", min(soon, key=lambda c: (c.starts_at, c.id)))

    ended = [c for c in items if now - PICK_WINDOW <= c.ends_at <= now]
    if ended:
        best = min(ended, key=lambda c: (-c.ends_at.timestamp(), c.id))
        return ClassPick("just_ended", best)

    if next_class is not None:
        return ClassPick("next", next_class)
    return ClassPick("none", None)
