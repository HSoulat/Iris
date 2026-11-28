"""studio service observability."""

import asyncio
import logging
from uuid import uuid4

import pytest

# Imported at module level: importing ``studio.main`` configures logging, which replaces the
# root handlers, so it must happen before pytest installs its capture handler.
from fixtures.appearance import recording_audit
from fixtures.booking_api import booking_api, migrated_url
from fixtures.planning import teacher_headers


@pytest.mark.parametrize(
    ("environment", "switch", "expected"),
    [("development", "true", 1.0), ("test", "TRUE", 1.0), ("production", None, 0.0)],
)
def test_mfa_optional_gauge_reports_state(
    monkeypatch: pytest.MonkeyPatch, environment: str, switch: str | None, expected: float
) -> None:
    """Feature 014 (constitution VI): dashboards show where optional MFA is in effect."""
    from prometheus_client import generate_latest

    from studio.observability import registry

    monkeypatch.setenv("IRIS_ENV", environment)
    if switch is None:
        monkeypatch.delenv("IRIS_MFA_OPTIONAL", raising=False)
    else:
        monkeypatch.setenv("IRIS_MFA_OPTIONAL", switch)
    exposition = generate_latest(registry).decode()
    assert f'iris_mfa_optional_enabled{{service="studio"}} {expected}' in exposition


@pytest.fixture
def studio_url(tmp_path, monkeypatch: pytest.MonkeyPatch):
    """A migrated SQLite database. Migrating in a fixture keeps Alembic's logging setup out of
    the test call, where it would replace pytest's capture handler."""
    yield from migrated_url("sqlite", tmp_path, monkeypatch)


def test_appearance_logs_carry_versions_and_codes_only(
    studio_url: str, caplog: pytest.LogCaptureFixture
) -> None:
    """Feature 005 (T071): appearance events log integer versions, kinds, and codes; never a
    user's name or email, nor an uploaded file's name."""
    owner = teacher_headers(uuid4(), owner=True)
    draft = {
        "palette": {"kind": "preset", "presetId": "ocean"},
        "menu": [{"kind": "route", "id": key, "visible": True} for key in ("home", "schedule")],
        "homeSections": [
            {"key": key, "visible": True}
            for key in ["upcoming_classes", "teachers", "news", "practical_info"]
        ],
    }

    async def scenario() -> None:
        async with booking_api(studio_url) as (client, _sessions):
            # Alembic's fileConfig (run by the migration) disables existing loggers.
            logging.getLogger("studio.appearance").disabled = False
            saved = await client.put(
                "/api/v1/admin/appearance/draft", json=draft, headers=owner | {"If-Match": '"1"'}
            )
            assert saved.status_code == 200, saved.text
            with recording_audit():
                published = await client.post(
                    "/api/v1/admin/appearance/publish", headers=owner | {"If-Match": '"2"'}
                )
            assert published.status_code == 200, published.text
            rejected = await client.post(
                "/api/v1/admin/appearance/draft/logo",
                content=b"not an image",
                headers=owner
                | {
                    "If-Match": '"3"',
                    "Content-Type": "image/png",
                    "Content-Disposition": 'attachment; filename="jane.doe@example.com_logo.png"',
                },
            )
            assert rejected.status_code == 415

    with caplog.at_level(logging.DEBUG, logger="studio.appearance"):
        asyncio.run(scenario())

    records = {record.getMessage(): record for record in caplog.records}
    saved_record = records["appearance.draft_saved"]
    assert saved_record.version == 2
    published_record = records["appearance.published"]
    assert (published_record.published_version, published_record.previous_version) == (1, 0)
    assert all(
        isinstance(getattr(published_record, name), int)
        for name in ("published_version", "previous_version")
    )
    assert "appearance.upload_rejected" in records
    for record in caplog.records:
        if not record.getMessage().startswith("appearance."):
            continue
        rendered = str(vars(record))
        assert "jane.doe" not in rendered
        assert "example.com" not in rendered


