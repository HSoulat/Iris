"""Appearance (feature 005) test helpers: information pages and a recording audit writer.

Use with :func:`fixtures.booking_api.booking_api`. Owner and professor headers come from
:func:`fixtures.planning.teacher_headers` (``mfa=False`` stands in for a multi-factor sign-in
that is no longer recent); students use :func:`fixtures.booking_api.student`.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

from studio.api.support_actions import get_audit
from studio.identity_directory import AuditUnavailable
from studio.main import app
from studio.models import ContentPage


class RecordingAudit:
    """Stands in for Identity's audit writer; ``fail=True`` makes every write unavailable."""

    def __init__(self, *, fail: bool = False) -> None:
        self.fail = fail
        self.calls: list[dict[str, Any]] = []

    async def record_audit(
        self,
        event_type: str,
        *,
        actor_id: UUID,
        request_id: str,
        metadata: dict[str, str | int],
    ) -> None:
        if self.fail:
            raise AuditUnavailable("audit stubbed as unavailable")
        self.calls.append(
            {"eventType": event_type, "actorId": actor_id, "metadata": dict(metadata)}
        )


@contextmanager
def recording_audit(*, fail: bool = False) -> Iterator[RecordingAudit]:
    """Install a :class:`RecordingAudit` for the duration of the block."""
    audit = RecordingAudit(fail=fail)
    previous = app.dependency_overrides.get(get_audit)
    app.dependency_overrides[get_audit] = lambda: audit
    try:
        yield audit
    finally:
        if previous is None:
            app.dependency_overrides.pop(get_audit, None)
        else:
            app.dependency_overrides[get_audit] = previous


async def add_page(
    sessions,
    slug: str,
    title: str,
    *,
    position: int,
    status: str = "published",
    navigation_label: str | None = None,
) -> UUID:
    """Insert an information page and return its ID."""
    page_id = uuid4()
    author = uuid4()
    async with sessions() as session, session.begin():
        session.add(
            ContentPage(
                id=page_id,
                slug=slug,
                title=title,
                body="<p>Texte</p>",
                navigation_label=navigation_label,
                navigation_position=position,
                status=status,
                created_by_user_id=author,
                updated_by_user_id=author,
                published_at=datetime.now(UTC) if status == "published" else None,
                version=1,
            )
        )
    return page_id


async def add_standard_pages(sessions) -> dict[str, UUID]:
    """Two published pages ("Tarifs" first, "Le studio" second) and one archived page."""
    return {
        "tarifs": await add_page(sessions, "tarifs", "Tarifs", position=1),
        "studio": await add_page(sessions, "le-studio", "Le studio", position=2),
        "archived": await add_page(
            sessions, "ancien", "Ancienne page", position=3, status="archived"
        ),
    }
