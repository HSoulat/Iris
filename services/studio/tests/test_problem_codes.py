"""Planning problems carry a stable code and field the client translates (004 research §8)."""

import asyncio

import httpx
from fastapi import FastAPI

from studio.api.class_admin import ClassInput
from studio.api.errors import PlanningProblem
from studio.api.middleware import configure_api
from studio.domain.appearance import AppearanceDraftInput

app = FastAPI()
configure_api(app)


@app.post("/api/v1/classes/probe-problem")
async def probe_problem(with_items: bool = False) -> None:
    raise PlanningProblem(
        422,
        "series.nonexistent_local_time",
        "startsAt",
        "This local time does not exist",
        items=[{"position": 3, "startsAt": "2026-03-29T01:30:00Z", "code": "x"}]
        if with_items
        else None,
    )


@app.post("/api/v1/classes/probe-validation")
async def probe_validation(body: ClassInput) -> None:
    del body


@app.post("/api/v1/content/probe-validation")
async def probe_other_validation(body: ClassInput) -> None:
    del body


def call(method: str, path: str, **kwargs) -> httpx.Response:
    async def run() -> httpx.Response:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            return await client.request(method, path, **kwargs)

    return asyncio.run(run())


VALID = {
    "title": "Flow",
    "startsAt": "2030-01-01T10:00:00Z",
    "endsAt": "2030-01-01T11:00:00Z",
    "capacity": 10,
}


def test_planning_problem_keeps_the_shared_problem_members_and_adds_code_and_field() -> None:
    response = call("POST", "/api/v1/classes/probe-problem", headers={"X-Request-ID": "req-1"})
    assert response.status_code == 422
    assert response.headers["content-type"].startswith("application/problem+json")
    body = response.json()
    assert isinstance(body.pop("title"), str)  # HTTP phrase; wording varies by Python version
    assert body == {
        "type": "about:blank",
        "status": 422,
        "detail": "This local time does not exist",
        "instance": "/api/v1/classes/probe-problem",
        "requestId": "req-1",
        "code": "series.nonexistent_local_time",
        "field": "startsAt",
    }


def test_planning_problem_lists_affected_series_items() -> None:
    body = call("POST", "/api/v1/classes/probe-problem?with_items=true").json()
    assert body["items"] == [{"position": 3, "startsAt": "2026-03-29T01:30:00Z", "code": "x"}]


def test_validation_errors_on_planning_routes_map_to_field_codes() -> None:
    cases = [
        ({**VALID, "title": ""}, "class.title_required", "title"),
        ({**VALID, "capacity": 0}, "class.capacity_too_low", "capacity"),
        ({**VALID, "priceMinor": -1}, "class.price_negative", "priceMinor"),
    ]
    for payload, code, field in cases:
        body = call("POST", "/api/v1/classes/probe-validation", json=payload).json()
        assert (body["status"], body["code"], body["field"]) == (422, code, field)


def test_validation_errors_elsewhere_keep_the_generic_problem() -> None:
    body = call("POST", "/api/v1/content/probe-validation", json={**VALID, "title": ""}).json()
    assert body["status"] == 422
    assert "code" not in body and "field" not in body
    # An unmapped field on a planning route also stays generic.
    body = call("POST", "/api/v1/classes/probe-validation", json={**VALID, "extra": 1}).json()
    assert "code" not in body


@app.put("/api/v1/admin/appearance/probe-validation")
async def probe_appearance_validation(body: AppearanceDraftInput) -> None:
    del body


def test_validation_errors_on_appearance_routes_map_to_field_codes() -> None:
    """Feature 005: a shape error on the menu names the field and its code."""
    payload = {"palette": {"kind": "preset", "presetId": "iris"}, "menu": "x", "homeSections": []}
    body = call("PUT", "/api/v1/admin/appearance/probe-validation", json=payload).json()
    assert (body["status"], body["code"], body["field"]) == (422, "appearance.menu_invalid", "menu")


# Feature 007 (T004, FR-035): new codes are registered; the pre-007 codes keep their spelling.
def test_feature_007_codes_are_registered() -> None:
    from studio.api.errors import PROBLEM_CODES_007

    assert PROBLEM_CODES_007 == frozenset(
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


def test_feature_007_checklist_codes_keep_their_status_and_extensions() -> None:
    """T004a: 409/412 problems with the 412 save conflict carrying changedAt and changedBy."""
    cases = [
        ("attendance_class_not_markable", 409, None),
        ("attendance_version_conflict", 412, None),
        (
            "content_version_conflict",
            412,
            {
                "changedAt": "2026-10-22T10:00:00Z",
                "changedBy": {"userId": "u", "displayName": None},
            },
        ),
    ]
    for code, status, extension in cases:
        response = _call_007_probe(code, status, extension)
        body = response.json()
        assert (response.status_code, body["code"]) == (status, code)
        for key, value in (extension or {}).items():
            assert body[key] == value


def _call_007_probe(code: str, status: int, extension: dict | None) -> httpx.Response:
    probe_app = FastAPI()
    configure_api(probe_app)

    @probe_app.post("/api/v1/classes/probe-007")
    async def probe() -> None:
        raise PlanningProblem(status, code, None, "Conflict", extension=extension)

    async def run() -> httpx.Response:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=probe_app), base_url="http://test"
        ) as client:
            return await client.post("/api/v1/classes/probe-007")

    return asyncio.run(run())


def test_existing_validation_codes_are_unchanged() -> None:
    from studio.api.errors import VALIDATION_CODES

    assert VALIDATION_CODES == {
        "title": "class.title_required",
        "capacity": "class.capacity_too_low",
        "priceMinor": "class.price_negative",
        "durationMinutes": "class.duration_too_long",
        "count": "series.count_out_of_range",
        "name": "location.name_required",
        "palette": "appearance.preset_unknown",
        "menu": "appearance.menu_invalid",
        "homeSections": "appearance.home_sections_invalid",
    }


@app.post("/api/v1/classes/probe-extension")
async def probe_extension() -> None:
    raise PlanningProblem(
        409,
        "location_in_use",
        None,
        "Location is in use",
        extension={"classCount": 2, "seriesCount": 1},
    )


def test_problem_extension_fields_are_added_to_the_body() -> None:
    body = call("POST", "/api/v1/classes/probe-extension").json()
    assert body["code"] == "location_in_use"
    assert (body["classCount"], body["seriesCount"]) == (2, 1)
    assert "field" not in body
