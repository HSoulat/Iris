import pytest
from alembic import command
from sqlalchemy import create_engine, inspect


def test_migration_harness_uses_an_isolated_database(
    studio_alembic_config, studio_database_path
) -> None:
    command.upgrade(studio_alembic_config, "heads")

    with create_engine(f"sqlite:///{studio_database_path}").connect() as connection:
        tables = inspect(connection).get_table_names()
        assert "alembic_version" in tables
        assert {
            "studio_profiles",
            "studio_outbox_events",
            "studio_content_pages",
            "studio_news_posts",
            "studio_class_sessions",
        }.issubset(tables)
        assert any(
            constraint["name"] == "uq_studio_profiles_singleton"
            for constraint in inspect(connection).get_unique_constraints("studio_profiles")
        )


def _seed_pre_feature_002(database_path) -> dict[str, str]:
    """Seed rows that exist before feature 002 so its backfills can be checked."""
    from datetime import UTC, datetime, timedelta
    from uuid import uuid4

    from sqlalchemy import text

    ids = {
        "studio": uuid4().hex,
        "class": uuid4().hex,
        "first": uuid4().hex,
        "second": uuid4().hex,
        "third": uuid4().hex,
    }
    start = datetime(2026, 11, 2, 17, 0, tzinfo=UTC)
    with create_engine(f"sqlite:///{database_path}").begin() as connection:
        connection.execute(
            text(
                "INSERT INTO studio_profiles (id, singleton_key, name, description, timezone, "
                "default_language, currency, location, created_at, updated_at) VALUES "
                "(:id, 1, 'Iris', '', 'Europe/Paris', 'en', 'EUR', '{}', :now, :now)"
            ),
            {"id": ids["studio"], "now": start},
        )
        connection.execute(
            text(
                "INSERT INTO studio_class_sessions (id, teacher_user_id, title, description, "
                "starts_at, ends_at, studio_timezone, location, capacity, price_minor, status, "
                "version, created_by_user_id, created_at, updated_at) VALUES (:id, :teacher, "
                "'Vinyasa', '', :start, :end, 'Europe/Paris', '', 1, 1500, 'scheduled', 1, "
                ":teacher, :start, :start)"
            ),
            {
                "id": ids["class"],
                "teacher": uuid4().hex,
                "start": start,
                "end": start + timedelta(hours=1),
            },
        )
        # Inserted out of order: rank must follow created_at, not insertion order.
        for key, minutes in (("second", 2), ("first", 1), ("third", 3)):
            connection.execute(
                text(
                    "INSERT INTO studio_waitlist_entries (id, class_session_id, student_user_id, "
                    "status, idempotency_key, version, created_at, updated_at) VALUES (:id, "
                    ":class_id, :student, 'waiting', :key, 1, :created, :created)"
                ),
                {
                    "id": ids[key],
                    "class_id": ids["class"],
                    "student": uuid4().hex,
                    "key": key,
                    "created": start - timedelta(days=1) + timedelta(minutes=minutes),
                },
            )
    return ids


FEATURE_002_TABLES = {
    "studio_presentations",
    "studio_teacher_profiles",
    "studio_media_assets",
    "studio_class_levels",
    "studio_support_action_records",
}


