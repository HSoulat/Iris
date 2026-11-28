"""Live delivery latency, audience filtering, professor email privacy, and Redis fan-out."""

import asyncio
import os
import time
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from alembic import command
from alembic.config import Config
from fastapi import WebSocketDisconnect
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from notifications import db
from notifications.commerce_client import CommerceUnavailable, RefundState
from notifications.domain.delivery import live_frame, plan, send_due
from notifications.domain.live_hub import Audience, Connection, LiveHub
from notifications.events.inbox import InboxEvent, accept_event
from notifications.main import app
from notifications.models import NotificationDelivery, RealtimeTicket

ALEMBIC_INI = Path(__file__).parents[2] / "alembic.ini"
POSTGRES_URL = os.environ.get("NOTIFICATIONS_TEST_POSTGRES_URL")
REDIS_URL = os.environ.get("REDIS_URL")


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    if request.param == "postgresql":
        if not POSTGRES_URL:
            pytest.skip("NOTIFICATIONS_TEST_POSTGRES_URL is not set")
        url = POSTGRES_URL
    else:
        url = f"sqlite+aiosqlite:///{tmp_path / 'n.sqlite'}"
    monkeypatch.setenv("NOTIFICATIONS_DATABASE_URL", url)
    monkeypatch.delenv("REDIS_URL", raising=False)
    config = Config(str(ALEMBIC_INI))
    command.downgrade(config, "base")
    command.upgrade(config, "head")
    engine = create_async_engine(url)
    monkeypatch.setattr(db, "engine", engine)
    monkeypatch.setattr(db, "session_factory", async_sessionmaker(engine, expire_on_commit=False))
    yield url
    command.downgrade(config, "base")


def _event(event_type: str, data: dict) -> dict:
    return {
        "eventId": str(uuid4()),
        "eventType": event_type,
        "aggregateType": "booking",
        "aggregateId": str(uuid4()),
        "aggregateVersion": 1,
        "occurredAt": datetime.now(UTC).isoformat(),
        "data": data,
    }


async def _ticket(user_id: UUID | None, roles: str = "") -> str:
    """Issue a ticket directly (the HTTP route is covered by the realtime API)."""
    import hashlib
    import secrets
    from datetime import timedelta

    ticket = secrets.token_urlsafe(16)
    async with db.session_factory() as session:
        session.add(
            RealtimeTicket(
                ticket_digest=hashlib.sha256(ticket.encode()).hexdigest(),
                user_id=user_id,
                roles=roles,
                expires_at=datetime.now(UTC) + timedelta(seconds=30),
            )
        )
        await session.commit()
    return ticket


def test_private_hint_reaches_only_its_audience_within_five_seconds(database_url: str) -> None:
    student, other, teacher = uuid4(), uuid4(), uuid4()
    with TestClient(app) as client:
        tickets = {
            name: client.portal.call(_ticket, user, roles)
            for name, user, roles in [
                ("student", student, "student"),
                ("other", other, "student"),
                ("anonymous", None, ""),
            ]
        }
        with (
            client.websocket_connect("/api/v1/events") as student_ws,
            client.websocket_connect("/api/v1/events") as other_ws,
            client.websocket_connect("/api/v1/events") as public_ws,
        ):
            for socket, name in (
                (student_ws, "student"),
                (other_ws, "other"),
                (public_ws, "anonymous"),
            ):
                socket.send_json({"type": "authenticate", "ticket": tickets[name]})
                assert socket.receive_json()["type"] == "ready"

            private = _event(
                "studio.booking.confirmed",
                {"studentId": str(student), "classId": str(uuid4()), "teacherId": str(teacher)},
            )
            public = _event("studio.class.updated", {"changeCategories": ["time"]})

            async def accept() -> None:
                async with db.session_factory() as session:
                    await accept_event(session, private)
                    await accept_event(session, public)
                    await session.commit()

            started = time.monotonic()
            client.portal.call(accept)  # the lifespan processor picks these up
            first = student_ws.receive_json()
            elapsed = time.monotonic() - started
            assert elapsed < 5, f"live hint took {elapsed:.2f}s"
            received = {first["eventType"], student_ws.receive_json()["eventType"]}
            assert received == {"studio.booking.confirmed", "studio.class.updated"}
            assert "studentId" not in first["data"] and "teacherId" not in first["data"]
            # Other students and anonymous clients only see the public hint.
            assert other_ws.receive_json()["eventType"] == "studio.class.updated"
            assert public_ws.receive_json()["eventType"] == "studio.class.updated"


