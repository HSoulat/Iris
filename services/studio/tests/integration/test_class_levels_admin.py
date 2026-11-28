"""Owner-managed class levels (FR-064, FR-065) and level assignment on classes."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.booking_api import add_class, booking_api, headers, migrated_url

from studio.models.class_level import ALL_LEVELS_ID

BEGINNER = "6f1c2a52-0d0b-4b8e-9a51-2f0a3c1d0001"


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


def test_owner_creates_renames_reorders_and_retires_levels(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            owner = headers(uuid4(), roles="owner")
            created = await client.post(
                "/api/v1/admin/class-levels", json={"nameFr": "Prénatal"}, headers=owner
            )
            assert created.status_code == 201, created.text
            level = created.json()
            assert level["name"] == {"fr": "Prénatal", "en": None}
            assert level["status"] == "active"

            duplicate = await client.post(
                "/api/v1/admin/class-levels", json={"nameFr": "Débutant"}, headers=owner
            )
            assert duplicate.status_code == 422
            assert duplicate.json()["code"] == "class_level.name_taken"
            assert duplicate.json()["field"] == "nameFr"

            class_id = await add_class(sessions)
            assign = await client.patch(
                f"/api/v1/classes/{class_id}",
                json={"levelId": level["id"]},
                headers={**owner, "If-Match": '"1"'},
            )
            assert assign.status_code == 200, assign.text
            renamed = await client.patch(
                f"/api/v1/admin/class-levels/{level['id']}",
                json={"nameFr": "Yoga prénatal", "nameEn": "Prenatal yoga"},
                headers=owner,
            )
            assert renamed.json()["name"] == {"fr": "Yoga prénatal", "en": "Prenatal yoga"}
            detail = (await client.get(f"/api/v1/classes/{class_id}")).json()
            assert detail["level"]["name"]["fr"] == "Yoga prénatal"

            listed = (await client.get("/api/v1/admin/class-levels", headers=owner)).json()
            ids = [item["id"] for item in listed["items"]]
            new_order = [ids[-1], *ids[:-1]]
            order = await client.put(
                "/api/v1/admin/class-levels/order", json={"levelIds": new_order}, headers=owner
            )
            assert order.status_code == 204
            listed = (await client.get("/api/v1/admin/class-levels", headers=owner)).json()
            assert [item["id"] for item in listed["items"]] == new_order
            partial = await client.put(
                "/api/v1/admin/class-levels/order", json={"levelIds": new_order[:2]}, headers=owner
            )
            assert partial.status_code == 422
            assert partial.json()["code"] == "class_level.reorder_mismatch"
            assert partial.json()["field"] == "levelIds"

            retired = await client.patch(
                f"/api/v1/admin/class-levels/{level['id']}",
                json={"status": "retired"},
                headers=owner,
            )
            assert retired.json()["status"] == "retired"
            other = await add_class(sessions, starts_in=timedelta(days=4))
            refused = await client.patch(
                f"/api/v1/classes/{other}",
                json={"levelId": level["id"]},
                headers={**owner, "If-Match": '"1"'},
            )
            assert refused.status_code == 422
            assert refused.json()["code"] == "class.level_inactive"
            assert refused.json()["field"] == "levelId"
            # Never deleted: it stays in the admin list.
            listed = (await client.get("/api/v1/admin/class-levels", headers=owner)).json()
            assert level["id"] in [item["id"] for item in listed["items"]]

    asyncio.run(scenario())


def test_level_validation_failures_carry_stable_codes(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _):
            owner = headers(uuid4(), roles="owner")
            url = "/api/v1/admin/class-levels"
            cases = [
                ("post", url, {"nameFr": ""}, "class_level.name_required", "nameFr"),
                ("post", url, {"nameFr": "   "}, "class_level.name_required", "nameFr"),
                ("post", url, {}, "class_level.name_required", "nameFr"),
                ("post", url, {"nameFr": "x" * 61}, "class_level.name_too_long", "nameFr"),
                (
                    "post",
                    url,
                    {"nameFr": "Ok", "nameEn": "x" * 61},
                    "class_level.name_too_long",
                    "nameEn",
                ),
                (
                    "patch",
                    f"{url}/{BEGINNER}",
                    {"nameFr": "   "},
                    "class_level.name_required",
                    "nameFr",
                ),
                (
                    "patch",
                    f"{url}/{BEGINNER}",
                    {"nameFr": "x" * 61},
                    "class_level.name_too_long",
                    "nameFr",
                ),
                ("patch", f"{url}/{BEGINNER}", {}, "class_level.no_change", None),
                (
                    "put",
                    f"{url}/order",
                    {"levelIds": []},
                    "class_level.reorder_mismatch",
                    "levelIds",
                ),
            ]
            for method, path, payload, code, field in cases:
                response = await client.request(method, path, json=payload, headers=owner)
                assert response.status_code == 422, (path, payload, response.text)
                body = response.json()
                assert body["code"] == code, (payload, body)
                assert body.get("field") == field, (payload, body)

    asyncio.run(scenario())


def test_professor_assigns_active_levels_but_cannot_edit_them(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            professor = uuid4()
            prof = headers(professor, roles="professor")
            class_id = await add_class(sessions, teacher_id=professor)
            assign = await client.patch(
                f"/api/v1/classes/{class_id}",
                json={"levelId": BEGINNER, "titleEn": "Flow", "descriptionEn": "Gentle"},
                headers={**prof, "If-Match": '"1"'},
            )
            assert assign.status_code == 200, assign.text
            body = assign.json()
            assert body["level"]["id"] == BEGINNER
            assert body["title"]["en"] == "Flow"
            assert body["description"]["en"] == "Gentle"
            for method, path, payload in (
                ("post", "/api/v1/admin/class-levels", {"nameFr": "X"}),
                ("patch", f"/api/v1/admin/class-levels/{ALL_LEVELS_ID}", {"nameFr": "Y"}),
                ("put", "/api/v1/admin/class-levels/order", {"levelIds": [str(ALL_LEVELS_ID)]}),
                ("get", "/api/v1/admin/class-levels", None),
            ):
                response = await client.request(method, path, json=payload, headers=prof)
                assert response.status_code == 403, path

            created = await client.post(
                "/api/v1/classes",
                json={
                    "title": "Nouveau",
                    "titleEn": "New",
                    "levelId": BEGINNER,
                    "startsAt": (datetime.now(UTC) + timedelta(days=5)).isoformat(),
                    "endsAt": (datetime.now(UTC) + timedelta(days=5, hours=1)).isoformat(),
                    "capacity": 8,
                },
                headers=prof,
            )
            assert created.status_code == 201, created.text
            assert created.json()["level"]["id"] == BEGINNER

    asyncio.run(scenario())
