"""Development-only demo data for previews (feature 002 quickstart "Seed data").

Adds two weeks of upcoming classes across every level and time of day, two information pages,
and two news posts, one of each with an English version, all taught by the given teacher. It
refuses to run outside ``IRIS_ENV=development|test`` and does nothing if demo classes already
exist in the coming two weeks, so re-running a deployment never duplicates the schedule.

    python -m studio.demo_seed --teacher-id <uuid>

``--planning-week N`` instead adds N one-hour classes spread over next week (Monday to Sunday
in the studio time zone), shared round-robin between the given teachers (repeat
``--teacher-id``) and the active locations. It feeds the Planning performance check
(feature 004, SC-006) and does nothing if next week already holds N classes of theirs:

    python -m studio.demo_seed --teacher-id <uuid> --teacher-id <uuid> --planning-week 100

Every plain run also adds the attendance classes of feature 007 (quickstart walkthrough 1) for
the last given teacher (the first one when only one is given); see ``seed_attendance_demo``:

    python -m studio.demo_seed --teacher-id <owner uuid> --teacher-id <professor uuid>
"""

import argparse
import asyncio
from datetime import UTC, date, datetime, time, timedelta
from uuid import UUID, uuid5
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from studio import db
from studio.domain.locations import location_name_key
from studio.models import Booking, ClassSession, ContentPage, Location, NewsPost, Studio
from studio.seed import require_seed_environment

DEMO_LOCATION = "Salle Lumière"
_LEVELS = {
    "beginner": UUID("6f1c2a52-0d0b-4b8e-9a51-2f0a3c1d0001"),
    "all": UUID("6f1c2a52-0d0b-4b8e-9a51-2f0a3c1d0002"),
    "intermediate": UUID("6f1c2a52-0d0b-4b8e-9a51-2f0a3c1d0003"),
    "advanced": UUID("6f1c2a52-0d0b-4b8e-9a51-2f0a3c1d0004"),
}
# (day offset, local start, minutes, French title, English title or None, level, capacity, price)
_CLASSES: tuple[tuple[int, time, int, str, str | None, str, int, int], ...] = (
    (1, time(7, 30), 60, "Réveil en douceur", "Gentle wake-up", "beginner", 12, 1500),
    (1, time(12, 15), 45, "Pause déjeuner", "Lunch break flow", "all", 10, 1200),
    (1, time(18, 30), 75, "Vinyasa du soir", "Evening vinyasa", "intermediate", 2, 1800),
    (2, time(9, 0), 60, "Hatha classique", None, "all", 12, 1500),
    (2, time(19, 0), 90, "Yin & méditation", "Yin & meditation", "all", 1, 2000),
    (3, time(7, 30), 60, "Réveil en douceur", "Gentle wake-up", "beginner", 12, 1500),
    (3, time(17, 30), 60, "Postures avancées", "Advanced postures", "advanced", 8, 2000),
    (4, time(12, 15), 45, "Pause déjeuner", "Lunch break flow", "all", 10, 1200),
    (4, time(20, 0), 60, "Yoga nidra", None, "beginner", 15, 0),
    (5, time(10, 0), 75, "Vinyasa du samedi", "Saturday vinyasa", "intermediate", 12, 1800),
    (6, time(10, 30), 90, "Atelier respiration", "Breathing workshop", "all", 12, 2500),
    (8, time(7, 30), 60, "Réveil en douceur", "Gentle wake-up", "beginner", 12, 1500),
    (8, time(18, 30), 75, "Vinyasa du soir", "Evening vinyasa", "intermediate", 12, 1800),
    (9, time(14, 0), 60, "Yoga doux", "Gentle yoga", "beginner", 10, 1500),
    (10, time(19, 0), 90, "Yin & méditation", "Yin & meditation", "all", 12, 2000),
    (11, time(17, 30), 60, "Postures avancées", "Advanced postures", "advanced", 8, 2000),
    (12, time(10, 0), 75, "Vinyasa du samedi", "Saturday vinyasa", "intermediate", 12, 1800),
)
_DESCRIPTION = (
    "Une pratique guidée pas à pas, avec des variantes pour chaque posture. Tapis et "
    "accessoires fournis.",
    "A step-by-step guided practice with options for every posture. Mats and props provided.",
)