def test_web_experience_migration_adds_schema_and_backfills(
    studio_alembic_config, studio_database_path
) -> None:
    from sqlalchemy import text
    from sqlalchemy.exc import IntegrityError

    command.upgrade(studio_alembic_config, "0004_class_cancellation")
    ids = _seed_pre_feature_002(studio_database_path)
    command.upgrade(studio_alembic_config, "heads")

    engine = create_engine(f"sqlite:///{studio_database_path}")
    with engine.connect() as connection:
        inspector = inspect(connection)
        assert FEATURE_002_TABLES.issubset(inspector.get_table_names())

        def columns(table: str) -> dict[str, dict]:
            return {column["name"]: column for column in inspector.get_columns(table)}

        sessions = columns("studio_class_sessions")
        assert {"level_id", "title_en", "description_en"}.issubset(sessions)
        assert sessions["level_id"]["nullable"] is False
        assert {"title_en", "body_en", "navigation_label_en"}.issubset(
            columns("studio_content_pages")
        )
        assert {"title_en", "body_en"}.issubset(columns("studio_news_posts"))
        waitlist = columns("studio_waitlist_entries")
        assert waitlist["rank"]["nullable"] is False
        assert "offered_by_owner" in waitlist
        assert "ix_studio_waitlist_queue" in {
            index["name"] for index in inspector.get_indexes("studio_waitlist_entries")
        }
        assert {
            "tagline",
            "tagline_en",
            "introduction",
            "introduction_en",
            "practical_info",
        }.issubset(columns("studio_presentations"))
        assert {"variant_480", "variant_960", "variant_1600", "alt_text", "alt_text_en"}.issubset(
            columns("studio_media_assets")
        )

        levels = connection.execute(
            text(
                "SELECT name_fr, name_en, position, status FROM studio_class_levels "
                "ORDER BY position"
            )
        ).all()
        assert [tuple(level) for level in levels] == [
            ("Débutant", "Beginner", 1, "active"),
            ("Tous niveaux", "All levels", 2, "active"),
            ("Intermédiaire", "Intermediate", 3, "active"),
            ("Avancé", "Advanced", 4, "active"),
        ]
        backfilled = connection.execute(
            text(
                "SELECT l.name_fr FROM studio_class_sessions s "
                "JOIN studio_class_levels l ON l.id = s.level_id WHERE s.id = :id"
            ),
            {"id": ids["class"]},
        ).scalar_one()
        assert backfilled == "Tous niveaux"

        queue = (
            connection.execute(
                text(
                    "SELECT id FROM studio_waitlist_entries WHERE class_session_id = :id "
                    "ORDER BY rank, created_at"
                ),
                {"id": ids["class"]},
            )
            .scalars()
            .all()
        )
        assert queue == [ids["first"], ids["second"], ids["third"]]

        assert (
            connection.execute(text("SELECT default_language FROM studio_profiles")).scalar_one()
            == "fr"
        )

    # Constraints quoted from the data model.
    with engine.connect() as connection:
        with pytest.raises(IntegrityError):
            connection.execute(
                text(
                    "INSERT INTO studio_support_action_records (id, kind, target_id, reason, "
                    "refund_override, actor_user_id, created_at) VALUES (:id, 'waitlist_moved', "
                    ":id, 'Phoned the studio', 1, :id, CURRENT_TIMESTAMP)"
                ),
                {"id": ids["studio"]},
            )
        connection.rollback()
        with pytest.raises(IntegrityError):
            connection.execute(
                text(
                    "INSERT INTO studio_support_action_records (id, kind, target_id, reason, "
                    "refund_override, actor_user_id, created_at) VALUES (:id, 'booking_cancelled', "
                    ":id, '', 0, :id, CURRENT_TIMESTAMP)"
                ),
                {"id": ids["studio"]},
            )
        connection.rollback()
        with pytest.raises(IntegrityError):
            connection.execute(
                text(
                    "INSERT INTO studio_presentations (id, state, tagline, introduction, "
                    "practical_info, version, updated_by_user_id, updated_at) VALUES "
                    "(:id, 'draft', '', 'Bienvenue', '{}', 1, :id, CURRENT_TIMESTAMP)"
                ),
                {"id": ids["studio"]},
            )
        connection.rollback()
    engine.dispose()

    command.downgrade(studio_alembic_config, "0004_class_cancellation")
    with create_engine(f"sqlite:///{studio_database_path}").connect() as connection:
        inspector = inspect(connection)
        assert not FEATURE_002_TABLES & set(inspector.get_table_names())
        assert "level_id" not in {c["name"] for c in inspector.get_columns("studio_class_sessions")}
        assert "rank" not in {c["name"] for c in inspector.get_columns("studio_waitlist_entries")}


def test_settlement_policy_override_migration(studio_alembic_config, studio_database_path) -> None:
    """0007 adds the owner "refund anyway" flag, false for existing requests (FR-056)."""
    command.upgrade(studio_alembic_config, "heads")
    with create_engine(f"sqlite:///{studio_database_path}").connect() as connection:
        columns = {
            c["name"]: c for c in inspect(connection).get_columns("studio_settlement_requests")
        }
        assert "policy_override" in columns
        assert columns["policy_override"]["nullable"] is False
    command.downgrade(studio_alembic_config, "0006_web_experience")
    with create_engine(f"sqlite:///{studio_database_path}").connect() as connection:
        columns = {c["name"] for c in inspect(connection).get_columns("studio_settlement_requests")}
        assert "policy_override" not in columns


def _seed_free_text_locations(database_path) -> dict[str, str]:
    """Seed classes with free-text locations and pending proposals as they exist before 0008."""
    import json
    from datetime import UTC, datetime, timedelta
    from uuid import uuid4

    from sqlalchemy import text

    start = datetime(2026, 11, 2, 17, 0, tzinfo=UTC)
    spellings = {
        "a": "Salle 1",
        "b": "Salle 1",
        "c": "salle  1 ",
        "d": "Studio B",
        "e": "",
    }
    ids = {key: uuid4().hex for key in spellings}
    ids.update(pending=uuid4().hex, pending_empty=uuid4().hex, confirmed=uuid4().hex)
    with create_engine(f"sqlite:///{database_path}").begin() as connection:
        for offset, (key, location) in enumerate(spellings.items()):
            connection.execute(
                text(
                    "INSERT INTO studio_class_sessions (id, teacher_user_id, title, description, "
                    "level_id, starts_at, ends_at, studio_timezone, location, capacity, "
                    "price_minor, status, version, created_by_user_id, created_at, updated_at) "
                    "VALUES (:id, :teacher, 'Flow', '', :level, :start, :end, 'Europe/Paris', "
                    ":location, 10, 0, 'scheduled', 1, :teacher, :start, :start)"
                ),
                {
                    "id": ids[key],
                    "teacher": uuid4().hex,
                    "level": "6f1c2a520d0b4b8e9a512f0a3c1d0002",
                    "start": start + timedelta(days=offset),
                    "end": start + timedelta(days=offset, hours=1),
                    "location": location,
                },
            )
        for key, status, change in (
            ("pending", "pending_confirmation", "salle 1"),
            ("pending_empty", "pending_confirmation", ""),
            ("confirmed", "confirmed", "Studio B"),
        ):
            connection.execute(
                text(
                    "INSERT INTO studio_class_change_proposals (id, class_session_id, changes, "
                    "base_version, affected_booking_count, status, proposed_by_user_id, "
                    "created_at, updated_at) VALUES (:id, :class_id, :changes, 1, 1, :status, "
                    ":user, :now, :now)"
                ),
                {
                    "id": ids[key],
                    "class_id": ids["a"],
                    "changes": json.dumps({"location": change, "capacity": 12}),
                    "status": status,
                    "user": uuid4().hex,
                    "now": start,
                },
            )
    return ids


