"""End-user agreement (FR-063, FR-059, SC-019, research §24): draft, publish, acceptance, gate."""

import asyncio
import re
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
import yaml
from fixtures.identity_api import (
    STUDIO_ID,
    Harness,
    add_web_session,
    as_service,
    identity_api,
    migrated_url,
)
from iris_security.principal import STATUS_OPERATION, credential_digest
from sqlalchemy import select

from identity.auth.web_sessions import SESSION_COOKIE_NAME
from identity.main import app
from identity.models import AgreementAcceptance, AgreementVersion, SecurityAuditEvent

CONTRACT = Path(__file__).parents[4] / "contracts/openapi.yaml"
STATUS_URL = "/internal/v1/authorization/status"

# Operations that are reachable while the agreement is unaccepted (research §24).
EXEMPT = {
    ("GET", "/api/v1/me"),
    ("GET", "/api/v1/agreement/current"),
    ("POST", "/api/v1/me/agreement-acceptances"),
    ("DELETE", "/api/v1/auth/web-session"),
    ("GET", "/api/v1/auth/csrf"),
}
# Anonymous by design: no signed-in student is involved, so there is nothing to gate.
ANONYMOUS = {
    ("GET", "/api/v1/public/teachers"),
    ("POST", "/api/v1/email-change/confirmation"),
    ("GET", "/api/v1/auth/sign-in"),
    ("GET", "/api/v1/auth/callback"),
}


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


class FakeVerifier:
    """Accepts `sub:<subject>` bearer tokens for first sign-in."""

    def verify_access_token(self, token: str) -> dict[str, object]:
        import jwt

        if not token.startswith("sub:"):
            raise jwt.InvalidTokenError("bad token")
        subject = token.removeprefix("sub:")
        return {"sub": subject, "email": f"{subject}@iris.test", "name": subject}


async def _signed_in(harness: Harness, roles: tuple[str, ...], *, accepted: bool) -> dict[str, str]:
    """A user with a live web session; `accepted` records acceptance of version 1."""
    user_id = await harness.add_user(f"{uuid4().hex[:8]}@iris.test", roles=roles)
    if accepted:
        await _accept_directly(harness, user_id, 1)
    session = await add_web_session(harness.sessions, user_id)
    return {
        "Cookie": f"{SESSION_COOKIE_NAME}={session.cookie}",
        "X-CSRF-Token": session.csrf,
        "X-User-Id": str(user_id),
    }


async def _accept_directly(harness: Harness, user_id: UUID, version: int) -> None:
    async with harness.sessions() as session, session.begin():
        session.add(
            AgreementAcceptance(
                user_id=user_id,
                agreement_version=version,
                accepted_at=datetime.now(UTC),
                method="person",
            )
        )


def _headers(who: dict[str, str], **extra: str) -> dict[str, str]:
    return {key: value for key, value in who.items() if key != "X-User-Id"} | extra


async def _publish_new_version(harness: Harness, owner: dict[str, str]) -> dict[str, Any]:
    draft = await harness.client.get("/api/v1/admin/agreement/draft", headers=_headers(owner))
    assert draft.status_code == 200, draft.text
    published = await harness.client.post(
        "/api/v1/admin/agreement/publish", headers=_headers(owner)
    )
    assert published.status_code == 200, published.text
    return published.json()


async def _audit(harness: Harness, event_type: str) -> list[SecurityAuditEvent]:
    async with harness.sessions() as session:
        return list(
            await session.scalars(
                select(SecurityAuditEvent).where(SecurityAuditEvent.event_type == event_type)
            )
        )


def test_current_agreement_is_public_and_complete(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url, real_auth=True) as harness:
            response = await harness.client.get("/api/v1/agreement/current")
            assert response.status_code == 200
            body = response.json()
            assert body["version"] == 1 and body["state"] == "published"
            for field in ("terms", "privacy"):
                assert body[field]["fr"] and body[field]["en"]
            assert body["publishedAt"]

    asyncio.run(scenario())


