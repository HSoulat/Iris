"""Owner support actions (FR-055 to FR-058, US4 AS10, AS11): audited first, owner only."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fixtures.booking_api import add_class, booking_api, headers, key, migrated_url
from sqlalchemy import select

from studio.api.support_actions import get_audit
from studio.domain.settlement_dispatch import dispatch_due
from studio.identity_directory import AuditUnavailable
from studio.main import app
from studio.models import Booking, SettlementRequest, SupportActionRecord, WaitlistEntry
from studio.observability import registry


def _actions(kind: str, outcome: str) -> float:
    labels = {"kind": kind, "outcome": outcome}
    return registry.get_sample_value("iris_studio_support_actions_total", labels) or 0.0


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


class RecordingAudit:
    def __init__(self, fail: bool = False) -> None:
        self.events: list[str] = []
        self.fail = fail

    async def record_audit(self, event_type, *, actor_id, request_id, metadata) -> None:
        if self.fail:
            raise AuditUnavailable("down")
        self.events.append(event_type)


def use_audit(audit: RecordingAudit) -> None:
    app.dependency_overrides[get_audit] = lambda: audit


OWNER = uuid4()


def owner(extra: dict | None = None) -> dict[str, str]:
    return {**headers(OWNER, roles="owner"), **(extra or {})}


async def _confirmed_paid(sessions, class_id: UUID) -> UUID:
    async with sessions() as session, session.begin():
        booking = Booking(
            class_session_id=class_id,
            student_user_id=uuid4(),
            status="confirmed",
            price_minor=1500,
            currency="EUR",
            settlement_type="payment",
            payment_reference=uuid4(),
            idempotency_key=uuid4().hex,
            confirmed_at=datetime.now(UTC),
        )
        session.add(booking)
    return booking.id


def test_cancel_for_student_follows_the_rule_or_refunds_anyway(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            audit = RecordingAudit()
            use_audit(audit)
            soon = await add_class(sessions, price_minor=1500, starts_in=timedelta(hours=5))
            normal = await _confirmed_paid(sessions, soon)
            done = _actions("booking_cancel", "done")
            response = await client.post(
                f"/api/v1/admin/bookings/{normal}/cancel",
                json={"reason": "Student called"},
                headers=owner(),
            )
            assert response.status_code == 200, response.text
            assert response.json()["cancellationOutcome"] == "no_refund_within_24_hours"
            assert audit.events == ["support.booking_cancelled"]
            assert _actions("booking_cancel", "done") - done == 1

            override = await _confirmed_paid(sessions, soon)
            response = await client.post(
                f"/api/v1/admin/bookings/{override}/cancel",
                json={"reason": "Injury", "refundOverride": True},
                headers=owner(),
            )
            assert response.json()["cancellationOutcome"] == "refund_requested"
            assert audit.events[-2:] == ["support.booking_cancelled", "support.refund_override"]
            async with sessions() as session:
                settlement = await session.scalar(
                    select(SettlementRequest).where(SettlementRequest.booking_id == override)
                )
                assert settlement.compensation == "refund_payment"
                assert settlement.policy_override is True
                record = await session.scalar(
                    select(SupportActionRecord).where(SupportActionRecord.target_id == override)
                )
                assert (record.kind, record.refund_override, record.reason) == (
                    "booking_cancelled",
                    True,
                    "Injury",
                )

            class Commerce:
                def __init__(self) -> None:
                    self.payloads = []

                async def post_json(self, path, payload, **_):
                    self.payloads.append(payload)

            commerce = Commerce()
            async with sessions() as session:
                await dispatch_due(session, commerce)
            assert any(p["policyOverride"] is True for p in commerce.payloads)

    asyncio.run(scenario())


def test_failed_audit_changes_nothing_and_roles_are_enforced(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            class_id = await add_class(sessions, price_minor=1500)
            booking = await _confirmed_paid(sessions, class_id)
            use_audit(RecordingAudit(fail=True))
            path = f"/api/v1/admin/bookings/{booking}/cancel"
            unavailable = _actions("booking_cancel", "audit_unavailable")
            failed = await client.post(path, json={"reason": "x"}, headers=owner())
            assert failed.status_code == 503
            assert _actions("booking_cancel", "audit_unavailable") - unavailable == 1
            async with sessions() as session:
                assert (await session.get(Booking, booking)).status == "confirmed"
                assert (await session.scalars(select(SupportActionRecord))).all() == []

            use_audit(RecordingAudit())
            for role in ("professor", "student"):
                denied = await client.post(
                    path, json={"reason": "x"}, headers=headers(uuid4(), roles=role)
                )
                assert denied.status_code == 403
            for path in (
                f"/api/v1/admin/waitlist-entries/{uuid4()}/move",
                f"/api/v1/admin/waitlist-entries/{uuid4()}/offer",
                f"/api/v1/admin/pass-restorations/{uuid4()}/retry",
            ):
                denied = await client.post(
                    path,
                    json={"reason": "x", "position": 1},
                    headers=headers(uuid4(), roles="professor"),
                )
                assert denied.status_code == 403
            missing_reason = await client.post(path, json={"reason": ""}, headers=owner())
            assert missing_reason.status_code == 422

    asyncio.run(scenario())


def test_move_and_offer_on_the_waitlist(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            audit = RecordingAudit()
            use_audit(audit)
            class_id = await add_class(sessions, capacity=1)
            students = [uuid4() for _ in range(4)]
            entries = []
            for student in students:
                response = await client.post(
                    f"/api/v1/classes/{class_id}/bookings", headers=headers(student, key())
                )
                entries.append(response.json())
            waiting = [e["id"] for e in entries[1:]]  # the first got the only place

            full = await client.post(
                f"/api/v1/admin/waitlist-entries/{waiting[2]}/offer",
                json={"reason": "Regular"},
                headers=owner(),
            )
            assert full.status_code == 409

            moved = await client.post(
                f"/api/v1/admin/waitlist-entries/{waiting[2]}/move",
                json={"reason": "Medical priority", "position": 1},
                headers=owner(),
            )
            assert moved.status_code == 200, moved.text
            assert moved.json()["queuePosition"] == 1
            async with sessions() as session:
                rows = (
                    await session.scalars(
                        select(WaitlistEntry)
                        .where(WaitlistEntry.status == "waiting")
                        .order_by(WaitlistEntry.rank, WaitlistEntry.created_at)
                    )
                ).all()
                assert [str(r.id) for r in rows] == [waiting[2], waiting[0], waiting[1]]

            # Free the place: the student cancels, which promotes the head of the queue.
            first = await client.post(
                f"/api/v1/bookings/{entries[0]['id']}/cancel", headers=headers(students[0], key())
            )
            assert first.status_code == 200
            async with sessions() as session:
                offered = await session.get(WaitlistEntry, UUID(waiting[2]))
                assert offered.status == "offered"
            # Add a place so the owner can offer one directly to the last entry.
            async with sessions() as session, session.begin():
                from studio.models import ClassSession

                item = await session.get(ClassSession, class_id)
                item.capacity = 2
            direct = await client.post(
                f"/api/v1/admin/waitlist-entries/{waiting[1]}/offer",
                json={"reason": "Regular"},
                headers=owner(),
            )
            assert direct.status_code == 200, direct.text
            async with sessions() as session:
                skipped = await session.get(WaitlistEntry, UUID(waiting[0]))
                assert skipped.status == "waiting"  # skipped entries keep their places
                chosen = await session.get(WaitlistEntry, UUID(waiting[1]))
                assert (chosen.status, chosen.offered_by_owner) == ("offered", True)
            # Audit comes first (fail closed), so the refused offer on a full class is logged too.
            assert audit.events == [
                "support.waitlist_offered",
                "support.waitlist_moved",
                "support.waitlist_offered",
            ]

    asyncio.run(scenario())


def test_retry_failed_pass_restoration_keeps_the_key(database_url: str) -> None:
    async def scenario() -> None:
        async with booking_api(database_url) as (client, sessions):
            audit = RecordingAudit()
            use_audit(audit)
            async with sessions() as session, session.begin():
                failed = SettlementRequest(
                    booking_id=uuid4(),
                    reason="student_cancellation",
                    compensation="restore_pass_session",
                    idempotency_key="booking-cancel:abc",
                    status="failed",
                    attempts=12,
                )
                session.add(failed)
            path = f"/api/v1/admin/pass-restorations/{failed.id}/retry"
            response = await client.post(path, json={"reason": "Fixed"}, headers=owner())
            assert response.status_code == 200, response.text
            assert response.json()["status"] == "pending"
            again = await client.post(path, json={"reason": "Fixed"}, headers=owner())
            assert again.status_code == 409  # only failed restorations can be retried
            async with sessions() as session:
                row = await session.get(SettlementRequest, failed.id)
                assert (row.idempotency_key, row.attempts) == ("booking-cancel:abc", 0)
            assert audit.events[0] == "support.restoration_retried"

    asyncio.run(scenario())