def test_planning_series_locations_migration(studio_alembic_config, studio_database_path) -> None:
    """0008 turns free-text locations into the location list and adds series columns (004)."""
    import json

    from sqlalchemy import text

    command.upgrade(studio_alembic_config, "0007_settlement_policy_override")
    ids = _seed_free_text_locations(studio_database_path)
    command.upgrade(studio_alembic_config, "heads")

    engine = create_engine(f"sqlite:///{studio_database_path}")
    with engine.connect() as connection:
        tables = set(inspect(connection).get_table_names())
        assert {
            "studio_locations",
            "studio_class_series",
            "studio_series_change_proposals",
        } <= tables
        columns = {c["name"] for c in inspect(connection).get_columns("studio_class_sessions")}
        assert {"location_id", "series_id", "series_position", "series_customized"} <= columns
        assert "location" not in columns

        locations = connection.execute(
            text("SELECT id, name, name_key, status, position FROM studio_locations ORDER BY name")
        ).all()
        # "Salle 1" (twice) beats "salle  1 " (once); case and space variants merge.
        assert [(row.name, row.name_key, row.status) for row in locations] == [
            ("Salle 1", "salle 1", "active"),
            ("Studio B", "studio b", "active"),
        ]
        by_name = {row.name: row.id for row in locations}
        linked = dict(
            connection.execute(text("SELECT id, location_id FROM studio_class_sessions")).all()
        )
        assert linked[ids["a"]] == linked[ids["b"]] == linked[ids["c"]] == by_name["Salle 1"]
        assert linked[ids["d"]] == by_name["Studio B"]
        assert linked[ids["e"]] is None
        customized = (
            connection.execute(text("SELECT DISTINCT series_customized FROM studio_class_sessions"))
            .scalars()
            .all()
        )
        assert [bool(value) for value in customized] == [False]

        changes = {
            row.id: json.loads(row.changes)
            for row in connection.execute(
                text("SELECT id, changes FROM studio_class_change_proposals")
            )
        }
        assert changes[ids["pending"]] == {
            "locationId": str(_uuid(by_name["Salle 1"])),
            "capacity": 12,
        }
        assert changes[ids["pending_empty"]] == {"locationId": None, "capacity": 12}
        # Settled proposals are history and keep their original shape.
        assert changes[ids["confirmed"]] == {"location": "Studio B", "capacity": 12}

    command.downgrade(studio_alembic_config, "0007_settlement_policy_override")
    with engine.connect() as connection:
        tables = set(inspect(connection).get_table_names())
        assert "studio_locations" not in tables and "studio_class_series" not in tables
        restored = dict(
            connection.execute(text("SELECT id, location FROM studio_class_sessions")).all()
        )
        assert restored[ids["c"]] == "Salle 1"
        assert restored[ids["d"]] == "Studio B"
        assert restored[ids["e"]] == ""
        changes = {
            row.id: json.loads(row.changes)
            for row in connection.execute(
                text("SELECT id, changes FROM studio_class_change_proposals")
            )
        }
        assert changes[ids["pending"]] == {"location": "Salle 1", "capacity": 12}
        assert changes[ids["pending_empty"]] == {"location": "", "capacity": 12}
    engine.dispose()


def _uuid(value):
    from uuid import UUID

    return value if isinstance(value, UUID) else UUID(value)