def test_owner_edits_draft_with_if_match_and_publishes_all_four_texts(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url, real_auth=True) as harness:
            owner = await _signed_in(harness, ("owner",), accepted=False)
            draft = await harness.client.get(
                "/api/v1/admin/agreement/draft", headers=_headers(owner)
            )
            assert draft.status_code == 200
            assert draft.json()["version"] == 2 and draft.json()["state"] == "draft"
            etag = draft.headers["etag"]

            stale = await harness.client.put(
                "/api/v1/admin/agreement/draft",
                json={"terms": {"fr": "x", "en": "y"}},
                headers=_headers(owner, **{"If-Match": '"stale"'}),
            )
            assert stale.status_code == 412
            assert stale.json()["code"] == "agreement.draft_stale"

            # An English text removed, rich text sanitised.
            saved = await harness.client.put(
                "/api/v1/admin/agreement/draft",
                json={
                    "terms": {"fr": "<p>Conditions <script>alert(1)</script></p>", "en": None},
                    "privacy": {"fr": '<p onclick="x()">Vie privée</p>', "en": "<p>Privacy</p>"},
                },
                headers=_headers(owner, **{"If-Match": etag}),
            )
            assert saved.status_code == 200, saved.text
            body = saved.json()
            assert "<script" not in body["terms"]["fr"] and "onclick" not in body["privacy"]["fr"]
            assert body["terms"]["en"] in (None, "")
            assert saved.headers["etag"] != etag

            incomplete = await harness.client.post(
                "/api/v1/admin/agreement/publish", headers=_headers(owner)
            )
            assert incomplete.status_code == 422
            assert incomplete.json()["code"] == "agreement.texts_missing"
            assert (await harness.client.get("/api/v1/agreement/current")).json()["version"] == 1

            completed = await harness.client.put(
                "/api/v1/admin/agreement/draft",
                json={"terms": {"fr": "<p>Conditions v2</p>", "en": "<p>Terms v2</p>"}},
                headers=_headers(owner, **{"If-Match": saved.headers["etag"]}),
            )
            assert completed.status_code == 200
            published = await harness.client.post(
                "/api/v1/admin/agreement/publish", headers=_headers(owner)
            )
            assert published.status_code == 200
            assert published.json()["version"] == 2 and published.json()["state"] == "published"
            current = (await harness.client.get("/api/v1/agreement/current")).json()
            assert current["version"] == 2 and current["terms"]["en"] == "<p>Terms v2</p>"

            events = await _audit(harness, "agreement.published")
            assert len(events) == 1 and events[0].event_metadata["version"] == 2

            # Published versions are immutable: the next edit opens version 3 as a new draft.
            again = await harness.client.get(
                "/api/v1/admin/agreement/draft", headers=_headers(owner)
            )
            assert again.json()["version"] == 3 and again.json()["state"] == "draft"
            await harness.client.put(
                "/api/v1/admin/agreement/draft",
                json={"terms": {"fr": "changed", "en": "changed"}},
                headers=_headers(owner, **{"If-Match": again.headers["etag"]}),
            )
            assert (await harness.client.get("/api/v1/agreement/current")).json()[
                "terms"
            ] == current["terms"]
            async with harness.sessions() as session:
                stored = await session.scalar(
                    select(AgreementVersion).where(AgreementVersion.version == 2)
                )
                assert stored.terms_fr == "<p>Conditions v2</p>" and stored.state == "published"

    asyncio.run(scenario())


def test_only_the_owner_manages_the_agreement(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url, real_auth=True) as harness:
            student = await _signed_in(harness, ("student",), accepted=True)
            professor = await _signed_in(harness, ("professor",), accepted=False)
            for who in (student, professor):
                for method, path in (
                    ("GET", "/api/v1/admin/agreement/draft"),
                    ("POST", "/api/v1/admin/agreement/publish"),
                ):
                    response = await harness.client.request(method, path, headers=_headers(who))
                    assert response.status_code == 403, (who, path, response.text)
            anonymous = await harness.client.get("/api/v1/admin/agreement/draft")
            assert anonymous.status_code == 401

    asyncio.run(scenario())


