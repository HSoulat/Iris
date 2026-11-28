"""Appearance access control (feature 005, FR-001, SC-007; T010).

Every admin operation: 401 signed out, 403 for students and professors, 403 for an owner
without a recent multi-factor sign-in on writes, and allowed for the owner. Public reads need
no sign-in and never expose the draft.
"""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.appearance import recording_audit
from fixtures.booking_api import booking_api, migrated_url, student
from fixtures.images import transparent_png
from fixtures.planning import teacher_headers

SECTIONS = [
    {"key": key, "visible": True}
    for key in ("upcoming_classes", "teachers", "news", "practical_info")
]
DRAFT_BODY = {
    "palette": {"kind": "preset", "presetId": "iris"},
    "menu": [{"kind": "route", "id": key, "visible": True} for key in ("home", "schedule")],
    "homeSections": SECTIONS,
}
COUNT_BODY = DRAFT_BODY | {
    "homeSections": [
        entry | ({"count": 6} if entry["key"] == "upcoming_classes" else {}) for entry in SECTIONS
    ]
}
COLOUR_BODY = DRAFT_BODY | {
    "menu": [{"kind": "route", "id": key, "visible": True} for key in ("home", "schedule")],
    "secondaryColor": "#e0a000",
    "colorIntensity": "vivid",
    "headerColor": "secondary",
    "footerColor": "accent",
}
ASSET = "00000000-0000-0000-0000-000000000000"

# (method, path, json body, raw body, is_write)
ADMIN_OPERATIONS = [
    ("GET", "/api/v1/admin/appearance", None, None, False),
    ("PUT", "/api/v1/admin/appearance/draft", DRAFT_BODY, None, True),
    (
        "POST",
        "/api/v1/admin/appearance/palette-preview",
        {"kind": "preset", "presetId": "iris"},
        None,
        False,
    ),
    ("PUT", "/api/v1/admin/appearance/draft", COLOUR_BODY, None, True),
    ("PUT", "/api/v1/admin/appearance/draft", COUNT_BODY, None, True),
    ("POST", "/api/v1/admin/appearance/draft/logo", None, "logo", True),
    ("DELETE", "/api/v1/admin/appearance/draft/logo", None, None, True),
    ("POST", "/api/v1/admin/appearance/draft/icon", None, "logo", True),
    ("DELETE", "/api/v1/admin/appearance/draft/icon", None, None, True),
    ("POST", "/api/v1/admin/appearance/draft/discard", None, None, True),
    ("POST", "/api/v1/admin/appearance/draft/restore-default", None, None, True),
    ("POST", "/api/v1/admin/appearance/draft/restore-previous", None, None, True),
    ("POST", "/api/v1/admin/appearance/publish", None, None, True),
    ("GET", f"/api/v1/admin/appearance/assets/{ASSET}/default", None, None, False),
]


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


async def _call(client, method, path, json_body, raw, headers):
    content = transparent_png() if raw else None
    return await client.request(
        method, path, json=json_body, content=content, headers=headers | {"If-Match": '"1"'}
    )


@pytest.mark.parametrize(("method", "path", "json_body", "raw", "is_write"), ADMIN_OPERATIONS)
def test_admin_operations_are_owner_only(
    database_url: str, method: str, path: str, json_body, raw, is_write: bool
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            with recording_audit():
                callers = {
                    "signed out": ({}, 401),
                    "student": (student(uuid4()), 403),
                    "professor": (teacher_headers(uuid4()), 403),
                }
                for name, (headers, expected) in callers.items():
                    response = await _call(client, method, path, json_body, raw, headers)
                    assert response.status_code == expected, (name, response.text)

                stale = await _call(
                    client,
                    method,
                    path,
                    json_body,
                    raw,
                    teacher_headers(uuid4(), owner=True, mfa=False),
                )
                if is_write:
                    assert stale.status_code == 403, stale.text
                else:
                    assert stale.status_code not in (401, 403), stale.text

                owner = await _call(
                    client, method, path, json_body, raw, teacher_headers(uuid4(), owner=True)
                )
                assert owner.status_code not in (401, 403), owner.text

    asyncio.run(scenario())


@pytest.mark.parametrize(
    "path",
    [
        "/api/v1/appearance",
        "/api/v1/appearance.css",
        "/api/v1/appearance/icon",
    ],
)
def test_public_reads_need_no_sign_in(database_url: str, path: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            response = await client.get(path)
            assert response.status_code in (200, 307), response.text

    asyncio.run(scenario())


def test_draft_images_are_not_served_publicly(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            owner = teacher_headers(uuid4(), owner=True)
            uploaded = await client.post(
                "/api/v1/admin/appearance/draft/logo",
                content=transparent_png(),
                headers=owner | {"If-Match": '"1"'},
            )
            assert uploaded.status_code == 200, uploaded.text
            logo = uploaded.json()["draft"]["logo"]["id"]
            public = await client.get(f"/api/v1/appearance/assets/{logo}/default")
            assert public.status_code == 404
            admin = await client.get(
                f"/api/v1/admin/appearance/assets/{logo}/default", headers=owner
            )
            assert admin.status_code == 200
            assert admin.headers["cache-control"] == "private, no-store"
            professor = await client.get(
                f"/api/v1/admin/appearance/assets/{logo}/default", headers=teacher_headers(uuid4())
            )
            assert professor.status_code == 403

    asyncio.run(scenario())


HEADER_FOOTER_BODY = DRAFT_BODY | {
    "menu": [
        {"kind": "route", "id": "home", "label": {"fr": "Accueil", "en": "Home"}, "visible": True},
        {
            "kind": "external",
            "id": "blog",
            "label": {"fr": "Blog", "en": "Blog"},
            "url": "https://example.org/blog",
            "visible": True,
        },
    ],
    "announcement": {
        "text": {"fr": "Fermé lundi", "en": "Closed Monday"},
        "startsOn": "2026-04-01",
        "endsOn": "2026-04-30",
        "visible": True,
    },
    "footer": {
        "text": {"fr": "<p>Bienvenue</p>", "en": None},
        "columns": [],
        "social": [{"network": "instagram", "url": "https://a.example/x", "enabled": False}],
        "showAddress": True,
        "showContact": False,
        "showHours": True,
    },
}


def test_header_and_footer_writes_are_refused_for_everyone_but_a_recent_mfa_owner(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            owner = teacher_headers(uuid4(), owner=True)
            before = (await client.get("/api/v1/admin/appearance", headers=owner)).json()
            with recording_audit() as audit:
                callers = {
                    "student": (student(uuid4()), 403),
                    "professor": (teacher_headers(uuid4()), 403),
                    "owner without recent MFA": (
                        teacher_headers(uuid4(), owner=True, mfa=False),
                        403,
                    ),
                }
                for name, (headers, expected) in callers.items():
                    saved = await client.put(
                        "/api/v1/admin/appearance/draft",
                        json=HEADER_FOOTER_BODY,
                        headers=headers | {"If-Match": '"1"'},
                    )
                    assert saved.status_code == expected, (name, saved.text)
                    published = await client.post(
                        "/api/v1/admin/appearance/publish",
                        headers=headers | {"If-Match": '"1"'},
                    )
                    assert published.status_code == expected, (name, published.text)
                assert audit.calls == []
            after = (await client.get("/api/v1/admin/appearance", headers=owner)).json()
            assert after["draft"] == before["draft"]
            assert after["hasUnpublishedChanges"] == before["hasUnpublishedChanges"]
            public = (await client.get("/api/v1/appearance")).json()
            assert public["footer"] is None
            assert public["announcement"] is None

    asyncio.run(scenario())
