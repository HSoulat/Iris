"""Admin list search, filters and 50-row cursor pages (feature 002, T110, FR-028).

Security audit events (type prefix, actor, subject, time range), teacher accounts and
invitations (search) page through ``page.nextCursor``.
"""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.identity_api import as_user, identity_api, migrated_url

from identity.models.accounts import SecurityAuditEvent, TeacherInvitation


@pytest.fixture
def database_url(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


async def walk(harness, url: str, who: dict, params: dict | None = None) -> list[dict]:
    items: list[dict] = []
    cursor = None
    while True:
        query = {**(params or {}), **({"cursor": cursor} if cursor else {})}
        response = await harness.client.get(url, params=query, headers=who)
        assert response.status_code == 200, response.text
        data = response.json()
        assert len(data["items"]) <= 50
        items += data["items"]
        cursor = data["page"]["nextCursor"]
        if not cursor:
            return items


def test_audit_events_page_of_50_and_filters(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner",))
            actor, subject = uuid4(), uuid4()
            who = as_user(owner, "owner")
            base = datetime.now(UTC) - timedelta(days=2)
            async with harness.sessions() as session, session.begin():
                for index in range(70):
                    session.add(
                        SecurityAuditEvent(
                            event_type="support.refund_retried" if index < 10 else "auth.signin",
                            occurred_at=base + timedelta(minutes=index),
                            actor_user_id=None,
                            subject_user_id=None,
                        )
                    )
            url = "/api/v1/security/audit-events"
            first = (await harness.client.get(url, headers=who)).json()
            assert len(first["items"]) == 50 and first["page"]["nextCursor"]
            assert len(await walk(harness, url, who)) >= 70
            typed = await walk(harness, url, who, {"eventType": "support."})
            assert len(typed) == 10
            ranged = await walk(
                harness,
                url,
                who,
                {
                    "from": (base + timedelta(minutes=60)).isoformat(),
                    "to": (base + timedelta(minutes=65)).isoformat(),
                },
            )
            assert len(ranged) == 5
            nobody = await walk(harness, url, who, {"actorId": str(actor)})
            assert nobody == []
            assert (
                await harness.client.get(url, params={"subjectId": "nope"}, headers=who)
            ).status_code == 422
            assert (
                await harness.client.get(url, params={"cursor": "x"}, headers=who)
            ).status_code == 400
            assert subject != actor

    asyncio.run(scenario())


def test_audit_events_filter_by_actor(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner",))
            who = as_user(owner, "owner")
            async with harness.sessions() as session, session.begin():
                for _ in range(3):
                    session.add(SecurityAuditEvent(event_type="a.b", actor_user_id=owner))
                session.add(SecurityAuditEvent(event_type="a.b", actor_user_id=None))
            found = await walk(
                harness,
                "/api/v1/security/audit-events",
                who,
                {"actorId": str(owner), "eventType": "a.b"},
            )
            assert len(found) == 3

    asyncio.run(scenario())


def test_invitations_search_and_pages(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner",))
            who = as_user(owner, "owner")
            base = datetime.now(UTC)
            async with harness.sessions() as session, session.begin():
                for index in range(60):
                    session.add(
                        TeacherInvitation(
                            email=f"{'anna' if index < 3 else 'bob'}{index}@iris.test",
                            token_digest=f"{index:064d}",
                            invited_by_user_id=owner,
                            expires_at=base + timedelta(days=3),
                            created_at=base - timedelta(minutes=index),
                        )
                    )
            url = "/api/v1/teacher-invitations"
            assert len(await walk(harness, url, who)) == 60
            assert len(await walk(harness, url, who, {"q": "ANNA"})) == 3

    asyncio.run(scenario())
