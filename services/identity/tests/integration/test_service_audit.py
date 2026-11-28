"""Commerce and studio record finance and support audit events through identity (FR-034,
FR-058, research §4 and §14). Identity's security log stays the single audit record."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.identity_api import as_service, identity_api, migrated_url
from sqlalchemy import select

from identity.models.accounts import SecurityAuditEvent

PATH = "/internal/v1/security-audit-events"
OPERATION = "identity.audit.write"
ALLOWED = (
    "finance.report.downloaded",
    "finance.adjustment_recorded",
    "support.partial_refund",
    "support.refund_retried",
    "support.restoration_retried",
    "support.booking_cancelled",
    "support.refund_override",
    "support.waitlist_moved",
    "support.waitlist_offered",
    "appearance.published",
    "settings.vat_changed",  # FR-053: commerce records each VAT setting change
)


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


def _event(event_type: str, actor) -> dict:
    return {
        "eventType": event_type,
        "actorId": str(actor),
        "requestId": f"req-{event_type}",
        "metadata": {"reason": "Phoned the studio", "amount_minor": 500, "from_date": "2026-10-01"},
    }


@pytest.mark.parametrize("caller", ["commerce", "studio"])
def test_commerce_and_studio_record_each_allowlisted_event(database_url: str, caller: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner",))
            for event_type in ALLOWED:
                response = await harness.client.post(
                    PATH, json=_event(event_type, owner), headers=as_service(caller, OPERATION)
                )
                assert response.status_code == 201, (event_type, response.text)

            async with harness.sessions() as session:
                events = (
                    await session.scalars(
                        select(SecurityAuditEvent).order_by(SecurityAuditEvent.occurred_at)
                    )
                ).all()
            recorded = {event.event_type: event for event in events}
            assert set(ALLOWED).issubset(recorded)
            sample = recorded["support.partial_refund"]
            assert sample.actor_user_id == owner
            assert sample.request_id == "req-support.partial_refund"
            assert sample.event_metadata == {
                "reason": "Phoned the studio",
                "amount_minor": 500,
                "from_date": "2026-10-01",
                "caller": caller,
            }

    asyncio.run(scenario())


def test_other_callers_unknown_events_and_missing_tokens_are_refused(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            actor = uuid4()
            body = _event("support.refund_retried", actor)

            wrong_service = await harness.client.post(
                PATH, json=body, headers=as_service("notifications", OPERATION)
            )
            assert wrong_service.status_code == 403

            wrong_operation = await harness.client.post(
                PATH, json=body, headers=as_service("commerce", "identity.profiles.read")
            )
            assert wrong_operation.status_code == 403

            unknown = await harness.client.post(
                PATH,
                json=_event("teacher.role_granted", actor),
                headers=as_service("commerce", OPERATION),
            )
            assert unknown.status_code == 422

            anonymous = await harness.client.post(PATH, json=body)
            assert anonymous.status_code == 401

            async with harness.sessions() as session:
                assert (await session.scalars(select(SecurityAuditEvent))).all() == []

    asyncio.run(scenario())


def test_studio_records_appearance_publishing(database_url: str) -> None:
    """Feature 005 FR-002: studio logs each publish with integer versions only."""

    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner",))
            response = await harness.client.post(
                PATH,
                json={
                    "eventType": "appearance.published",
                    "actorId": str(owner),
                    "requestId": "req-publish",
                    "metadata": {"published_version": 2, "previous_version": 1},
                },
                headers=as_service("studio", OPERATION),
            )
            assert response.status_code == 201, response.text
            async with harness.sessions() as session:
                event = await session.scalar(select(SecurityAuditEvent))
            assert event.event_type == "appearance.published"
            assert event.actor_user_id == owner
            assert event.event_metadata == {
                "published_version": 2,
                "previous_version": 1,
                "caller": "studio",
            }

    asyncio.run(scenario())


STUDIO_ONLY = {
    "attendance.changed_after_window": {
        "classId": "c1",
        "changedCount": 2,
        "bookingIds": "b1,b2",
        "states": "attended,no_show",
    },
    "attendance.marks_cleared": {"classId": "c1", "clearedCount": 1, "bookingIds": "b1"},
    "location.deleted": {"locationId": "l1", "name": "Studio Nord"},
    "studio.languages_changed": {"secondaryLanguageEnabled": 1},
    "media.deleted": {"mediaId": "m1"},
}


def test_feature_007_events_are_studio_only_and_keep_details(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner",))
            for caller in ("commerce", "notifications"):
                for event_type, details in STUDIO_ONLY.items():
                    body = {**_event(event_type, owner), "metadata": details}
                    denied = await harness.client.post(
                        PATH, json=body, headers=as_service(caller, OPERATION)
                    )
                    assert denied.status_code == 403, (caller, event_type)
            async with harness.sessions() as session:
                assert (await session.scalars(select(SecurityAuditEvent))).all() == []

            for event_type, details in STUDIO_ONLY.items():
                body = {**_event(event_type, owner), "metadata": details}
                response = await harness.client.post(
                    PATH, json=body, headers=as_service("studio", OPERATION)
                )
                assert response.status_code == 201, (event_type, response.text)
            async with harness.sessions() as session:
                events = (await session.scalars(select(SecurityAuditEvent))).all()
            recorded = {event.event_type: event.event_metadata for event in events}
            for event_type, details in STUDIO_ONLY.items():
                assert recorded[event_type] == {**details, "caller": "studio"}

    asyncio.run(scenario())
