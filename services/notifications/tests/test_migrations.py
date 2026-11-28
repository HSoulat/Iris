from alembic import command
from sqlalchemy import create_engine, inspect


def test_migration_harness_uses_an_isolated_database(
    notifications_alembic_config, notifications_database_path
) -> None:
    command.upgrade(notifications_alembic_config, "head")

    with create_engine(f"sqlite:///{notifications_database_path}").connect() as connection:
        tables = inspect(connection).get_table_names()
        assert "alembic_version" in tables
        assert "notifications_inbox_events" in tables


def test_delivery_language_migration(
    notifications_alembic_config, notifications_database_path
) -> None:
    from uuid import uuid4

    import pytest
    from sqlalchemy import text
    from sqlalchemy.exc import IntegrityError

    command.upgrade(notifications_alembic_config, "0002_delivery_and_devices")
    url = f"sqlite:///{notifications_database_path}"
    with create_engine(url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO notifications_deliveries (id, event_id, recipient_user_id, channel, "
                "template_key, status, attempt_count) VALUES (:id, :id, :id, 'email', "
                "'booking_confirmed', 'sent', 1)"
            ),
            {"id": uuid4().hex},
        )
    command.upgrade(notifications_alembic_config, "head")

    engine = create_engine(url)
    with engine.connect() as connection:
        column = {
            c["name"]: c for c in inspect(connection).get_columns("notifications_deliveries")
        }["language"]
        assert column["nullable"] is False
        # Deliveries sent before this revision were rendered in French, the default.
        assert (
            connection.execute(text("SELECT language FROM notifications_deliveries")).scalar_one()
            == "fr"
        )
        with pytest.raises(IntegrityError):
            connection.execute(text("UPDATE notifications_deliveries SET language = 'de'"))
        connection.rollback()
    engine.dispose()

    # Feature 003's 0004_test_outbox chains after 0003, so step back to before both.
    command.downgrade(notifications_alembic_config, "0002_delivery_and_devices")
    with create_engine(url).connect() as connection:
        assert "language" not in {
            c["name"] for c in inspect(connection).get_columns("notifications_deliveries")
        }


def test_remove_test_outbox_migration(
    notifications_alembic_config, notifications_database_path
) -> None:
    from uuid import uuid4

    from sqlalchemy import text

    command.upgrade(notifications_alembic_config, "0004_test_outbox")
    url = f"sqlite:///{notifications_database_path}"
    held_id = uuid4().hex
    with create_engine(url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO notifications_deliveries (id, event_id, recipient_user_id, channel, "
                "template_key, status, attempt_count, language) VALUES (:id, :id, :id, 'email', "
                "'booking_confirmed', 'held_test', 1, 'fr')"
            ),
            {"id": held_id},
        )
    command.upgrade(notifications_alembic_config, "head")

    engine = create_engine(url)
    with engine.connect() as connection:
        assert "notifications_test_outbox_messages" not in inspect(connection).get_table_names()
        row = connection.execute(
            text("SELECT status, last_error FROM notifications_deliveries")
        ).one()
        assert tuple(row) == ("failed", "test_outbox_removed")
    engine.dispose()

    command.downgrade(notifications_alembic_config, "0004_test_outbox")
    with create_engine(url).connect() as connection:
        assert "notifications_test_outbox_messages" in inspect(connection).get_table_names()
        assert (
            connection.execute(
                text("SELECT count(*) FROM notifications_test_outbox_messages")
            ).scalar_one()
            == 0
        )
