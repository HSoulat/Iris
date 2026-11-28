"""Invitation, privileged idle timeout, revocation, and audit retention (US3, FR-017–FR-020)."""

import asyncio
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from fixtures.identity_api import STUDIO_ID, as_user, identity_api, migrated_url
from sqlalchemy import func, select

from identity.domain.security_audit import purge_expired, record_audit
from identity.domain.student_accounts import bearer_status
from identity.models.accounts import (
    ApplicationSession,
    RoleAssignment,
    SecurityAuditEvent,
    TeacherInvitation,
    User,
)


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


def _token(response) -> str:
    return response.json()["invitationToken"]


def test_invitation_is_owner_only_single_use_and_email_bound(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner",))
            invitee = await harness.add_user("prof@iris.test")
            stranger = await harness.add_user("other@iris.test")

            denied = await harness.client.post(
                "/api/v1/teacher-invitations",
                json={"email": "prof@iris.test"},
                headers=as_user(stranger, "student", uuid4().hex),
            )
            assert denied.status_code == 403

            issued = await harness.client.post(
                "/api/v1/teacher-invitations",
                json={"email": "Prof@Iris.test"},
                headers=as_user(owner, "owner", uuid4().hex),
            )
            assert issued.status_code == 201
            assert issued.json()["status"] == "pending"
            assert issued.json()["email"] == "prof@iris.test"
            token = _token(issued)

            second = await harness.client.post(
                "/api/v1/teacher-invitations",
                json={"email": "someone@iris.test"},
                headers=as_user(owner, "owner", uuid4().hex),
            )
            assert second.status_code == 409  # one professor slot, already invited

            wrong_email = await harness.client.post(
                "/api/v1/teacher-invitations/accept",
                json={"invitationToken": token},
                headers=as_user(stranger, "student"),
            )
            assert wrong_email.status_code == 410

            accepted = await harness.client.post(
                "/api/v1/teacher-invitations/accept",
                json={"invitationToken": token},
                headers=as_user(invitee, "student"),
            )
            assert accepted.status_code == 200
            assert accepted.json()["status"] == "accepted"

            replay = await harness.client.post(
                "/api/v1/teacher-invitations/accept",
                json={"invitationToken": token},
                headers=as_user(invitee, "student"),
            )
            assert replay.status_code == 410

            async with harness.sessions() as session:
                roles = set(
                    await session.scalars(
                        select(RoleAssignment.role).where(
                            RoleAssignment.user_id == invitee, RoleAssignment.status == "active"
                        )
                    )
                )
                stored = (await session.scalars(select(TeacherInvitation))).one()
                audit = list(await session.scalars(select(SecurityAuditEvent.event_type)))
            assert roles == {"student", "professor"}
            assert token not in stored.token_digest
            assert audit.count("teacher_invitation.rejected") == 2
            assert "teacher_invitation.accepted" in audit

    asyncio.run(scenario())


def test_expired_invitation_cannot_be_accepted(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner",))
            invitee = await harness.add_user("prof@iris.test")
            issued = await harness.client.post(
                "/api/v1/teacher-invitations",
                json={"email": "prof@iris.test"},
                headers=as_user(owner, "owner", uuid4().hex),
            )
            async with harness.sessions() as session, session.begin():
                invitation = (await session.scalars(select(TeacherInvitation))).one()
                invitation.expires_at = datetime.now(UTC) - timedelta(seconds=1)
            response = await harness.client.post(
                "/api/v1/teacher-invitations/accept",
                json={"invitationToken": _token(issued)},
                headers=as_user(invitee, "student"),
            )
            assert response.status_code == 410

    asyncio.run(scenario())


@pytest.mark.parametrize(("idle", "privileged"), [(14, True), (16, False)])
def test_privileged_roles_lapse_after_15_minutes_idle(
    database_url: str, idle: int, privileged: bool
) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            professor = await harness.add_user("prof@iris.test", ("student", "professor"))
            await harness.add_session(professor, idle_for=timedelta(minutes=idle))
            async with harness.sessions() as session:
                status = await bearer_status(
                    session,
                    identity_subject=f"sub-{professor}",
                    provider_session_id="sid-1",
                    studio_id=STUDIO_ID,
                )
                await session.commit()
            assert status.active
            assert ("professor" in status.roles) is privileged
            assert "student" in status.roles
            assert (status.mfa_authenticated_at is not None) is privileged

    asyncio.run(scenario())


def test_revocation_disables_access_immediately_and_completes_after_classes(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner",))
            professor = await harness.add_user("prof@iris.test", ("professor",), name="Maya")
            await harness.add_session(professor, idle_for=timedelta(minutes=1))
            harness.studio.unresolved = [{"id": str(uuid4()), "title": "Flow"}]

            started = await harness.client.post(
                f"/api/v1/teacher-revocations/{professor}/start", headers=as_user(owner, "owner")
            )
            assert started.status_code == 200
            assert started.json()["signInDisabled"] is True
            assert len(started.json()["unresolvedClasses"]) == 1

            async with harness.sessions() as session:
                status = await bearer_status(
                    session,
                    identity_subject=f"sub-{professor}",
                    provider_session_id="sid-1",
                    studio_id=STUDIO_ID,
                )
                revoked = await session.scalar(
                    select(func.count()).where(
                        ApplicationSession.user_id == professor,
                        ApplicationSession.revoked_at.is_not(None),
                    )
                )
            assert status.active is False  # existing tokens stop working at once
            assert revoked == 1

            # The public schedule keeps the name while classes are being resolved.
            public = await harness.client.get(
                "/api/v1/public/teachers",
                params={"studioId": str(STUDIO_ID), "ids": str(professor)},
            )
            assert [item["displayName"] for item in public.json()["items"]] == ["Maya"]

            blocked = await harness.client.post(
                f"/api/v1/teacher-revocations/{professor}/complete",
                headers=as_user(owner, "owner"),
            )
            assert blocked.status_code == 409

            # Blocked while booked classes remain: unbooked ones are not touched yet.
            assert not any(
                path.endswith("cancel-unbooked-classes") for path, _ in harness.studio.calls
            )

            harness.studio.unresolved = []
            completed = await harness.client.post(
                f"/api/v1/teacher-revocations/{professor}/complete",
                headers=as_user(owner, "owner"),
            )
            assert completed.status_code == 200
            # FR-019: completing cancels the professor's unbooked future classes in Studio.
            assert (
                f"/internal/v1/studio/teachers/{professor}/cancel-unbooked-classes",
                "studio.teachers.offboard",
            ) in harness.studio.calls
            public = await harness.client.get(
                "/api/v1/public/teachers",
                params={"studioId": str(STUDIO_ID), "ids": str(professor)},
            )
            assert public.json()["items"] == []
            async with harness.sessions() as session:
                user = await session.get(User, professor)
                events = list(await session.scalars(select(SecurityAuditEvent.event_type)))
            assert user.status == "disabled"  # history retained, account kept
            assert {"teacher_revocation.started", "teacher_revocation.completed"} <= set(events)

    asyncio.run(scenario())


def test_professor_cannot_revoke_or_read_audit(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner",))
            professor = await harness.add_user("prof@iris.test", ("professor",))
            revoke = await harness.client.post(
                f"/api/v1/teacher-revocations/{owner}/start",
                headers=as_user(professor, "professor"),
            )
            assert revoke.status_code == 403
            audit = await harness.client.get(
                "/api/v1/security/audit-events", headers=as_user(professor, "professor")
            )
            assert audit.status_code == 403
            no_mfa = await harness.client.get(
                "/api/v1/security/audit-events",
                headers={**as_user(owner, "owner"), "X-Test-No-MFA": "1"},
            )
            assert no_mfa.status_code == 403
            allowed = await harness.client.get(
                "/api/v1/security/audit-events", headers=as_user(owner, "owner")
            )
            assert allowed.status_code == 200

    asyncio.run(scenario())


def test_audit_events_are_redacted_and_purged_after_12_months(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            now = datetime.now(UTC)
            async with harness.sessions() as session:
                await record_audit(
                    session,
                    "sign_in.failed",
                    metadata={"invitation_token": "secret", "reason": "bad", "recovery_code": "x"},
                    now=now - timedelta(days=366),
                )
                await record_audit(session, "sign_in.succeeded", now=now - timedelta(days=300))
                await session.commit()
            async with harness.sessions() as session:
                deleted = await purge_expired(session, now)
            async with harness.sessions() as session:
                remaining = (await session.scalars(select(SecurityAuditEvent))).all()
            assert deleted == 1
            assert [event.event_type for event in remaining] == ["sign_in.succeeded"]

            async with harness.sessions() as session:
                event = await record_audit(
                    session, "x", metadata={"api_token": "t", "password": "p", "ok": "yes"}
                )
                await session.commit()
            assert event.event_metadata == {"ok": "yes"}

    asyncio.run(scenario())


class _Response:
    def __init__(self, payload: dict) -> None:
        self._payload = payload

    def json(self) -> dict:
        return self._payload


class FakeNotifications:
    """Records invitation email requests; ``fail`` simulates an unreachable service."""

    def __init__(self, status: str = "sent", fail: bool = False) -> None:
        self.calls: list[tuple[str, dict, str]] = []
        self.status = status
        self.fail = fail

    async def post_json(self, path, payload, *, operation, expected_statuses, request_id=None):
        if self.fail:
            raise RuntimeError("notifications unavailable")
        self.calls.append((path, payload, operation))
        return _Response({"status": self.status})


@pytest.mark.parametrize(
    ("notifications", "expected"),
    [
        (FakeNotifications(), "sent"),
        (FakeNotifications(status="not_configured"), "not_configured"),
        (FakeNotifications(fail=True), "unavailable"),
    ],
)
def test_invitation_link_is_emailed_through_notifications(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, notifications, expected: str
) -> None:
    """FR-009: the owner invites by email; the invitation stands even if email fails."""
    from identity.main import app

    url = next(migrated_url("sqlite", tmp_path, monkeypatch))
    monkeypatch.setenv("IRIS_WEB_BASE_URL", "https://iris.example.test")
    monkeypatch.setattr(app.state, "notifications_client", notifications, raising=False)

    async def scenario() -> None:
        async with identity_api(url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner",))
            issued = await harness.client.post(
                "/api/v1/teacher-invitations",
                json={"email": "Prof@Iris.test"},
                headers=as_user(owner, "owner", uuid4().hex),
            )
            assert issued.status_code == 201
            body = issued.json()
            assert body["emailDelivery"] == expected
            assert body["acceptUrl"].startswith(
                "https://iris.example.test/invitations/accept#token="
            )
            assert body["invitationToken"] is None
            if not notifications.fail:
                [(path, payload, operation)] = notifications.calls
                assert path == "/internal/v1/invitation-emails"
                assert operation == "notifications.invitation_email.send"
                assert payload == {
                    "email": "prof@iris.test",
                    "acceptUrl": body["acceptUrl"],
                    "expiresAt": body["expiresAt"],
                }

    asyncio.run(scenario())


def test_owner_lists_teacher_accounts_with_offboarding_state(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner",), name="Olga")
            professor = await harness.add_user("prof@iris.test", ("professor",), name="Paul")
            await harness.add_user("student@iris.test", name="Sam")

            denied = await harness.client.get(
                "/api/v1/security/teachers", headers=as_user(professor, "professor")
            )
            assert denied.status_code == 403

            listed = await harness.client.get(
                "/api/v1/security/teachers", headers=as_user(owner, "owner")
            )
            assert listed.status_code == 200
            assert listed.json()["items"] == [
                {
                    "id": str(professor),
                    "displayName": "Paul",
                    "email": "prof@iris.test",
                    "role": "professor",
                    "status": "active",
                },
                {
                    "id": str(owner),
                    "displayName": "Olga",
                    "email": "owner@iris.test",
                    "role": "owner",
                    "status": "active",
                },
            ]

            started = await harness.client.post(
                f"/api/v1/teacher-revocations/{professor}/start",
                headers=as_user(owner, "owner"),
            )
            assert started.status_code == 200
            listed = await harness.client.get(
                "/api/v1/security/teachers", headers=as_user(owner, "owner")
            )
            statuses = {item["id"]: item["status"] for item in listed.json()["items"]}
            assert statuses == {str(professor): "revoking", str(owner): "active"}

    asyncio.run(scenario())


def test_invitation_link_locks_after_20_rejections_until_owner_unlocks(database_url: str) -> None:
    """FR-022/SC-029: a guessed or misused link is locked; a locked link looks unknown."""

    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner",))
            invitee = await harness.add_user("prof@iris.test")
            strangers = [await harness.add_user(f"s{n}@iris.test") for n in range(3)]
            issued = await harness.client.post(
                "/api/v1/teacher-invitations",
                json={"email": "prof@iris.test"},
                headers=as_user(owner, "owner", uuid4().hex),
            )
            token = _token(issued)

            async def accept(user):
                return await harness.client.post(
                    "/api/v1/teacher-invitations/accept",
                    json={"invitationToken": token},
                    headers=as_user(user, "student"),
                )

            for attempt in range(20):
                assert (await accept(strangers[attempt % 3])).status_code == 410
            locked = await accept(invitee)
            unknown = await harness.client.post(
                "/api/v1/teacher-invitations/accept",
                json={"invitationToken": "x" * 32},
                headers=as_user(invitee, "student"),
            )
            assert (locked.status_code, locked.json()["detail"]) == (
                unknown.status_code,
                unknown.json()["detail"],
            )

            denied = await harness.client.get(
                "/api/v1/teacher-invitations", headers=as_user(strangers[0], "professor")
            )
            assert denied.status_code == 403
            listed = await harness.client.get(
                "/api/v1/teacher-invitations", headers=as_user(owner, "owner")
            )
            [item] = listed.json()["items"]
            assert item["status"] == "locked"
            assert "invitationToken" not in item and "acceptUrl" not in item

            unlocked = await harness.client.post(
                f"/api/v1/teacher-invitations/{item['id']}/unlock",
                headers=as_user(owner, "owner"),
            )
            assert unlocked.json()["status"] == "pending"
            assert (await accept(invitee)).status_code == 200

            async with harness.sessions() as session:
                events = list(
                    await session.execute(
                        select(SecurityAuditEvent.event_type, SecurityAuditEvent.event_metadata)
                    )
                )
            kinds = [kind for kind, _ in events]
            assert "teacher_invitation.locked" in kinds
            assert "teacher_invitation.unlocked" in kinds
            assert all(token not in str(metadata) for _, metadata in events)

    asyncio.run(scenario())


def test_invitation_attempts_are_throttled_per_account_and_address(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner",))
            invitee = await harness.add_user("prof@iris.test")
            guesser = await harness.add_user("guess@iris.test")
            issued = await harness.client.post(
                "/api/v1/teacher-invitations",
                json={"email": "prof@iris.test"},
                headers=as_user(owner, "owner", uuid4().hex),
            )

            async def accept(user, token):
                return await harness.client.post(
                    "/api/v1/teacher-invitations/accept",
                    json={"invitationToken": token},
                    headers=as_user(user, "student"),
                )

            for attempt in range(10):
                assert (await accept(guesser, f"guess-{attempt:027d}")).status_code == 400
            refused = await accept(guesser, _token(issued))
            assert refused.status_code == 429
            assert "try again later" in refused.json()["detail"].lower()

            # 20 more failures from other accounts bring the shared address to 30.
            others = [await harness.add_user(f"o{n}@iris.test") for n in range(4)]
            for attempt in range(20):
                assert (
                    await accept(others[attempt % 4], f"other-{attempt:027d}")
                ).status_code == 400
            assert (await accept(invitee, _token(issued))).status_code == 429

            async with harness.sessions() as session:
                throttles = list(
                    await session.scalars(
                        select(SecurityAuditEvent.event_metadata).where(
                            SecurityAuditEvent.event_type == "teacher_invitation.attempts_throttled"
                        )
                    )
                )
            assert [item.get("subject") for item in throttles] == ["account", "address"]

    asyncio.run(scenario())


def _active_roles(user_id):
    return select(RoleAssignment.role).where(
        RoleAssignment.user_id == user_id, RoleAssignment.status == "active"
    )


def test_accepting_an_invitation_also_grants_the_student_role(database_url: str) -> None:
    """T105: a teacher is also a customer; an existing student role is not duplicated."""

    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner", "student"))
            invitee = await harness.add_user("prof@iris.test", ())  # no role yet
            issued = await harness.client.post(
                "/api/v1/teacher-invitations",
                json={"email": "prof@iris.test"},
                headers=as_user(owner, "owner", uuid4().hex),
            )
            assert issued.status_code == 201  # the owner's student role is not a professor
            accepted = await harness.client.post(
                "/api/v1/teacher-invitations/accept",
                json={"invitationToken": _token(issued)},
                headers=as_user(invitee, "student"),
            )
            assert accepted.status_code == 200
            async with harness.sessions() as session:
                roles = list(await session.scalars(_active_roles(invitee)))
            assert sorted(roles) == ["professor", "student"]

    asyncio.run(scenario())


def test_staff_with_the_student_role_never_owe_the_agreement(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            staff = await harness.add_user("o@iris.test", ("owner", "student"))
            plain = await harness.add_user("s@iris.test", ("student",))
            await harness.add_session(staff, idle_for=timedelta(minutes=1))
            await harness.add_session(
                plain, idle_for=timedelta(minutes=1), provider_session_id="s2"
            )
            async with harness.sessions() as session:
                owner_status = await bearer_status(
                    session,
                    identity_subject=f"sub-{staff}",
                    provider_session_id="sid-1",
                    studio_id=STUDIO_ID,
                )
                student_status = await bearer_status(
                    session,
                    identity_subject=f"sub-{plain}",
                    provider_session_id="s2",
                    studio_id=STUDIO_ID,
                )
            assert student_status.agreement_acceptance_required is True  # control
            assert owner_status.agreement_acceptance_required is False
            assert {"owner", "student"} <= set(owner_status.roles)

    asyncio.run(scenario())


def test_revoking_a_professor_keeps_their_student_role(database_url: str) -> None:
    async def scenario() -> None:
        async with identity_api(database_url) as harness:
            owner = await harness.add_user("owner@iris.test", ("owner", "student"))
            professor = await harness.add_user("prof@iris.test", ("professor", "student"))
            harness.studio.unresolved = []
            headers = as_user(owner, "owner")
            started = await harness.client.post(
                f"/api/v1/teacher-revocations/{professor}/start", headers=headers
            )
            assert started.status_code == 200
            done = await harness.client.post(
                f"/api/v1/teacher-revocations/{professor}/complete", headers=headers
            )
            assert done.status_code == 200
            async with harness.sessions() as session:
                roles = list(await session.scalars(_active_roles(professor)))
            assert roles == ["student"]

    asyncio.run(scenario())