def test_new_account_must_accept_the_current_version(database_url: str) -> None:
    """SC-019: a newly registered student has no acceptance until they record one."""

    async def scenario() -> None:
        async with identity_api(database_url, real_auth=True) as harness:
            app.state.oidc_verifier = FakeVerifier()
            bearer = {"Authorization": "Bearer sub:newcomer"}
            me = await harness.client.get("/api/v1/me", headers=bearer)
            assert me.status_code == 200
            assert me.json()["agreementAcceptanceRequired"] is True
            user_id = UUID(me.json()["id"])

            blocked = await harness.client.patch(
                "/api/v1/me/preferences", json={"preferredLanguage": "en"}, headers=bearer
            )
            assert blocked.status_code == 428
            assert blocked.json()["code"] == "agreement.acceptance_required"

            accepted = await harness.client.post(
                "/api/v1/me/agreement-acceptances", json={"version": 1}, headers=bearer
            )
            assert accepted.status_code == 204
            me = await harness.client.get("/api/v1/me", headers=bearer)
            assert me.json()["agreementAcceptanceRequired"] is False
            async with harness.sessions() as session:
                row = await session.get(AgreementAcceptance, (user_id, 1))
                assert row is not None and row.method == "person"

    asyncio.run(scenario())


def test_new_publish_requires_reacceptance_and_status_carries_it(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url, real_auth=True) as harness:
            owner = await _signed_in(harness, ("owner",), accepted=False)
            student = await _signed_in(harness, ("student",), accepted=True)
            assert (await harness.client.get("/api/v1/me", headers=_headers(student))).json()[
                "agreementAcceptanceRequired"
            ] is False

            await _publish_new_version(harness, owner)

            me = await harness.client.get("/api/v1/me", headers=_headers(student))
            assert me.json()["agreementAcceptanceRequired"] is True
            owner_me = await harness.client.get("/api/v1/me", headers=_headers(owner))
            assert owner_me.json()["agreementAcceptanceRequired"] is False

            def status_body(who: dict[str, str]) -> dict[str, object]:
                cookie = who["Cookie"].split("=", 1)[1]
                return {
                    "studioId": str(STUDIO_ID),
                    "sessionCredentialDigest": credential_digest(cookie),
                    "requireCsrf": False,
                }

            service = as_service("studio", STATUS_OPERATION)
            student_status = await harness.client.post(
                STATUS_URL, json=status_body(student), headers=service
            )
            owner_status = await harness.client.post(
                STATUS_URL, json=status_body(owner), headers=service
            )
            assert student_status.json()["agreementAcceptanceRequired"] is True
            assert owner_status.json()["agreementAcceptanceRequired"] is False
            assert owner_status.json()["roles"] == ["owner"]

            # The response keys match the published contract.
            schema = yaml.safe_load(CONTRACT.read_text())["paths"][STATUS_URL]["post"]["responses"][
                "200"
            ]["content"]["application/json"]["schema"]
            assert set(student_status.json()) <= set(schema["properties"])
            assert set(schema["required"]) <= set(student_status.json())

    asyncio.run(scenario())