def test_studio_appearance_migration(studio_alembic_config, studio_database_path) -> None:
    """0009 creates the appearance tables and seeds one Iris draft (feature 005, T005)."""
    import json
    from uuid import uuid4

    from sqlalchemy import text
    from sqlalchemy.exc import IntegrityError

    command.upgrade(studio_alembic_config, "0016_appearance_colour_roles")
    engine = create_engine(f"sqlite:///{studio_database_path}")
    with engine.connect() as connection:
        assert {"studio_appearances", "studio_brand_assets"} <= set(
            inspect(connection).get_table_names()
        )
        rows = connection.execute(text("SELECT * FROM studio_appearances")).mappings().all()
        assert len(rows) == 1
        draft = rows[0]
        assert (draft["state"], draft["version"], draft["palette_kind"], draft["preset_id"]) == (
            "draft",
            1,
            "preset",
            "iris",
        )
        assert (draft["main_color"], draft["accent_color"]) == ("#3f6b55", "#ad5337")
        assert bool(draft["contrast_passes"]) is True
        assert json.loads(draft["tokens"])["light"]["primary"] == "#3f6b55"
        # 0014 (feature 007) converted the seeded 005 menu to the kind/id shape.
        assert [entry["id"] for entry in json.loads(draft["menu"])] == [
            "home",
            "schedule",
            "teachers",
            "news",
        ]
        assert [entry["key"] for entry in json.loads(draft["home_sections"])] == [
            "upcoming_classes",
            "teachers",
            "news",
            "practical_info",
        ]
        assert all(entry["visible"] for entry in json.loads(draft["menu"]))
        assert draft["logo_asset_id"] is None and draft["icon_asset_id"] is None
        assert draft["updated_by_user_id"] is None

    insert = (
        "INSERT INTO studio_appearances (id, state, palette_kind, preset_id, main_color, "
        "accent_color, tokens, contrast_passes, menu, home_sections, version, published_at, "
        "published_by_user_id) VALUES (:id, :state, :kind, :preset, '#000000', '#000000', '{}', "
        "1, '[]', '[]', 1, :published_at, :published_by)"
    )
    invalid = [
        {"state": "draft", "kind": "preset", "preset": "iris"},  # second draft
        {"state": "previous", "kind": "custom", "preset": "iris"},  # custom with a preset
        {"state": "published", "kind": "preset", "preset": "iris", "published_at": None},
    ]
    for values in invalid:
        params = {"id": uuid4().hex, "published_at": "2026-10-18", "published_by": uuid4().hex}
        params |= values
        with engine.begin() as connection, pytest.raises(IntegrityError):
            connection.execute(text(insert), params)

    command.downgrade(studio_alembic_config, "0008_planning_series_locations")
    with engine.connect() as connection:
        tables = set(inspect(connection).get_table_names())
        assert "studio_appearances" not in tables
        assert "studio_brand_assets" not in tables


def test_admin_list_indexes_migration(studio_alembic_config, studio_database_path) -> None:
    """0010 adds the admin list indexes (feature 002, T110) and drops them on downgrade."""
    expected = {
        "studio_class_sessions": {"ix_studio_class_sessions_title_lower"},
        "studio_content_pages": {
            "ix_studio_content_pages_title_lower",
            "ix_studio_content_pages_admin_order",
        },
        "studio_news_posts": {
            "ix_studio_news_posts_title_lower",
            "ix_studio_news_posts_admin_order",
        },
        "studio_bookings": {"ix_studio_bookings_roster_order"},
    }

    def index_names(table: str) -> set[str]:
        engine = create_engine(f"sqlite:///{studio_database_path}")
        with engine.connect() as connection:
            rows = connection.exec_driver_sql(
                "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ?", (table,)
            )
            return {row[0] for row in rows}

    command.upgrade(studio_alembic_config, "heads")
    for table, names in expected.items():
        assert names <= index_names(table)
    command.downgrade(studio_alembic_config, "0009_studio_appearance")
    for table, names in expected.items():
        assert not names & index_names(table)


def test_attendance_version_migration(studio_alembic_config, studio_database_path) -> None:
    """0011 adds ``attendance_version`` (feature 007, T022); existing rows read 0."""
    engine = create_engine(f"sqlite:///{studio_database_path}")

    def column() -> dict | None:
        with engine.connect() as connection:
            columns = inspect(connection).get_columns("studio_class_sessions")
        return next((c for c in columns if c["name"] == "attendance_version"), None)

    command.upgrade(studio_alembic_config, "0010_admin_list_indexes")
    assert column() is None
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "INSERT INTO studio_class_sessions (id, teacher_user_id, title, description,"
            " level_id, starts_at, ends_at, studio_timezone, capacity, price_minor, status,"
            " version, created_by_user_id, created_at, updated_at) VALUES"
            " ('11111111111111111111111111111111', '22222222222222222222222222222222', 'Old',"
            " '', (SELECT id FROM studio_class_levels LIMIT 1), '2026-01-01 10:00:00',"
            " '2026-01-01 11:00:00', 'Europe/Paris', 5, 0,"
            " 'scheduled', 1, '22222222222222222222222222222222', '2026-01-01 09:00:00',"
            " '2026-01-01 09:00:00')"
        )

    command.upgrade(studio_alembic_config, "heads")
    added = column()
    assert added is not None
    assert str(added["type"]).upper().startswith("INT")
    assert added["nullable"] is False
    with engine.connect() as connection:
        assert (
            connection.exec_driver_sql(
                "SELECT attendance_version FROM studio_class_sessions"
            ).scalar_one()
            == 0
        )

    command.downgrade(studio_alembic_config, "0010_admin_list_indexes")
    assert column() is None


