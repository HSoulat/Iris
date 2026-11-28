import asyncio
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from alembic import command
from fixtures.studio_seed import studio_seed_values
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from studio.models import Studio, StudioPresentation, TeacherProfile
from studio.seed import require_seed_environment, seed_single_studio, seed_teacher_profiles


def test_studio_seed_is_idempotent_and_migration_managed(
    studio_alembic_config,
    studio_database_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("IRIS_ENV", "test")
    command.upgrade(studio_alembic_config, "heads")

    async def seed_and_verify() -> None:
        engine = create_async_engine(f"sqlite+aiosqlite:///{studio_database_path}")
        factory = async_sessionmaker(engine, expire_on_commit=False)
        try:
            values = studio_seed_values()
            studio_id = await seed_single_studio(**values, session_factory=factory)
            assert await seed_single_studio(**values, session_factory=factory) == studio_id

            async with factory() as session:
                studio = await session.scalar(select(Studio))
                assert studio is not None
                assert studio.id == studio_id
                assert studio.name == values["name"]
                states = sorted((await session.scalars(select(StudioPresentation.state))).all())
                assert states == ["draft", "published"]

            teacher_id = uuid4()
            await seed_teacher_profiles([teacher_id], session_factory=factory)
            await seed_teacher_profiles([teacher_id], session_factory=factory)
            async with factory() as session:
                profiles = (await session.scalars(select(TeacherProfile))).all()
                assert [(p.teacher_user_id, p.published) for p in profiles] == [(teacher_id, True)]
        finally:
            await engine.dispose()

    asyncio.run(seed_and_verify())


def test_studio_seed_rejects_unmarked_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("IRIS_ENV", "production")
    with pytest.raises(RuntimeError, match="IRIS_ENV"):
        require_seed_environment()


def test_studio_seed_validates_iana_timezone(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("IRIS_ENV", "test")
    with pytest.raises(ValueError, match="IANA"):
        import asyncio

        asyncio.run(seed_single_studio(name="Iris", timezone="not-a-timezone", currency="EUR"))


def test_demo_seed_is_idempotent_and_covers_every_level_and_time(
    studio_alembic_config,
    studio_database_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from studio.demo_seed import seed_demo
    from studio.models import ClassSession, ContentPage, NewsPost

    monkeypatch.setenv("IRIS_ENV", "test")
    command.upgrade(studio_alembic_config, "heads")

    async def run() -> None:
        engine = create_async_engine(f"sqlite+aiosqlite:///{studio_database_path}")
        factory = async_sessionmaker(engine, expire_on_commit=False)
        try:
            await seed_single_studio(**studio_seed_values(), session_factory=factory)
            teacher = uuid4()
            created = await seed_demo(teacher, session_factory=factory)
            assert created >= 15
            assert await seed_demo(teacher, session_factory=factory) == 0
            async with factory() as session:
                classes = (await session.scalars(select(ClassSession))).all()
                assert len(classes) == created
                assert len({c.level_id for c in classes}) == 4
                assert any(c.capacity <= 2 for c in classes)
                assert any(c.title_en for c in classes) and any(not c.title_en for c in classes)
                assert len((await session.scalars(select(ContentPage))).all()) == 1
                assert len((await session.scalars(select(NewsPost))).all()) == 2
        finally:
            await engine.dispose()

    asyncio.run(run())


def _seed_pages(studio_alembic_config, studio_database_path, monkeypatch, existing):
    from studio.demo_seed import seed_demo
    from studio.models import ContentPage

    monkeypatch.setenv("IRIS_ENV", "test")
    command.upgrade(studio_alembic_config, "heads")

    async def run() -> set[str]:
        engine = create_async_engine(f"sqlite+aiosqlite:///{studio_database_path}")
        factory = async_sessionmaker(engine, expire_on_commit=False)
        try:
            await seed_single_studio(**studio_seed_values(), session_factory=factory)
            author = uuid4()
            if existing:
                async with factory() as session:
                    session.add(
                        ContentPage(
                            slug=existing[0],
                            title=existing[1],
                            body="<p>x</p>",
                            navigation_label=existing[1],
                            navigation_position=1,
                            status="published",
                            created_by_user_id=author,
                            updated_by_user_id=author,
                            version=1,
                        )
                    )
                    await session.commit()
            await seed_demo(uuid4(), session_factory=factory)
            async with factory() as session:
                return set((await session.scalars(select(ContentPage.slug))).all())
        finally:
            await engine.dispose()

    return asyncio.run(run())


def test_demo_seed_skips_a_propos_when_an_about_page_exists(
    studio_alembic_config, studio_database_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    slugs = _seed_pages(
        studio_alembic_config, studio_database_path, monkeypatch, ("about", "About")
    )
    assert "a-propos" not in slugs
    assert slugs == {"about"}


def test_demo_seed_creates_only_a_propos_on_empty_content(
    studio_alembic_config, studio_database_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    slugs = _seed_pages(studio_alembic_config, studio_database_path, monkeypatch, None)
    assert slugs == {"a-propos"}
    assert "tarifs" not in slugs  # replaced by the /pricing page (feature 010)


def test_seed_command_seeds_studio_and_teacher_in_one_run(
    studio_alembic_config,
    studio_database_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """Regression: the command used two event loops on one pooled engine (asyncpg failed)."""
    import sys

    from studio import db, seed

    monkeypatch.setenv("IRIS_ENV", "test")
    command.upgrade(studio_alembic_config, "heads")
    engine = create_async_engine(f"sqlite+aiosqlite:///{studio_database_path}")
    monkeypatch.setattr(db, "session_factory", async_sessionmaker(engine, expire_on_commit=False))
    loops: list[object] = []
    real_run = asyncio.run
    monkeypatch.setattr(
        seed.asyncio, "run", lambda coroutine: loops.append(coroutine) or real_run(coroutine)
    )
    teacher = uuid4()
    monkeypatch.setattr(
        sys,
        "argv",
        ["seed", "--name", "Iris", "--timezone", "Europe/Paris", "--currency", "EUR"]
        + ["--teacher-id", str(teacher)],
    )
    seed.main()
    assert len(loops) == 1
    assert capsys.readouterr().out.strip()


def test_planning_week_seeds_n_classes_over_next_week(
    studio_alembic_config,
    studio_database_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Feature 004 (T092): ``--planning-week N`` fills next week for the performance check."""
    from datetime import date
    from zoneinfo import ZoneInfo

    from studio.demo_seed import seed_planning_week
    from studio.models import ClassSession

    monkeypatch.setenv("IRIS_ENV", "test")
    command.upgrade(studio_alembic_config, "heads")
    paris = ZoneInfo("Europe/Paris")

    async def run() -> None:
        engine = create_async_engine(f"sqlite+aiosqlite:///{studio_database_path}")
        factory = async_sessionmaker(engine, expire_on_commit=False)
        try:
            await seed_single_studio(**studio_seed_values(), session_factory=factory)
            teachers = [uuid4(), uuid4()]
            # Wednesday 14 October 2026: next week runs Monday 19 to Sunday 25 October.
            today = date(2026, 10, 14)
            created = await seed_planning_week(teachers, 100, today=today, session_factory=factory)
            assert created == 100
            again = await seed_planning_week(teachers, 100, today=today, session_factory=factory)
            assert again == 0
            async with factory() as session:
                classes = (await session.scalars(select(ClassSession))).all()
            assert len(classes) == 100
            local_days = {
                c.starts_at.replace(tzinfo=ZoneInfo("UTC")).astimezone(paris).date()
                for c in classes
            }
            assert local_days == {date(2026, 10, 19 + offset) for offset in range(7)}
            assert {c.teacher_user_id for c in classes} == set(teachers)
            starts = [
                c.starts_at.replace(tzinfo=ZoneInfo("UTC")).astimezone(paris).time()
                for c in classes
            ]
            assert min(starts).hour >= 6 and max(starts).hour <= 21
        finally:
            await engine.dispose()

    asyncio.run(run())


def test_planning_week_needs_the_development_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from studio.demo_seed import seed_planning_week

    monkeypatch.setenv("IRIS_ENV", "production")
    with pytest.raises(RuntimeError):
        asyncio.run(seed_planning_week([uuid4()], 10))


def test_attendance_demo_seed_is_idempotent_and_covers_the_walkthrough(
    studio_alembic_config,
    studio_database_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from sqlalchemy import func

    from studio.demo_seed import seed_attendance_demo
    from studio.models import Booking, ClassSession

    monkeypatch.setenv("IRIS_ENV", "test")
    command.upgrade(studio_alembic_config, "heads")

    async def run() -> None:
        engine = create_async_engine(f"sqlite+aiosqlite:///{studio_database_path}")
        factory = async_sessionmaker(engine, expire_on_commit=False)
        try:
            await seed_single_studio(**studio_seed_values(), session_factory=factory)
            teacher = uuid4()
            assert await seed_attendance_demo(teacher, session_factory=factory) == 6
            assert await seed_attendance_demo(teacher, session_factory=factory) == 0
            async with factory() as session:
                classes = (await session.scalars(select(ClassSession))).all()
                counts = {
                    c.title: await session.scalar(
                        select(func.count())
                        .select_from(Booking)
                        .where(Booking.class_session_id == c.id)
                    )
                    for c in classes
                }
            assert sorted(counts.values()) == [3, 4, 5, 5, 20, 25]
            assert {c.status for c in classes} == {"scheduled", "cancelled"}
            assert {c.teacher_user_id for c in classes} == {teacher}
            # English titles keep French words out of the professor's English screens.
            assert all(c.title_en and "Présences" not in c.title_en for c in classes)
        finally:
            await engine.dispose()

    asyncio.run(run())


def test_full_demo_seed_on_a_fresh_database_creates_schedule_and_attendance(
    studio_alembic_config,
    studio_database_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Regression (release 0.2.0): the attendance classes, seeded first, made seed_demo skip.
    from studio.demo_seed import _CLASSES, seed_all_demo
    from studio.models import ClassSession

    monkeypatch.setenv("IRIS_ENV", "test")
    command.upgrade(studio_alembic_config, "heads")

    async def run() -> None:
        engine = create_async_engine(f"sqlite+aiosqlite:///{studio_database_path}")
        factory = async_sessionmaker(engine, expire_on_commit=False)
        try:
            await seed_single_studio(**studio_seed_values(), session_factory=factory)
            owner, professor = uuid4(), uuid4()
            expected = (6, len(_CLASSES))
            assert await seed_all_demo(owner, professor, session_factory=factory) == expected
            assert await seed_all_demo(owner, professor, session_factory=factory) == (0, 0)
            async with factory() as session:
                classes = (await session.scalars(select(ClassSession))).all()
            assert len(classes) == len(_CLASSES) + 6
            assert sum(c.teacher_user_id == professor for c in classes) == 6
        finally:
            await engine.dispose()

    asyncio.run(run())


def test_demo_seed_command_runs_both_seeds_in_one_event_loop(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    # Regression (release 0.2.0): two asyncio.run calls handed the second seed a pooled
    # asyncpg connection bound to the first, closed loop.
    from studio import demo_seed

    loops: list[asyncio.AbstractEventLoop] = []
    teachers: list[UUID] = []

    async def fake_seed(teacher_id, **_):
        loops.append(asyncio.get_running_loop())
        teachers.append(teacher_id)
        return len(loops)

    owner, professor = uuid4(), uuid4()
    monkeypatch.setattr(demo_seed, "seed_demo", fake_seed)
    monkeypatch.setattr(demo_seed, "seed_attendance_demo", fake_seed)
    monkeypatch.setattr(
        "sys.argv",
        ["demo_seed", "--teacher-id", str(owner), "--teacher-id", str(professor)],
    )
    demo_seed.main()

    assert len(loops) == 2 and loops[0] is loops[1]
    # The first teacher gets the schedule, the last one the attendance classes.
    assert teachers == [owner, professor]
    # The schedule count comes last: deploy-app.sh shows only the final line.
    assert capsys.readouterr().out.splitlines() == ["2", "1"]