def test_accepting_the_latest_version_lifts_the_gate_and_older_versions_conflict(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with identity_api(database_url, real_auth=True) as harness:
            owner = await _signed_in(harness, ("owner",), accepted=False)
            student = await _signed_in(harness, ("student",), accepted=True)
            await _publish_new_version(harness, owner)
            patch = {"json": {"preferredLanguage": "en"}, "headers": _headers(student)}
            assert (
                await harness.client.patch("/api/v1/me/preferences", **patch)
            ).status_code == 428

            older = await harness.client.post(
                "/api/v1/me/agreement-acceptances", json={"version": 1}, headers=_headers(student)
            )
            assert older.status_code == 409
            assert older.json()["code"] == "agreement.not_latest"
            assert (await _audit(harness, "agreement.accepted")) == []
            future = await harness.client.post(
                "/api/v1/me/agreement-acceptances", json={"version": 9}, headers=_headers(student)
            )
            assert future.status_code == 409
            assert future.json()["code"] == "agreement.not_latest"

            latest = await harness.client.post(
                "/api/v1/me/agreement-acceptances", json={"version": 2}, headers=_headers(student)
            )
            assert latest.status_code == 204
            events = await _audit(harness, "agreement.accepted")
            assert len(events) == 1
            assert events[0].event_metadata == {"version": 2, "method": "person"}
            assert str(events[0].actor_user_id) == student["X-User-Id"]
            assert (
                await harness.client.patch("/api/v1/me/preferences", **patch)
            ).status_code == 204

    asyncio.run(scenario())


def test_owners_and_professors_are_never_gated(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url, real_auth=True) as harness:
            # One owner per studio; this one also holds the student role.
            owner = await _signed_in(harness, ("student", "owner"), accepted=False)
            professor = await _signed_in(harness, ("professor",), accepted=False)
            await _publish_new_version(harness, owner)
            for who in (owner, professor):
                me = await harness.client.get("/api/v1/me", headers=_headers(who))
                assert me.json()["agreementAcceptanceRequired"] is False
                prefs = await harness.client.patch(
                    "/api/v1/me/preferences",
                    json={"preferredLanguage": "en"},
                    headers=_headers(who),
                )
                assert prefs.status_code == 204

    asyncio.run(scenario())


def _operations() -> list[tuple[str, str]]:
    """Every public identity operation, read from the app so a new route cannot hide."""
    operations = []
    for path, methods in app.openapi()["paths"].items():
        if path.startswith("/api/v1/"):
            operations += [(method.upper(), path) for method in methods]
    return sorted(operations)


def test_every_identity_student_operation_is_gated_except_the_five_exempt(
    database_url: str,
) -> None:
    operations = _operations()
    assert EXEMPT <= set(operations) and ANONYMOUS <= set(operations)
    gated = [op for op in operations if op not in EXEMPT and op not in ANONYMOUS]
    assert len(gated) >= 10  # reads and writes, owner routes included (the gate runs first)

    async def scenario() -> None:
        async with identity_api(database_url, real_auth=True) as harness:
            student = await _signed_in(harness, ("student",), accepted=False)
            for method, path in gated:
                url = re.sub(r"\{[^}]+\}", str(uuid4()), path)
                response = await harness.client.request(
                    method,
                    url,
                    json={} if method in {"POST", "PUT", "PATCH"} else None,
                    headers=_headers(student),
                )
                assert response.status_code == 428, (method, path, response.text)
                problem = response.json()
                assert problem["type"] == "agreement-acceptance-required"
                assert problem["code"] == "agreement.acceptance_required"

            # The exempt operations answer normally (a stale version is a 409, not a 428).
            assert (
                await harness.client.get("/api/v1/me", headers=_headers(student))
            ).status_code == 200
            assert (await harness.client.get("/api/v1/agreement/current")).status_code == 200
            assert (
                await harness.client.post(
                    "/api/v1/me/agreement-acceptances",
                    json={"version": 0},
                    headers=_headers(student),
                )
            ).status_code == 409
            assert (
                await harness.client.get("/api/v1/auth/csrf", headers=_headers(student))
            ).status_code == 200
            token = (
                await harness.client.get("/api/v1/auth/csrf", headers=_headers(student))
            ).json()
            signed_out = await harness.client.delete(
                "/api/v1/auth/web-session",
                headers=_headers(student, **{"X-CSRF-Token": token["csrfToken"]}),
            )
            assert signed_out.status_code == 204

    asyncio.run(scenario())