def test_secondary_language_migration(studio_alembic_config, studio_database_path) -> None:
    """0012 adds ``secondary_language_enabled`` (feature 007, T101); existing rows read true."""
    engine = create_engine(f"sqlite:///{studio_database_path}")

    def column() -> dict | None:
        with engine.connect() as connection:
            columns = inspect(connection).get_columns("studio_profiles")
        return next((c for c in columns if c["name"] == "secondary_language_enabled"), None)

    command.upgrade(studio_alembic_config, "0011_attendance_version")
    assert column() is None
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "INSERT INTO studio_profiles (id, singleton_key, name, description, timezone,"
            " default_language, currency, location, created_at, updated_at) VALUES"
            " ('11111111111111111111111111111111', 1, 'Studio', '', 'Europe/Paris', 'fr',"
            " 'EUR', '{}', '2026-01-01 09:00:00', '2026-01-01 09:00:00')"
        )

    command.upgrade(studio_alembic_config, "heads")
    added = column()
    assert added is not None
    assert added["nullable"] is False
    with engine.connect() as connection:
        value = connection.exec_driver_sql(
            "SELECT secondary_language_enabled FROM studio_profiles"
        ).scalar_one()
    assert bool(value) is True

    command.downgrade(studio_alembic_config, "0011_attendance_version")
    assert column() is None


def test_content_authoring_media_refs_migration(
    studio_alembic_config, studio_database_path
) -> None:
    """0013 adds authoring columns and ``studio_media_references`` (feature 007, T079/T085)."""
    from uuid import uuid4

    from sqlalchemy.exc import IntegrityError

    engine = create_engine(f"sqlite:///{studio_database_path}")
    page_id, news_id, teacher_id = (uuid4().hex for _ in range(3))
    media_id, other_media_id, unknown_id = (uuid4().hex for _ in range(3))
    author_id, presentation_id = uuid4().hex, uuid4().hex

    def columns(table: str) -> dict[str, dict]:
        with engine.connect() as connection:
            return {c["name"]: c for c in inspect(connection).get_columns(table)}

    def img(media: str) -> str:
        return f'<p>x</p><img data-media-id="{media}" alt="a">'

    # Every sibling stream may add its own head; "heads" upgrades through all of them.
    command.upgrade(studio_alembic_config, "0010_admin_list_indexes")
    assert "author_access_ended_at" not in columns("studio_content_pages")
    assert "updated_by_user_id" not in columns("studio_news_posts")
    with engine.begin() as connection:
        for media, blob in ((media_id, b"aaaa"), (other_media_id, b"bb")):
            connection.exec_driver_sql(
                "INSERT INTO studio_media_assets (id, content_type, variant_480, variant_960,"
                " variant_1600, width, height, uploaded_by_user_id, created_at) VALUES"
                f" ('{media}', 'image/webp', ?, ?, ?, 10, 10, '{author_id}',"
                " '2026-01-01 00:00:00')",
                (blob, blob * 2, blob * 3),
            )
        connection.exec_driver_sql(
            "INSERT INTO studio_content_pages (id, slug, title, body, body_en, status,"
            " navigation_position, created_by_user_id, updated_by_user_id, version,"
            f" created_at, updated_at) VALUES ('{page_id}', 'p', 'P', '{img(media_id)}',"
            f" '{img(unknown_id)}', 'published', 0, '{author_id}', '{author_id}', 1,"
            " '2026-01-01 00:00:00', '2026-01-01 00:00:00')"
        )
        connection.exec_driver_sql(
            "INSERT INTO studio_news_posts (id, title, body, body_en, status, author_user_id,"
            f" version, created_at, updated_at) VALUES ('{news_id}', 'N', '{img(media_id)}',"
            f" '{img(media_id)}', 'draft', '{author_id}', 1, '2026-01-01 00:00:00',"
            " '2026-01-01 00:00:00')"
        )
        connection.exec_driver_sql(
            "INSERT INTO studio_presentations (id, state, tagline, introduction,"
            " introduction_en, practical_info, version, updated_by_user_id, updated_at)"
            f" VALUES ('{presentation_id}', 'draft', 'T', '{img(other_media_id)}', 'plain',"
            f" '{{}}', 1, '{author_id}', '2026-01-01 00:00:00')"
        )
        connection.exec_driver_sql(
            "INSERT INTO studio_teacher_profiles (teacher_user_id, bio, published, updated_at)"
            f" VALUES ('{teacher_id}', '{img(other_media_id)}', 1, '2026-01-01 00:00:00')"
        )

    command.upgrade(studio_alembic_config, "heads")

    for table in ("studio_content_pages", "studio_news_posts"):
        ended = columns(table)["author_access_ended_at"]
        assert ended["nullable"] is True
    updated_by = columns("studio_news_posts")["updated_by_user_id"]
    assert updated_by["nullable"] is False
    for name in ("home_title", "home_title_en"):
        assert columns("studio_presentations")[name]["nullable"] is True
    version = columns("studio_teacher_profiles")["version"]
    assert version["nullable"] is False
    assert columns("studio_teacher_profiles")["updated_by_user_id"]["nullable"] is True
    size = columns("studio_media_assets")["size_bytes"]
    assert size["nullable"] is False

    with engine.connect() as connection:
        inspector = inspect(connection)
        assert inspector.get_pk_constraint("studio_media_references")["constrained_columns"] == [
            "media_id",
            "item_kind",
            "item_id",
            "item_state",
        ] or set(inspector.get_pk_constraint("studio_media_references")["constrained_columns"]) == {
            "media_id",
            "item_kind",
            "item_id",
            "item_state",
        }
        fks = inspector.get_foreign_keys("studio_media_references")
        assert len(fks) == 1
        assert fks[0]["referred_table"] == "studio_media_assets"
        assert fks[0]["options"].get("ondelete") == "RESTRICT"
        assert any(
            ix["column_names"] == ["media_id"]
            for ix in inspector.get_indexes("studio_media_references")
        )
        assert connection.exec_driver_sql(
            "SELECT updated_by_user_id = author_user_id FROM studio_news_posts"
        ).scalar_one()
        assert (
            connection.exec_driver_sql("SELECT version FROM studio_teacher_profiles").scalar_one()
            == 1
        )
        sizes = dict(
            connection.exec_driver_sql("SELECT id, size_bytes FROM studio_media_assets").all()
        )
        assert sizes == {media_id: 24, other_media_id: 12}
        refs = {
            tuple(row)
            for row in connection.exec_driver_sql(
                "SELECT media_id, item_kind, item_id, item_state FROM studio_media_references"
            )
        }
        assert refs == {
            (media_id, "page", page_id, "published"),
            (media_id, "news", news_id, "published"),
            (other_media_id, "presentation", presentation_id, "draft"),
            (other_media_id, "teacher_bio", teacher_id, "published"),
        }
        # RESTRICT: a referenced asset cannot be deleted (enforced when foreign keys are on).
    with engine.begin() as connection:
        connection.exec_driver_sql("PRAGMA foreign_keys = ON")
        with pytest.raises(IntegrityError):
            connection.exec_driver_sql(f"DELETE FROM studio_media_assets WHERE id = '{media_id}'")

    command.downgrade(studio_alembic_config, "0010_admin_list_indexes")
    assert "author_access_ended_at" not in columns("studio_content_pages")
    assert "author_access_ended_at" not in columns("studio_news_posts")
    assert "updated_by_user_id" not in columns("studio_news_posts")
    assert "home_title" not in columns("studio_presentations")
    assert "version" not in columns("studio_teacher_profiles")
    assert "updated_by_user_id" not in columns("studio_teacher_profiles")
    assert "size_bytes" not in columns("studio_media_assets")
    with engine.connect() as connection:
        assert "studio_media_references" not in inspect(connection).get_table_names()