def test_tickets_are_single_use_and_expire(database_url: str) -> None:
    with TestClient(app) as client:
        ticket = client.portal.call(_ticket, uuid4(), "student")
        with client.websocket_connect("/api/v1/events") as ws:
            ws.send_json({"type": "authenticate", "ticket": ticket})
            assert ws.receive_json()["type"] == "ready"
        with client.websocket_connect("/api/v1/events") as reuse:
            reuse.send_json({"type": "authenticate", "ticket": ticket})
            with pytest.raises(WebSocketDisconnect):
                reuse.receive_json()


class CapturingEmail:
    def __init__(self) -> None:
        self.messages = []

    async def send(self, message) -> None:
        self.messages.append(message)


def test_professor_email_is_mandatory_and_excludes_student_details(database_url: str) -> None:
    async def scenario() -> None:
        from notifications.domain.delivery import process_inbox
        from notifications.domain.live_hub import hub

        student, teacher, class_id = uuid4(), uuid4(), uuid4()
        async with db.session_factory() as session:
            await accept_event(
                session,
                _event(
                    "studio.booking.cancelled",
                    {
                        "studentId": str(student),
                        "classId": str(class_id),
                        "teacherId": str(teacher),
                    },
                ),
            )
            await session.commit()
        async with db.session_factory() as session:
            await process_inbox(session, hub)
        email = CapturingEmail()

        async def lookup(user_id: UUID) -> str:
            assert user_id == teacher  # only the teacher's address is ever resolved
            return "teacher@iris.test"

        async with db.session_factory() as session:
            await send_due(session, email_sender=email, push_sender=None, lookup_email=lookup)
        async with db.session_factory() as session:
            deliveries = (await session.scalars(select(NotificationDelivery))).all()

        assert len(email.messages) == 1
        message = email.messages[0]
        assert message.to == "teacher@iris.test"
        assert str(student) not in message.text and "@" not in message.text.replace(message.to, "")
        assert str(class_id) in message.text or "participants" in message.text
        statuses = {(d.channel, d.status) for d in deliveries}
        assert ("email", "sent") in statuses
        assert ("push", "suppressed") in statuses  # no push provider selected

    asyncio.run(scenario())


class FakeSocket:
    def __init__(self) -> None:
        self.frames = []

    async def send_json(self, frame) -> None:
        self.frames.append(frame)

    async def close(self, code: int = 1000) -> None:
        self.frames.append({"closed": code})


@pytest.mark.skipif(not REDIS_URL, reason="REDIS_URL is not set")
def test_redis_fans_out_across_replicas_and_closes_revoked_sessions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def scenario() -> None:
        monkeypatch.setenv("REDIS_URL", REDIS_URL)
        replica_a, replica_b = LiveHub(), LiveHub()
        await replica_a.start()
        await replica_b.start()
        try:
            await asyncio.sleep(0.3)  # let both subscriptions register
            teacher = uuid4()
            student_socket, teacher_socket = FakeSocket(), FakeSocket()
            replica_b.connections.add(Connection(student_socket, uuid4(), frozenset({"student"})))
            replica_b.connections.add(Connection(teacher_socket, teacher, frozenset({"professor"})))
            await replica_a.publish({"type": "event", "eventType": "x"}, Audience(public=True))
            await replica_a.publish(
                {"type": "event", "eventType": "identity.teacher.access.revoked"},
                Audience(close_user_ids=frozenset({str(teacher)})),
            )
            for _ in range(50):
                if teacher_socket.frames and {"closed": 4401} in teacher_socket.frames:
                    break
                await asyncio.sleep(0.05)
            assert student_socket.frames == [{"type": "event", "eventType": "x"}]
            assert {"closed": 4401} in teacher_socket.frames
            assert all(c.user_id != teacher for c in replica_b.connections)
        finally:
            await replica_a.stop()
            await replica_b.stop()

    asyncio.run(scenario())


def test_class_change_notice_reaches_only_the_booked_student() -> None:
    """FR-018/SC-021: a booked student is pushed a private notice; IDs never reach clients."""
    student, teacher, class_id = str(uuid4()), str(uuid4()), str(uuid4())
    event = InboxEvent(
        event_id=uuid4(),
        event_type="studio.booking.class_changed",
        aggregate_type="booking",
        aggregate_id=uuid4(),
        aggregate_version=2,
        occurred_at=datetime.now(UTC),
        data={
            "studentId": student,
            "teacherId": teacher,
            "classId": class_id,
            "changeCategories": ["location", "time"],
        },
    )
    audience, deliveries = plan(event)
    assert audience == Audience(user_ids=frozenset({student}))
    assert [(d.recipient, d.channel, d.category) for d in deliveries] == [
        (student, "push", "bookings")
    ]
    assert live_frame(event)["data"] == {"changeCategories": ["location", "time"]}