async def seed_demo(
    teacher_id: UUID,
    *,
    today: date | None = None,
    session_factory: async_sessionmaker[AsyncSession] | None = None,
) -> int:
    """Insert the demo schedule and content; return the number of classes created."""
    require_seed_environment()
    factory = session_factory or db.session_factory
    if factory is None:
        raise RuntimeError("STUDIO_DATABASE_URL must be configured")
    async with factory() as session, session.begin():
        studio = await session.scalar(select(Studio))
        if studio is None:
            raise RuntimeError("Seed the studio first (python -m studio.seed)")
        zone = ZoneInfo(studio.timezone)
        start_day = today or datetime.now(zone).date()
        horizon = datetime.combine(start_day + timedelta(days=14), time(), zone)
        location_id = await _demo_location(session)
        existing = await session.scalar(
            select(func.count())
            .select_from(ClassSession)
            .where(
                ClassSession.location_id == location_id,
                ClassSession.starts_at >= datetime.now(UTC),
                ClassSession.starts_at < horizon,
            )
        )
        if existing:
            return 0
        for offset, start, minutes, title, title_en, level, capacity, price in _CLASSES:
            starts_at = datetime.combine(start_day + timedelta(days=offset), start, zone)
            session.add(
                ClassSession(
                    teacher_user_id=teacher_id,
                    title=title,
                    title_en=title_en,
                    description=_DESCRIPTION[0],
                    description_en=_DESCRIPTION[1] if title_en else None,
                    level_id=_LEVELS[level],
                    starts_at=starts_at.astimezone(UTC),
                    ends_at=(starts_at + timedelta(minutes=minutes)).astimezone(UTC),
                    studio_timezone=studio.timezone,
                    location_id=location_id,
                    capacity=capacity,
                    price_minor=price,
                    created_by_user_id=teacher_id,
                )
            )
        await _seed_content(session, teacher_id)
        return len(_CLASSES)