def test_appearance_menu_shape_migration(studio_alembic_config, studio_database_path) -> None:
    """0014 moves stored menus to the 007 shape and back (feature 007, T125a, plan § compat)."""
    import json
    from uuid import uuid4

    from sqlalchemy import text

    engine = create_engine(f"sqlite:///{studio_database_path}")
    page_a, page_b = str(uuid4()), str(uuid4())
    external = str(uuid4())
    old_menu = [
        {"key": "teachers", "visible": False},
        {"key": f"page:{page_a}", "visible": True},
        {"key": "home", "visible": True},
        {"key": f"page:{page_b}", "visible": False},
        {"key": "news", "visible": True},
    ]
    new_menu = [
        {"kind": "route", "id": "teachers", "visible": False},
        {"kind": "page", "id": page_a, "visible": True},
        {"kind": "route", "id": "home", "visible": True},
        {"kind": "page", "id": page_b, "visible": False},
        {"kind": "route", "id": "news", "visible": True},
    ]

    def columns() -> set[str]:
        with engine.connect() as connection:
            return {c["name"] for c in inspect(connection).get_columns("studio_appearances")}

    def menus() -> dict[str, list]:
        with engine.connect() as connection:
            rows = connection.execute(text("SELECT state, menu FROM studio_appearances")).all()
        return {state: json.loads(menu) for state, menu in rows}

    command.upgrade(studio_alembic_config, "0013_content_media_refs")
    assert not {"announcement", "footer"} & columns()
    insert = (
        "INSERT INTO studio_appearances (id, state, palette_kind, preset_id, main_color, "
        "accent_color, tokens, contrast_passes, menu, home_sections, version, published_at, "
        "published_by_user_id) VALUES (:id, :state, 'preset', 'iris', '#000000', '#000000', "
        "'{}', 1, :menu, '[]', 1, '2026-10-18', :by)"
    )
    with engine.begin() as connection:
        connection.execute(
            text("UPDATE studio_appearances SET menu = :menu WHERE state = 'draft'"),
            {"menu": json.dumps(old_menu)},
        )
        for state, menu in (("published", old_menu), ("previous", old_menu[:2])):
            connection.execute(
                text(insert),
                {"id": uuid4().hex, "state": state, "menu": json.dumps(menu), "by": uuid4().hex},
            )

    command.upgrade(studio_alembic_config, "heads")
    assert {"announcement", "footer"} <= columns()
    converted = menus()
    assert converted["draft"] == new_menu
    assert converted["published"] == new_menu
    assert converted["previous"] == new_menu[:2]  # a restore can't bring back a 005 menu
    with engine.connect() as connection:
        extras = connection.execute(
            text("SELECT announcement, footer FROM studio_appearances")
        ).all()
    assert all(row == (None, None) for row in extras)

    # The downgrade drops
    # external entries and custom labels, and keeps visibility and order.
    seven = [
        {"kind": "route", "id": "home", "visible": True, "label": {"fr": "Accueil", "en": None}},
        {"kind": "external", "id": external, "url": "https://example.org", "visible": True},
        {"kind": "page", "id": page_a, "visible": False, "label": {"fr": "Tarifs", "en": "Fees"}},
    ]
    with engine.begin() as connection:
        connection.execute(
            text("UPDATE studio_appearances SET menu = :menu WHERE state = 'draft'"),
            {"menu": json.dumps(seven)},
        )
        connection.execute(
            text("UPDATE studio_appearances SET menu = '[]' WHERE state = 'previous'")
        )
    command.downgrade(studio_alembic_config, "0013_content_media_refs")
    assert not {"announcement", "footer"} & columns()
    restored = menus()
    assert restored["draft"] == [
        {"key": "home", "visible": True},
        {"key": f"page:{page_a}", "visible": False},
    ]
    assert restored["published"] == old_menu
    assert restored["previous"] == []  # an empty menu stays as it is

    command.upgrade(studio_alembic_config, "heads")
    assert menus()["draft"] == [
        {"kind": "route", "id": "home", "visible": True},
        {"kind": "page", "id": page_a, "visible": False},
    ]


