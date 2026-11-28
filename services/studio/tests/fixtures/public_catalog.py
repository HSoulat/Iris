"""Representative single-studio public-catalog records for tests."""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

from studio.models import Location, Studio
from studio.models.class_session import ClassSession
from studio.models.content import ContentPage, NewsPost

CatalogRecord = Studio | ContentPage | NewsPost | ClassSession | Location


@dataclass(frozen=True, slots=True)
class PublicCatalogFixture:
    studio: Studio
    teacher_id: UUID
    scheduled_class_id: UUID
    records: tuple[CatalogRecord, ...]


def build_public_catalog_fixture(
    now: datetime | None = None,
) -> PublicCatalogFixture:
    """Build a studio with published/draft content, a teacher, and upcoming classes."""
    current_time = now or datetime.now(UTC)
    studio_id = uuid4()
    teacher_id = uuid4()
    scheduled_class_id = uuid4()
    studio = Studio(
        id=studio_id,
        name="Iris Yoga",
        description="A neighborhood practice.",
        timezone="Europe/Paris",
        default_language="en",
        currency="EUR",
        location={"city": "Paris"},
    )
    main_room = Location(
        id=uuid4(), name="Main room", name_key="main room", status="active", position=1
    )
    records: tuple[CatalogRecord, ...] = (
        studio,
        main_room,
        ContentPage(
            id=uuid4(),
            slug="welcome",
            title="Welcome",
            body="<p>Practice with <strong>care</strong></p>",
            navigation_label="Welcome",
            navigation_position=1,
            status="published",
            created_by_user_id=uuid4(),
            updated_by_user_id=uuid4(),
            published_at=current_time,
            version=1,
        ),
        ContentPage(
            id=uuid4(),
            slug="draft-secret",
            title="Draft secret",
            body="Private preview",
            status="draft",
            created_by_user_id=uuid4(),
            updated_by_user_id=uuid4(),
            version=1,
        ),
        NewsPost(
            id=uuid4(),
            title="Spring schedule",
            body="<p>New classes start soon.</p>",
            status="published",
            author_user_id=teacher_id,
            published_at=current_time,
            version=1,
        ),
        NewsPost(
            id=uuid4(),
            title="Unpublished",
            body="Private news",
            status="draft",
            author_user_id=teacher_id,
            version=1,
        ),
        ClassSession(
            id=scheduled_class_id,
            teacher_user_id=teacher_id,
            title="Morning flow",
            description="A gentle practice.",
            starts_at=current_time + timedelta(days=1),
            ends_at=current_time + timedelta(days=1, hours=1),
            studio_timezone="Europe/Paris",
            location_id=main_room.id,
            capacity=12,
            status="scheduled",
            version=1,
            created_by_user_id=uuid4(),
        ),
        ClassSession(
            id=uuid4(),
            teacher_user_id=teacher_id,
            title="Cancelled class",
            starts_at=current_time + timedelta(days=2),
            ends_at=current_time + timedelta(days=2, hours=1),
            studio_timezone="Europe/Paris",
            location_id=main_room.id,
            capacity=12,
            status="cancelled",
            version=1,
            created_by_user_id=uuid4(),
        ),
    )
    return PublicCatalogFixture(studio, teacher_id, scheduled_class_id, records)


async def add_catalog_records(session, records) -> None:
    """Insert records with studios and locations first.

    Classes refer to locations by a plain foreign key (no ``relationship()``), so the unit of
    work does not order those inserts; PostgreSQL enforces the key, SQLite does not.
    """
    first = [record for record in records if isinstance(record, Studio | Location)]
    session.add_all(first)
    await session.flush()
    session.add_all([record for record in records if not isinstance(record, Studio | Location)])
