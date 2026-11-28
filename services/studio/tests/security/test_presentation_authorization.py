"""Presentation, teacher-profile, and media administration access control (002 T119-T120).

Presentation operations are owner-only; media upload is for owners and professors; a
professor edits only their own teacher profile. Writes need a recent multi-factor sign-in.
"""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.booking_api import booking_api, migrated_url, student
from fixtures.images import tiny_png
from fixtures.planning import teacher_headers

OTHER_TEACHER = uuid4()
IF_MATCH = {"If-Match": '"1"'}

# (method, path, json body, writes?)
OWNER_ONLY = [
    ("GET", "/api/v1/admin/presentation", None, False),
    ("PUT", "/api/v1/admin/presentation", {"tagline": {"fr": "x"}}, True),
    ("POST", "/api/v1/admin/presentation/publish", None, True),
]


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


@pytest.mark.parametrize(("method", "path", "body", "is_write"), OWNER_ONLY)
def test_presentation_operations_are_owner_only(
    database_url: str, method: str, path: str, body, is_write: bool
) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            for name, headers, expected in [
                ("signed out", {}, 401),
                ("student", student(uuid4()), 403),
                ("professor", teacher_headers(uuid4()), 403),
            ]:
                response = await client.request(method, path, json=body, headers=headers | IF_MATCH)
                assert response.status_code == expected, (name, response.text)
            stale = await client.request(
                method,
                path,
                json=body,
                headers=teacher_headers(uuid4(), owner=True, mfa=False) | IF_MATCH,
            )
            if is_write:
                assert stale.status_code == 403, stale.text
            owner = await client.request(
                method, path, json=body, headers=teacher_headers(uuid4(), owner=True) | IF_MATCH
            )
            assert owner.status_code not in (401, 403), owner.text

    asyncio.run(scenario())


def test_home_title_save_is_owner_only(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            body = {"homeTitle": "Titre", "homeTitleEn": "Title"}
            for name, headers, expected in [
                ("signed out", {}, 401),
                ("student", student(uuid4()), 403),
                ("professor", teacher_headers(uuid4()), 403),
                ("professor with MFA, owner flag off", teacher_headers(uuid4(), mfa=True), 403),
                ("owner without recent MFA", teacher_headers(uuid4(), owner=True, mfa=False), 403),
            ]:
                response = await client.put(
                    "/api/v1/admin/presentation", json=body, headers=headers | IF_MATCH
                )
                assert response.status_code == expected, (name, response.text)

    asyncio.run(scenario())


def test_media_upload_denied_cases(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):

            async def call(headers):
                return await client.post(
                    "/api/v1/admin/media",
                    files={"file": ("a.png", tiny_png(), "image/png")},
                    data={"altText": "Image"},
                    headers=headers,
                )

            assert (await call({})).status_code == 401
            assert (await call(student(uuid4()))).status_code == 403
            assert (await call(teacher_headers(uuid4(), mfa=False))).status_code == 403
            assert (await call(teacher_headers(uuid4(), owner=True, mfa=False))).status_code == 403
            assert (await call(teacher_headers(uuid4()))).status_code == 201

    asyncio.run(scenario())


def test_teacher_profile_denied_cases(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            path = f"/api/v1/admin/teachers/{OTHER_TEACHER}/profile"
            body = {"bio": "Bio"}
            assert (await client.put(path, json=body)).status_code == 401
            assert (
                await client.put(path, json=body, headers=student(OTHER_TEACHER))
            ).status_code == 403
            professor = teacher_headers(uuid4())
            assert (await client.put(path, json=body, headers=professor)).status_code == 403
            stale_owner = teacher_headers(uuid4(), owner=True, mfa=False)
            assert (await client.put(path, json=body, headers=stale_owner)).status_code == 403
            stale_own = teacher_headers(OTHER_TEACHER, mfa=False)
            assert (await client.put(path, json=body, headers=stale_own)).status_code == 403
            ok = await client.put(path, json=body, headers=teacher_headers(OTHER_TEACHER))
            assert ok.status_code == 200, ok.text

    asyncio.run(scenario())


def test_teacher_profile_read_denied_cases(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, _sessions):
            path = f"/api/v1/admin/teachers/{OTHER_TEACHER}/profile"
            assert (await client.get(path)).status_code == 401
            assert (await client.get(path, headers=student(OTHER_TEACHER))).status_code == 403
            other = teacher_headers(uuid4())
            assert (await client.get(path, headers=other)).status_code == 403
            # Allowed callers pass authorization; the profile row doesn't exist yet.
            own = teacher_headers(OTHER_TEACHER)
            assert (await client.get(path, headers=own)).status_code == 404
            owner = teacher_headers(uuid4(), owner=True)
            assert (await client.get(path, headers=owner)).status_code == 404

    asyncio.run(scenario())