def test_appearance_colour_header_footer_migration(
    studio_alembic_config, studio_database_path
) -> None:
    """0016 adds the colour roles; old rows read ``subtle``, new rows ``balanced`` (T133)."""
    from uuid import uuid4

    from sqlalchemy import text

    engine = create_engine(f"sqlite:///{studio_database_path}")
    new_columns = {"secondary_color", "color_intensity", "header_color", "footer_color"}

    def columns() -> set[str]:
        with engine.connect() as connection:
            return {c["name"] for c in inspect(connection).get_columns("studio_appearances")}

    def rows() -> dict[str, tuple]:
        with engine.connect() as connection:
            result = connection.execute(
                text(
                    "SELECT state, secondary_color, color_intensity, header_color, footer_color "
                    "FROM studio_appearances"
                )
            ).all()
        return {row[0]: tuple(row[1:]) for row in result}

    command.upgrade(studio_alembic_config, "0015_merge_007_streams")
    assert {"announcement", "footer"} <= columns()
    assert not new_columns & columns()

    command.upgrade(studio_alembic_config, "0016_appearance_colour_roles")
    assert {"announcement", "footer"} | new_columns <= columns()
    # The seeded draft existed before the upgrade: it keeps the look it had.
    assert rows()["draft"] == (None, "subtle", "neutral", "neutral")

    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO studio_appearances (id, state, palette_kind, preset_id, main_color, "
                "accent_color, tokens, contrast_passes, menu, home_sections, version, "
                "published_at, published_by_user_id) VALUES (:id, 'published', 'preset', 'iris', "
                "'#000000', '#000000', '{}', 1, '[]', '[]', 1, '2026-10-24', :by)"
            ),
            {"id": uuid4().hex, "by": uuid4().hex},
        )
    assert rows()["published"] == (None, "balanced", "neutral", "neutral")

    command.downgrade(studio_alembic_config, "0015_merge_007_streams")
    assert not new_columns & columns()
    assert {"announcement", "footer"} <= columns()