async def seed_planning_week(
    teacher_ids: list[UUID],
    count: int,
    *,
    today: date | None = None,
    session_factory: async_sessionmaker[AsyncSession] | None = None,
) -> int:
    """Insert ``count`` classes over next week; return the number created (0 if present)."""
    require_seed_environment()
    if not teacher_ids or count < 1:
        raise ValueError("Give at least one teacher and a positive class count")
    factory = session_factory or db.session_factory
    if factory is None:
        raise RuntimeError("STUDIO_DATABASE_URL must be configured")
    async with factory() as session, session.begin():
        studio = await session.scalar(select(Studio))
        if studio is None:
            raise RuntimeError("Seed the studio first (python -m studio.seed)")
        zone = ZoneInfo(studio.timezone)
        start_day = today or datetime.now(zone).date()
        monday = start_day + timedelta(days=7 - start_day.weekday())
        week = (
            datetime.combine(monday, time(), zone).astimezone(UTC),
            datetime.combine(monday + timedelta(days=7), time(), zone).astimezone(UTC),
        )
        existing = await session.scalar(
            select(func.count())
            .select_from(ClassSession)
            .where(
                ClassSession.teacher_user_id.in_(teacher_ids),
                ClassSession.starts_at >= week[0],
                ClassSession.starts_at < week[1],
            )
        )
        if existing and existing >= count:
            return 0
        locations = (
            await session.scalars(
                select(Location.id).where(Location.status == "active").order_by(Location.position)
            )
        ).all() or [None]
        for index in range(count):
            # Days fill evenly; starts step through 06:00–21:55 so some classes overlap.
            minutes = 6 * 60 + (index // 7 * 65) % (16 * 60)
            starts_at = datetime.combine(
                monday + timedelta(days=index % 7), time(minutes // 60, minutes % 60), zone
            )
            teacher_id = teacher_ids[index % len(teacher_ids)]
            session.add(
                ClassSession(
                    teacher_user_id=teacher_id,
                    title=f"Planning {index + 1}",
                    description=_DESCRIPTION[0],
                    level_id=_LEVELS["all"],
                    starts_at=starts_at.astimezone(UTC),
                    ends_at=(starts_at + timedelta(hours=1)).astimezone(UTC),
                    studio_timezone=studio.timezone,
                    location_id=locations[index % len(locations)],
                    capacity=12,
                    price_minor=1500,
                    created_by_user_id=teacher_id,
                )
            )
        return count


# Feature 007 attendance classes: (title, start offset from now, minutes, status, bookings).
# (French title, English title, start offset, minutes, status, bookings). The English titles
# keep French words out of the professor's English screens (planning e2e US3).
_ATTENDANCE_CLASSES: tuple[tuple[str, str, timedelta, int, str, int], ...] = (
    (
        "Présences: aujourd'hui (5)",
        "Attendance: today (5)",
        timedelta(hours=-1),
        90,
        "scheduled",
        5,
    ),
    (
        "Présences: terminé il y a 8 jours",
        "Attendance: ended 8 days ago",
        timedelta(days=-8),
        60,
        "scheduled",
        5,
    ),
    ("Présences: annulé", "Attendance: cancelled", timedelta(days=1), 60, "cancelled", 3),
    ("Présences: à venir", "Attendance: upcoming", timedelta(days=3), 60, "scheduled", 4),
    (
        "Présences: 20 réservations",
        "Attendance: 20 bookings",
        timedelta(hours=-2),
        60,
        "scheduled",
        20,
    ),
    (
        "Présences: 25 réservations",
        "Attendance: 25 bookings",
        timedelta(hours=-3),
        60,
        "scheduled",
        25,
    ),
)
_STUDENT_NAMESPACE = UUID("6f1c2a52-0d0b-4b8e-9a51-2f0a3c1d0100")


async def seed_attendance_demo(
    teacher_id: UUID,
    *,
    now: datetime | None = None,
    session_factory: async_sessionmaker[AsyncSession] | None = None,
) -> int:
    """Insert the attendance walkthrough classes (feature 007); return how many were created.

    Today's class has 5 bookings, one ended 8 days ago (read-only for a professor), one is
    cancelled, one is in the future, and two hold 20 and 25 bookings (the SC-002 timed check
    and the search threshold). Bookings are confirmed and free, for synthetic student ids
    (stable across runs, so the roster shows them as former students). A class is skipped
    when one with the same title and teacher exists, so re-running never duplicates it.
    """
    require_seed_environment()
    factory = session_factory or db.session_factory
    if factory is None:
        raise RuntimeError("STUDIO_DATABASE_URL must be configured")
    current = now or datetime.now(UTC)
    created = 0
    async with factory() as session, session.begin():
        studio = await session.scalar(select(Studio))
        if studio is None:
            raise RuntimeError("Seed the studio first (python -m studio.seed)")
        location_id = await _demo_location(session)
        for title, title_en, offset, minutes, status, bookings in _ATTENDANCE_CLASSES:
            exists = await session.scalar(
                select(func.count())
                .select_from(ClassSession)
                .where(ClassSession.teacher_user_id == teacher_id, ClassSession.title == title)
            )
            if exists:
                continue
            starts_at = current + offset
            item = ClassSession(
                teacher_user_id=teacher_id,
                title=title,
                title_en=title_en,
                description=_DESCRIPTION[0],
                level_id=_LEVELS["all"],
                starts_at=starts_at,
                ends_at=starts_at + timedelta(minutes=minutes),
                studio_timezone=studio.timezone,
                location_id=location_id,
                capacity=30,
                price_minor=0,
                status=status,
                created_by_user_id=teacher_id,
            )
            session.add(item)
            await session.flush()
            for index in range(bookings):
                student_id = uuid5(_STUDENT_NAMESPACE, f"student-{index + 1}")
                session.add(
                    Booking(
                        class_session_id=item.id,
                        student_user_id=student_id,
                        status="confirmed",
                        price_minor=0,
                        currency=studio.currency,
                        settlement_type="free",
                        idempotency_key=f"demo-attendance-{item.id}-{index}",
                        confirmed_at=current,
                    )
                )
            created += 1
    return created


async def _demo_location(session: AsyncSession) -> UUID:
    """The demo room from the location list, created on first use (feature 004)."""
    key = location_name_key(DEMO_LOCATION)
    existing = await session.scalar(select(Location).where(Location.name_key == key))
    if existing is not None:
        return existing.id
    position = (await session.scalar(select(func.max(Location.position)))) or 0
    location = Location(name=DEMO_LOCATION, name_key=key, status="active", position=position + 1)
    session.add(location)
    await session.flush()
    return location.id


async def _seed_content(session: AsyncSession, author_id: UUID) -> None:
    now = datetime.now(UTC)
    existing = (
        await session.execute(select(ContentPage.slug, ContentPage.title, ContentPage.title_en))
    ).all()
    slugs = {row.slug for row in existing}
    # An about page created by hand (or by an earlier seed) under another slug would otherwise
    # sit next to the seeded "a-propos" as a duplicate in the navigation. Compare in Python so
    # the check is the same on SQLite and PostgreSQL.
    about_titles = {"à propos", "a propos", "about"}
    if slugs & {"about", "a-propos"} or any(
        (title or "").strip().lower() in about_titles
        for row in existing
        for title in (row.title, row.title_en)
    ):
        slugs.add("a-propos")
    pages = (
        (
            "a-propos",
            "À propos",
            "About",
            "<p>Iris est né de l’envie d’un lieu calme et chaleureux, ouvert à tous.</p>",
            "<p>Iris grew from the wish for a calm, warm place open to everyone.</p>",
            1,
        ),
    )
    for slug, title, title_en, body, body_en, position in pages:
        if slug in slugs:
            continue
        session.add(
            ContentPage(
                slug=slug,
                title=title,
                title_en=title_en,
                body=body,
                body_en=body_en,
                navigation_label=title,
                navigation_label_en=title_en,
                navigation_position=position,
                status="published",
                published_at=now,
                created_by_user_id=author_id,
                updated_by_user_id=author_id,
                version=1,
            )
        )
    if await session.scalar(select(func.count()).select_from(NewsPost)):
        return
    session.add_all(
        [
            NewsPost(
                title="Nouveaux cours du soir",
                title_en="New evening classes",
                body="<p>Le vinyasa du soir rejoint le planning chaque mardi.</p>",
                body_en="<p>Evening vinyasa joins the schedule every Tuesday.</p>",
                status="published",
                author_user_id=author_id,
                published_at=now - timedelta(days=2),
                version=1,
            ),
            NewsPost(
                title="Atelier respiration ce week-end",
                body="<p>Un atelier de 90 minutes pour apprivoiser son souffle.</p>",
                status="published",
                author_user_id=author_id,
                published_at=now - timedelta(days=1),
                version=1,
            ),
        ]
    )


async def seed_all_demo(
    teacher_id: UUID,
    attendance_teacher_id: UUID | None = None,
    *,
    session_factory: async_sessionmaker[AsyncSession] | None = None,
) -> tuple[int, int]:
    """Seed the schedule, then the attendance classes; return (attendance, schedule) counts.

    ``teacher_id`` teaches the schedule and ``attendance_teacher_id`` (default: the same) the
    attendance classes; the e2e suite expects a professor there, since a professor only sees
    their own classes. The schedule goes first: ``seed_demo`` skips when any upcoming class
    exists at the demo location, which the attendance classes would be on a fresh database. Both
    run in one event loop, since the pooled asyncpg connections cannot move to another loop.
    """
    schedule = await seed_demo(teacher_id, session_factory=session_factory)
    attendance = await seed_attendance_demo(
        attendance_teacher_id or teacher_id, session_factory=session_factory
    )
    return attendance, schedule


def main() -> None:
    """Run the development demo seed."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--teacher-id", type=UUID, action="append", required=True)
    parser.add_argument("--planning-week", type=int, metavar="N")
    args = parser.parse_args()
    if args.planning_week is not None:
        print(asyncio.run(seed_planning_week(args.teacher_id, args.planning_week)))
    else:
        attendance, schedule = asyncio.run(seed_all_demo(args.teacher_id[0], args.teacher_id[-1]))
        # Print the schedule count last: deploy-app.sh shows only the final line.
        print(attendance)
        print(schedule)


if __name__ == "__main__":
    main()