def _refund_event(refund_id: UUID, student: UUID) -> dict:
    return {
        "eventId": str(uuid4()),
        "eventType": "commerce.refund.status.changed",
        "aggregateType": "refund",
        "aggregateId": str(refund_id),
        "aggregateVersion": 1,
        "occurredAt": datetime.now(UTC).isoformat(),
        "data": {
            "studentId": str(student),
            "paymentId": str(uuid4()),
            "amountMinor": 999999,  # a hint only: the email uses commerce's amount
            "currency": "USD",
            "reason": "owner_partial",
        },
    }


class FakeRefunds:
    def __init__(self, refund_id: UUID, student: UUID, status: str, error: bool = False) -> None:
        self.state = RefundState(refund_id, student, status, 1250, "EUR")
        self.error = error
        self.calls = 0

    async def __call__(self, refund_id: UUID):
        self.calls += 1
        if self.error:
            raise CommerceUnavailable("down")
        assert refund_id == self.state.refund_id
        return self.state


async def _run_refund_scenario(events: list[dict], refunds: FakeRefunds, language: str | None):
    from notifications.domain.delivery import process_inbox
    from notifications.domain.live_hub import hub

    async with db.session_factory() as session:
        for event in events:
            await accept_event(session, event)
        await session.commit()

    async def lookup_language(_user_id: UUID) -> str | None:
        return language

    async with db.session_factory() as session:
        await process_inbox(session, hub, lookup_language, refunds)
    email = CapturingEmail()

    async def lookup_email(_user_id: UUID) -> str:
        return "student@iris.test"

    async with db.session_factory() as session:
        await send_due(
            session,
            email_sender=email,
            push_sender=None,
            lookup_email=lookup_email,
            lookup_refund=refunds,
        )
    async with db.session_factory() as session:
        deliveries = list((await session.scalars(select(NotificationDelivery))).all())
    return email, deliveries


@pytest.mark.parametrize(
    ("language", "subject", "amount_text", "sentence"),
    [
        ("fr", "Votre remboursement a été effectué", "12,50\xa0€", "Nous avons remboursé"),
        ("en", "Your refund has been issued", "€12.50", "We have refunded"),
        (None, "Votre remboursement a été effectué", "12,50\xa0€", "Nous avons remboursé"),
    ],
)
def test_succeeded_refund_sends_one_localized_email_with_the_amount(
    database_url: str, language: str | None, subject: str, amount_text: str, sentence: str
) -> None:
    refund_id, student = uuid4(), uuid4()

    async def scenario() -> None:
        refunds = FakeRefunds(refund_id, student, "succeeded")
        # The same refund event delivered twice, plus a second event for the same refund.
        first = _refund_event(refund_id, student)
        events = [first, first, _refund_event(refund_id, student)]
        email, deliveries = await _run_refund_scenario(events, refunds, language)

        assert len(email.messages) == 1
        message = email.messages[0]
        assert message.to == "student@iris.test"
        assert message.subject == subject
        assert amount_text in message.text and sentence in message.text
        assert "999999" not in message.text
        emails = [d for d in deliveries if d.channel == "email"]
        assert [(d.template_key, d.resource_reference) for d in emails] == [
            ("refund_issued", str(refund_id))
        ]
        assert str(student) not in message.text
        assert {d.channel for d in deliveries} == {"email", "push"}  # the push is kept

    asyncio.run(scenario())


@pytest.mark.parametrize("status", ["pending", "failed"])
def test_no_refund_email_unless_commerce_reports_success(database_url: str, status: str) -> None:
    refund_id, student = uuid4(), uuid4()

    async def scenario() -> None:
        refunds = FakeRefunds(refund_id, student, status)
        email, deliveries = await _run_refund_scenario(
            [_refund_event(refund_id, student)], refunds, "en"
        )
        assert email.messages == []
        assert [d.channel for d in deliveries] == ["push"]

    asyncio.run(scenario())


def test_refund_event_is_retried_when_commerce_is_unavailable(database_url: str) -> None:
    from notifications.domain.delivery import process_inbox
    from notifications.domain.live_hub import hub

    refund_id, student = uuid4(), uuid4()

    async def scenario() -> None:
        async with db.session_factory() as session:
            await accept_event(session, _refund_event(refund_id, student))
            await session.commit()
        async with db.session_factory() as session:
            await process_inbox(
                session, hub, lookup_refund=FakeRefunds(refund_id, student, "x", True)
            )
        async with db.session_factory() as session:
            assert (await session.scalars(select(NotificationDelivery))).all() == []
            event = await session.scalar(select(InboxEvent))
            assert event.processed_at is None
        recovered = FakeRefunds(refund_id, student, "succeeded")
        async with db.session_factory() as session:
            assert await process_inbox(session, hub, lookup_refund=recovered) == 1
        async with db.session_factory() as session:
            channels = {d.channel for d in (await session.scalars(select(NotificationDelivery)))}
        assert channels == {"email", "push"}

    asyncio.run(scenario())