def test_iris_preset_010_migration(studio_alembic_config, studio_database_path) -> None:
    """0017 moves Iris-preset draft/published rows to the design palette (feature 010, T011)."""
    import json
    from uuid import uuid4

    from sqlalchemy import text

    engine = create_engine(f"sqlite:///{studio_database_path}")
    old_tokens = {"light": {"surface": "#faf7f2", "primary": "#3f6b55"}, "dark": {}}
    insert = text(
        "INSERT INTO studio_appearances (id, state, palette_kind, preset_id, main_color, "
        "accent_color, tokens, contrast_passes, menu, home_sections, version, published_at, "
        "published_by_user_id, secondary_color, footer_color) VALUES (:id, :state, :kind, "
        ":preset, '#000000', '#000000', :tokens, 1, '[]', '[]', 1, '2026-10-24', :by, "
        ":secondary, :footer)"
    )

    def add(state, kind, preset, secondary, footer) -> str:
        row_id = uuid4().hex
        with engine.begin() as connection:
            connection.execute(
                insert,
                {
                    "id": row_id,
                    "state": state,
                    "kind": kind,
                    "preset": preset,
                    "tokens": json.dumps(old_tokens),
                    "by": uuid4().hex,
                    "secondary": secondary,
                    "footer": footer,
                },
            )
        return row_id

    command.upgrade(studio_alembic_config, "0016_appearance_colour_roles")
    with engine.begin() as connection:
        connection.execute(text("DELETE FROM studio_appearances"))
    # The unique state column allows one row per state.
    ids = {
        "draft": add("draft", "preset", "iris", "#7a6a3f", "neutral"),
        "published": add("published", "preset", "iris", "#123456", "accent"),
        "previous": add("previous", "custom", None, "#7a6a3f", "neutral"),
    }

    def row(name: str) -> tuple:
        with engine.connect() as connection:
            result = connection.execute(
                text(
                    "SELECT tokens, secondary_color, footer_color FROM studio_appearances "
                    "WHERE id = :id"
                ),
                {"id": ids[name]},
            ).one()
        tokens = result[0] if isinstance(result[0], dict) else json.loads(result[0])
        return tokens, result[1], result[2]

    command.upgrade(studio_alembic_config, "0017_iris_preset_010")
    tokens, secondary, footer = row("draft")
    assert tokens["light"]["surface"] == "#f7f5f0"
    assert tokens["light"]["primary"] == "#243329"
    assert tokens["dark"]["surface"] == "#161d18"
    assert (secondary, footer) == ("#d4a373", "main")
    # Owner-chosen secondary and footer are kept; the tokens still change.
    tokens, secondary, footer = row("published")
    assert tokens["light"]["surface"] == "#f7f5f0"
    assert (secondary, footer) == ("#123456", "accent")
    assert row("previous") == (old_tokens, "#7a6a3f", "neutral")

    command.downgrade(studio_alembic_config, "0016_appearance_colour_roles")
    tokens, secondary, footer = row("draft")
    assert tokens["light"]["surface"] == "#faf7f2"
    assert tokens["dark"]["surface"] == "#141816"
    assert (secondary, footer) == ("#7a6a3f", "neutral")
    assert row("published")[1:] == ("#123456", "accent")
    assert row("published")[0]["light"]["surface"] == "#faf7f2"
    assert row("previous") == (old_tokens, "#7a6a3f", "neutral")

    # Other presets and custom palettes are untouched; so is an Iris row in state previous.
    with engine.begin() as connection:
        connection.execute(
            text("UPDATE studio_appearances SET preset_id = 'ocean' WHERE id = :id"),
            {"id": ids["draft"]},
        )
        connection.execute(
            text(
                "UPDATE studio_appearances SET palette_kind = 'custom', preset_id = NULL "
                "WHERE id = :id"
            ),
            {"id": ids["published"]},
        )
        connection.execute(
            text(
                "UPDATE studio_appearances SET palette_kind = 'preset', preset_id = 'iris' "
                "WHERE id = :id"
            ),
            {"id": ids["previous"]},
        )
    command.upgrade(studio_alembic_config, "0017_iris_preset_010")
    for name in ("draft", "published", "previous"):
        assert row(name)[0]["light"]["surface"] == "#faf7f2"
    assert row("draft")[1:] == ("#7a6a3f", "neutral")
    assert row("published")[1:] == ("#123456", "accent")
    assert row("previous")[1:] == ("#7a6a3f", "neutral")


def test_0017_binds_appearance_ids_as_uuid(studio_alembic_config) -> None:
    """studio_appearances.id is uuid on PostgreSQL; a String bind fails there (uuid = varchar)."""
    import sqlalchemy as sa
    from alembic.script import ScriptDirectory

    module = (
        ScriptDirectory.from_config(studio_alembic_config)
        .get_revision("0017_iris_preset_010")
        .module
    )

    assert isinstance(module._appearances.c.id.type, sa.Uuid)


def test_migration_history_has_a_single_head(studio_alembic_config) -> None:
    """Parallel branches must be joined by a merge revision so ``upgrade head`` works."""
    from alembic.script import ScriptDirectory

    heads = ScriptDirectory.from_config(studio_alembic_config).get_heads()

    assert len(heads) == 1, f"multiple Alembic heads: {sorted(heads)}"


def test_revision_ids_fit_alembic_version_column(studio_alembic_config):
    """alembic_version.version_num is varchar(32) on PostgreSQL; SQLite doesn't enforce it."""
    from alembic.script import ScriptDirectory

    script = ScriptDirectory.from_config(studio_alembic_config)
    too_long = sorted(
        f"{rev.revision} ({len(rev.revision)} chars)"
        for rev in script.walk_revisions()
        if len(rev.revision) > 32
    )
    assert not too_long, f"revision IDs longer than 32 characters: {too_long}"
