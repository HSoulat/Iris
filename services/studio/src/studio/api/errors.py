"""Problems with a stable ``code`` and ``field``: planning (feature 004, research §8) and the
website appearance (feature 005).

The client cannot rely on the English ``detail``, so planning endpoints add two members to the
shared problem+json body: ``code`` (for example ``class.start_in_past``), translated by the
client, and ``field`` (for example ``startsAt``), naming the form field to show it next to.
Series errors may add ``items`` listing the affected dates.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from fastapi import HTTPException

# Request-validation failures on planning routes, by the offending body field.
VALIDATION_CODES: dict[str, str] = {
    "title": "class.title_required",
    "capacity": "class.capacity_too_low",
    "priceMinor": "class.price_negative",
    "durationMinutes": "class.duration_too_long",
    "count": "series.count_out_of_range",
    "name": "location.name_required",
    # Appearance (feature 005): shape errors only; rules raise PlanningProblem in the domain.
    "palette": "appearance.preset_unknown",
    "menu": "appearance.menu_invalid",
    "homeSections": "appearance.home_sections_invalid",
}
# Codes added by feature 007 (FR-035); existing codes keep their spelling. Raised through
# PlanningProblem, optionally with ``extension`` members: ``classCount``/``seriesCount``
# (location_in_use), ``usageCount`` (media_in_use), ``changedAt``/``changedBy`` (412 on saves).
PROBLEM_CODES_007: frozenset[str] = frozenset(
    {
        "attendance_window_closed",
        "attendance_not_started",
        "attendance_clear_owner_only",
        "attendance_booking_not_in_class",
        "location_in_use",
        "media_not_allowed",
        "media_in_use",
        "link_scheme_not_allowed",
        "label_too_long",
        "locked_entry",
        "too_many_items",
        "announcement_dates_invalid",
        "attendance_class_not_markable",
        "attendance_version_conflict",
        "content_version_conflict",
    }
)
# Only these route prefixes speak problem codes; other routes keep the generic problem.
PLANNING_PREFIXES = (
    "/api/v1/classes",
    "/api/v1/admin/classes",
    "/api/v1/class-series",
    "/api/v1/admin/locations",
    "/api/v1/admin/appearance",
    "/api/v1/admin/class-levels",
)
# Class levels (FR-064): the code depends on the field and on the kind of failure.
LEVEL_PREFIX = "/api/v1/admin/class-levels"


class PlanningProblem(HTTPException):
    """An HTTP problem whose body also carries ``code``, ``field``, and optional ``items``."""

    def __init__(
        self,
        status_code: int,
        code: str | None,
        field: str | None,
        detail: str,
        items: list[dict[str, Any]] | None = None,
        extension: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(status_code=status_code, detail=detail)
        self.code = code
        self.field = field
        self.items = items
        self.extension = extension

    def extra(self) -> dict[str, Any]:
        """The members added to the shared problem body."""
        # ``code`` is None for plain validation failures (FR-089 length limits): the body
        # then carries the ``field`` path and the generic 422 problem only.
        members: dict[str, Any] = {} if self.code is None else {"code": self.code}
        if self.field is not None:
            members["field"] = self.field
        if self.items is not None:
            members["items"] = self.items
        if self.extension:
            members.update(self.extension)
        return members


def content_version_conflict(
    changed_at: datetime | None,
    changed_by: UUID | None,
    display_name: str | None = None,
    detail: str = "The content was changed by someone else; reload and retry",
) -> PlanningProblem:
    """The 412 of a stale content save (FR-029) with who changed it and when (T004a)."""
    extension: dict[str, Any] = {}
    if changed_at is not None:
        extension["changedAt"] = changed_at.isoformat()
    if changed_by is not None:
        extension["changedBy"] = {"userId": str(changed_by), "displayName": display_name}
    return PlanningProblem(412, "content_version_conflict", None, detail, extension=extension)


def validation_members(path: str, errors: list[dict[str, Any]]) -> dict[str, Any]:
    """``code``/``field`` for the first mapped body field of a planning route, else nothing."""
    if not path.startswith(PLANNING_PREFIXES):
        return {}
    for error in errors:
        location = error.get("loc", ())
        if len(location) >= 2 and location[0] == "body":
            field = str(location[-1])
            if path.startswith(LEVEL_PREFIX):
                code = _level_code(field, str(error.get("type", "")))
                if code is not None:
                    return {"code": code, "field": field}
                continue
            if field in VALIDATION_CODES:
                return {"code": VALIDATION_CODES[field], "field": field}
    return {}


def _level_code(field: str, kind: str) -> str | None:
    """Stable code for a class-level body failure, or None when the field is not mapped."""
    if field in ("nameFr", "nameEn"):
        if kind == "string_too_long":
            return "class_level.name_too_long"
        return "class_level.name_required" if field == "nameFr" else None
    if field == "levelIds":
        return "class_level.reorder_mismatch"
    return None