def test_planning_logs_carry_request_ids_roles_and_counts_only(
    studio_url: str, caplog: pytest.LogCaptureFixture
) -> None:
    """Feature 004 (T091, research §11): ``planning.*`` events carry the request ID, the
    actor's role, and counts or outcomes; never a class title, name, email, or reason."""
    from datetime import UTC, datetime, timedelta

    boss = uuid4()
    owner = teacher_headers(boss, owner=True)
    first = datetime.now(UTC).date() + timedelta(days=8)
    secrets = ("Secret Flow", "Salle Mystère", "Raison privée", "jane.doe@example.com")

    async def scenario() -> None:
        async with booking_api(studio_url) as (client, _sessions):
            logging.getLogger("studio.planning").disabled = False
            room = await client.post(
                "/api/v1/admin/locations", json={"name": secrets[1]}, headers=owner
            )
            assert room.status_code == 201, room.text
            created = await client.post(
                "/api/v1/class-series",
                json={
                    "title": secrets[0],
                    "description": secrets[3],
                    "firstDate": first.isoformat(),
                    "startTime": "18:00",
                    "durationMinutes": 60,
                    "count": 3,
                    "capacity": 10,
                    "locationId": room.json()["id"],
                },
                headers=owner | {"Idempotency-Key": uuid4().hex, "X-Request-ID": "req-series-1"},
            )
            assert created.status_code == 201, created.text
            series_id = created.json()["series"]["id"]
            classes = created.json()["classes"]
            conflicts = await client.post(
                "/api/v1/admin/classes/conflicts",
                json={
                    "intervals": [
                        {"startsAt": classes[0]["startsAt"], "endsAt": classes[0]["endsAt"]}
                    ],
                    "teacherId": str(boss),
                },
                headers=owner,
            )
            assert conflicts.status_code == 200
            proposed = await client.post(
                f"/api/v1/class-series/{series_id}/cancel",
                json={
                    "fromClassId": classes[1]["id"],
                    "fromClassVersion": 1,
                    "reason": secrets[2],
                    "acknowledgeAffectedStudents": True,
                },
                headers=owner | {"Idempotency-Key": uuid4().hex},
            )
            assert proposed.status_code == 201, proposed.text
            confirmed = await client.post(
                f"/api/v1/class-series/{series_id}/change-proposals/"
                f"{proposed.json()['id']}/confirm",
                headers=owner,
            )
            assert confirmed.status_code == 200, confirmed.text

    with caplog.at_level(logging.INFO, logger="studio.planning"):
        asyncio.run(scenario())

    records = {
        record.getMessage(): record
        for record in caplog.records
        if record.getMessage().startswith("planning.")
    }
    assert set(records) >= {
        "planning.location.changed",
        "planning.series.created",
        "planning.conflicts.checked",
        "planning.series.proposal.created",
        "planning.series.proposal.confirmed",
    }
    assert records["planning.series.created"].request_id == "req-series-1"
    assert records["planning.series.created"].class_count == 3
    assert records["planning.conflicts.checked"].interval_count == 1
    assert records["planning.series.proposal.created"].scope_size == 2
    assert records["planning.series.proposal.created"].kind == "cancel"
    assert records["planning.series.proposal.confirmed"].outcome == "confirmed"
    for record in records.values():
        assert record.request_id
        assert record.actor_role == "owner"
        rendered = str(vars(record))
        for secret in secrets:
            assert secret not in rendered


def test_support_action_and_media_counters_use_bounded_labels_only() -> None:
    """Constitution VI: kind, outcome, and reason are the only labels; no personal data."""
    from prometheus_client import generate_latest

    from studio.observability import media_rejections, registry, support_actions

    support_actions.labels(kind="waitlist_move", outcome="done").inc()
    media_rejections.labels(reason="type").inc()
    exposition = generate_latest(registry).decode()
    assert 'iris_studio_support_actions_total{kind="waitlist_move",outcome="done"}' in exposition
    assert 'iris_studio_media_rejections_total{reason="type"}' in exposition
