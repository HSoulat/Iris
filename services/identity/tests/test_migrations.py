from uuid import uuid4

import pytest
from alembic import command
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.exc import IntegrityError


def test_initial_migration_creates_identity_tables_and_constraints(
    identity_alembic_config, identity_database_path
) -> None:
    command.upgrade(identity_alembic_config, "head")

    sync_url = f"sqlite:///{identity_database_path}"
    with create_engine(sync_url).connect() as connection:
        inspector = inspect(connection)
        assert {
            "identity_users",
            "identity_role_assignments",
            "identity_application_sessions",
            "identity_teacher_invitations",
            "identity_security_audit_events",
            "identity_outbox_events",
        }.issubset(inspector.get_table_names())
        role_indexes = {
            index["name"] for index in inspector.get_indexes("identity_role_assignments")
        }
        assert "uq_identity_active_teacher_role" in role_indexes

        connection.execute(
            text(
                "INSERT INTO identity_users "
                "(id, identity_subject, email, display_name, given_name, status) "
                "VALUES ('00000000-0000-0000-0000-000000000001', 'oidc|a', 'a@example.test', "
                "'A', 'A', 'active')"
            )
        )
        connection.execute(
            text(
                "INSERT INTO identity_users "
                "(id, identity_subject, email, display_name, given_name, status) "
                "VALUES ('00000000-0000-0000-0000-000000000002', 'oidc|b', 'b@example.test', "
                "'B', 'B', 'active')"
            )
        )
        connection.execute(
            text(
                "INSERT INTO identity_role_assignments "
                "(id, user_id, role, studio_id, status) "
                "VALUES ('10000000-0000-0000-0000-000000000001', "
                "'00000000-0000-0000-0000-000000000001', 'professor', "
                "'20000000-0000-0000-0000-000000000001', 'active')"
            )
        )
        try:
            connection.execute(
                text(
                    "INSERT INTO identity_role_assignments "
                    "(id, user_id, role, studio_id, status) "
                    "VALUES ('10000000-0000-0000-0000-000000000002', "
                    "'00000000-0000-0000-0000-000000000002', 'professor', "
                    "'20000000-0000-0000-0000-000000000001', 'active')"
                )
            )
        except IntegrityError as exc:
            assert "UNIQUE" in str(exc).upper()
        else:
            raise AssertionError("The database accepted a duplicate active professor role")


FEATURE_002_TABLES = {
    "identity_agreement_versions",
    "identity_agreement_acceptances",
    "identity_account_deletion_requests",
}


def test_web_experience_migration_adds_agreement_language_and_deletion(
    identity_alembic_config, identity_database_path
) -> None:
    from uuid import uuid4

    import pytest

    command.upgrade(identity_alembic_config, "0003_teacher_revocations")
    sync_url = f"sqlite:///{identity_database_path}"
    user_id = uuid4().hex
    with create_engine(sync_url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO identity_users (id, identity_subject, email, display_name, status) "
                "VALUES (:id, 'subject-1', 'ana@example.org', 'Ana', 'active')"
            ),
            {"id": user_id},
        )
    command.upgrade(identity_alembic_config, "head")

    engine = create_engine(sync_url)
    with engine.connect() as connection:
        inspector = inspect(connection)
        assert FEATURE_002_TABLES.issubset(inspector.get_table_names())
        assert (
            connection.execute(text("SELECT preferred_language FROM identity_users")).scalar_one()
            == "fr"
        )

        published = connection.execute(
            text(
                "SELECT version, state, terms_fr, terms_en, privacy_fr, privacy_en, published_at "
                "FROM identity_agreement_versions"
            )
        ).one()
        assert (published.version, published.state) == (1, "published")
        assert published.published_at is not None
        # SC-019: the 10-year payment record retention is stated in both languages.
        assert "10 ans" in published.privacy_fr
        assert "10 years" in published.privacy_en
        assert published.terms_fr and published.terms_en

    with engine.connect() as connection:
        bad_inserts = [
            # Language is fr or en only.
            (
                "UPDATE identity_users SET preferred_language = 'de'",
                {},
            ),
            # A published version needs all four texts.
            (
                "INSERT INTO identity_agreement_versions (id, version, state, terms_fr, "
                "published_at) VALUES (:id, 2, 'published', '<p>Conditions</p>', "
                "CURRENT_TIMESTAMP)",
                {"id": uuid4().hex},
            ),
            # Acceptance method is person, seed, or automatic.
            (
                "INSERT INTO identity_agreement_acceptances (user_id, agreement_version, "
                "accepted_at, method) VALUES (:user, 1, CURRENT_TIMESTAMP, 'bulk')",
                {"user": user_id},
            ),
            # Deletion status is in_progress or completed.
            (
                "INSERT INTO identity_account_deletion_requests (id, user_id, status, steps, "
                "requested_at) VALUES (:id, :user, 'cancelled', '{}', CURRENT_TIMESTAMP)",
                {"id": uuid4().hex, "user": user_id},
            ),
        ]
        for statement, params in bad_inserts:
            with pytest.raises(IntegrityError):
                connection.execute(text(statement), params)
            connection.rollback()

        # At most one draft.
        connection.execute(
            text(
                "INSERT INTO identity_agreement_versions (id, version, state) "
                "VALUES (:id, 2, 'draft')"
            ),
            {"id": uuid4().hex},
        )
        with pytest.raises(IntegrityError):
            connection.execute(
                text(
                    "INSERT INTO identity_agreement_versions (id, version, state) "
                    "VALUES (:id, 3, 'draft')"
                ),
                {"id": uuid4().hex},
            )
        connection.rollback()

        connection.execute(
            text(
                "INSERT INTO identity_agreement_acceptances (user_id, agreement_version, "
                "accepted_at) VALUES (:user, 1, CURRENT_TIMESTAMP)"
            ),
            {"user": user_id},
        )
        assert (
            connection.execute(
                text("SELECT method FROM identity_agreement_acceptances")
            ).scalar_one()
            == "person"
        )
        connection.rollback()
    engine.dispose()

    # Feature 003's 0004_test_signin chains after 0005, so step back to before both.
    command.downgrade(identity_alembic_config, "0003_teacher_revocations")
    with create_engine(sync_url).connect() as connection:
        inspector = inspect(connection)
        assert not FEATURE_002_TABLES & set(inspector.get_table_names())
        assert "preferred_language" not in {
            c["name"] for c in inspector.get_columns("identity_users")
        }


def test_test_signin_migration_adds_test_account_and_session_flags(
    identity_alembic_config, identity_database_path
) -> None:
    import pytest

    command.upgrade(identity_alembic_config, "0009_profile_fields")
    sync_url = f"sqlite:///{identity_database_path}"
    engine = create_engine(sync_url)
    with engine.connect() as connection:
        inspector = inspect(connection)
        columns = {
            table: {c["name"]: c for c in inspector.get_columns(table)}
            for table in ("identity_users", "identity_application_sessions")
        }
        for table, name in (
            ("identity_users", "is_test_account"),
            ("identity_application_sessions", "is_test_session"),
        ):
            column = columns[table][name]
            assert column["nullable"] is False
            assert str(column["default"]).strip("'\"()").lower() in {"0", "false"}

        connection.execute(
            text(
                "INSERT INTO identity_users "
                "(id, identity_subject, email, display_name, given_name, status) "
                "VALUES ('00000000-0000-0000-0000-000000000001', 'owner-x', 'x@example.org', "
                "'X', 'X', 'active')"
            )
        )
        assert connection.execute(
            text("SELECT is_test_account FROM identity_users")
        ).scalar_one() in (0, False)
        with pytest.raises(IntegrityError) as error:
            connection.execute(
                text(
                    "INSERT INTO identity_users "
                    "(id, identity_subject, email, display_name, given_name, status, "
                    "is_test_account) "
                    "VALUES ('00000000-0000-0000-0000-000000000002', 'owner-y', "
                    "'y@example.org', 'Y', 'Y', 'active', 1)"
                )
            )
        assert "ck_identity_users_test_account_identity" in str(error.value)
        connection.rollback()
        connection.execute(
            text(
                "INSERT INTO identity_users "
                "(id, identity_subject, email, display_name, given_name, status, "
                "is_test_account) "
                "VALUES ('00000000-0000-0000-0000-000000000003', 'iris-test:owner', "
                "'owner@test.iris.invalid', 'Test owner', 'Test', 'active', 1)"
            )
        )
        connection.rollback()
    engine.dispose()

    command.downgrade(identity_alembic_config, "0005_web_experience")
    with create_engine(sync_url).connect() as connection:
        inspector = inspect(connection)
        assert "is_test_account" not in {c["name"] for c in inspector.get_columns("identity_users")}
        assert "is_test_session" not in {
            c["name"] for c in inspector.get_columns("identity_application_sessions")
        }


def test_invitation_attempt_limit_migration(
    identity_alembic_config, identity_database_path
) -> None:
    """FR-022: failed-attempt counters and invitation lock columns, reversibly."""
    command.upgrade(identity_alembic_config, "head")
    sync_url = f"sqlite:///{identity_database_path}"
    with create_engine(sync_url).connect() as connection:
        inspector = inspect(connection)
        assert "identity_failed_attempts" in inspector.get_table_names()
        columns = {c["name"] for c in inspector.get_columns("identity_teacher_invitations")}
        assert {"failed_attempt_count", "locked_at"} <= columns
    command.downgrade(identity_alembic_config, "0004_test_signin")
    with create_engine(sync_url).connect() as connection:
        inspector = inspect(connection)
        assert "identity_failed_attempts" not in inspector.get_table_names()
        columns = {c["name"] for c in inspector.get_columns("identity_teacher_invitations")}
        assert "locked_at" not in columns


def test_admin_list_indexes_migration(identity_alembic_config, identity_database_path) -> None:
    """0007 adds the admin list indexes (feature 002, T110) and drops them on downgrade."""
    expected = {
        "identity_security_audit_events": {
            "ix_identity_audit_page_order",
            "ix_identity_audit_event_type",
            "ix_identity_audit_actor",
            "ix_identity_audit_subject",
        },
        "identity_teacher_invitations": {
            "ix_identity_teacher_invitations_email_lower",
            "ix_identity_teacher_invitations_page_order",
        },
    }

    def index_names(table: str) -> set[str]:
        with create_engine(f"sqlite:///{identity_database_path}").connect() as connection:
            rows = connection.exec_driver_sql(
                "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ?", (table,)
            )
            return {row[0] for row in rows}

    command.upgrade(identity_alembic_config, "head")
    for table, names in expected.items():
        assert names <= index_names(table)
    command.downgrade(identity_alembic_config, "0006_invitation_attempt_limits")
    for table, names in expected.items():
        assert not names & index_names(table)


def test_staff_student_role_migration(identity_alembic_config, identity_database_path) -> None:
    """0008 gives every owner and professor the student role (T105) and removes only those."""
    studio = "20000000-0000-0000-0000-000000000001"
    other_studio = "20000000-0000-0000-0000-000000000002"
    command.upgrade(identity_alembic_config, "0007_admin_list_indexes")
    engine = create_engine(f"sqlite:///{identity_database_path}")
    users = {name: uuid4().hex for name in ("owner", "prof", "both", "student", "gone")}
    with engine.begin() as connection:
        for name, uid in users.items():
            connection.execute(
                text(
                    "INSERT INTO identity_users (id, identity_subject, email, display_name, "
                    "status) VALUES (:id, :sub, :email, :name, 'active')"
                ),
                {"id": uid, "sub": f"sub-{name}", "email": f"{name}@x.test", "name": name},
            )

        def grant(name: str, role: str, status: str = "active", studio: str = studio) -> None:
            connection.execute(
                text(
                    "INSERT INTO identity_role_assignments (id, user_id, role, studio_id, "
                    "status) VALUES (:id, :user, :role, :studio, :status)"
                ),
                {
                    "id": uuid4().hex,
                    "user": users[name],
                    "role": role,
                    "studio": studio.replace("-", ""),
                    "status": status,
                },
            )

        grant("owner", "owner")
        grant("prof", "professor")
        grant("both", "owner", studio=other_studio)
        grant("both", "student", studio=other_studio)  # already a customer: kept on downgrade
        grant("student", "student")
        grant("gone", "professor", "revoked")  # a revoked professor is not staff

    def active(name: str) -> list[str]:
        with engine.connect() as connection:
            rows = connection.execute(
                text(
                    "SELECT role FROM identity_role_assignments "
                    "WHERE user_id = :user AND status = 'active' ORDER BY role"
                ),
                {"user": users[name]},
            )
            return [row[0] for row in rows]

    command.upgrade(identity_alembic_config, "head")
    assert active("owner") == ["owner", "student"]
    assert active("prof") == ["professor", "student"]
    assert active("both") == ["owner", "student"]
    assert active("student") == ["student"]
    assert active("gone") == []

    command.upgrade(identity_alembic_config, "head")  # nothing left to add
    assert active("owner") == ["owner", "student"]

    command.downgrade(identity_alembic_config, "0007_admin_list_indexes")
    assert active("owner") == ["owner"]
    assert active("prof") == ["professor"]
    assert active("both") == ["owner", "student"]
    assert active("student") == ["student"]


def test_profile_fields_migration(identity_alembic_config, identity_database_path) -> None:
    """0009 adds the profile columns, splits existing names (R3), and drops them again."""
    command.upgrade(identity_alembic_config, "0008_staff_student_role")
    engine = create_engine(f"sqlite:///{identity_database_path}")
    names = {
        "two": "Anne Martin",
        "three": "Jean Pierre Dupont",
        "one": "Madonna",
        "padded": "  Ada   Lovelace ",
        "hyphen": "Anne-Sophie D'Arcy",
        "accent": "Zoë",
        "cjk": "李",
        "compound": "Marie Claire Dupont",
    }
    ids = {key: uuid4().hex for key in names}
    with engine.begin() as connection:
        for key, name in names.items():
            connection.execute(
                text(
                    "INSERT INTO identity_users (id, identity_subject, email, display_name, "
                    "status) VALUES (:id, :sub, :email, :name, 'active')"
                ),
                {"id": ids[key], "sub": f"sub-{key}", "email": f"{key}@x.test", "name": name},
            )

    command.upgrade(identity_alembic_config, "0009_profile_fields")
    added = {
        "given_name",
        "family_name",
        "public_display_name",
        "phone",
        "address_line1",
        "address_line2",
        "address_postcode",
        "address_city",
        "address_country",
        "birth_date",
        "profile_version",
    }
    assert added <= {column["name"] for column in inspect(engine).get_columns("identity_users")}
    expected = {
        "two": ("Anne", "Martin"),
        "three": ("Jean Pierre", "Dupont"),
        "one": ("Madonna", ""),
        "padded": ("Ada", "Lovelace"),
        "hyphen": ("Anne-Sophie", "D'Arcy"),
        "accent": ("Zoë", ""),
        "cjk": ("李", ""),
        "compound": ("Marie Claire", "Dupont"),
    }
    with engine.connect() as connection:
        for key, pair in expected.items():
            row = connection.execute(
                text(
                    "SELECT given_name, family_name, profile_version, display_name "
                    "FROM identity_users WHERE id = :id"
                ),
                {"id": ids[key]},
            ).one()
            assert (row[0], row[1]) == pair
            assert row[2] == 1
            assert row[3] == names[key]  # display_name is left alone

    def insert_address(**address: str | None) -> None:
        values = {
            "address_line1": None,
            "address_postcode": None,
            "address_city": None,
            "address_country": None,
        } | address
        with engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO identity_users (id, identity_subject, email, display_name, "
                    "given_name, status, address_line1, address_postcode, address_city, "
                    "address_country) VALUES (:id, :sub, :email, 'X', 'X', 'active', "
                    ":address_line1, :address_postcode, :address_city, :address_country)"
                ),
                {"id": uuid4().hex, "sub": uuid4().hex, "email": f"{uuid4().hex}@x.test"} | values,
            )

    insert_address()  # no address
    insert_address(
        address_line1="1 rue A",
        address_postcode="75001",
        address_city="Paris",
        address_country="FR",
    )
    with pytest.raises(IntegrityError):
        insert_address(address_line1="1 rue A")
    with pytest.raises(IntegrityError):
        insert_address(address_postcode="75001", address_city="Paris", address_country="FR")

    # batch_alter_table recreates the table on SQLite: the older CHECK must survive.
    with pytest.raises(IntegrityError) as check_error, engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO identity_users (id, identity_subject, email, display_name, "
                "given_name, status, is_test_account) VALUES (:id, 'real-sub', "
                "'real@example.org', 'R', 'R', 'active', 1)"
            ),
            {"id": uuid4().hex},
        )
    assert "ck_identity_users_test_account_identity" in str(check_error.value)

    tables = inspect(engine)
    assert "identity_email_changes" in tables.get_table_names()
    foreign_key = tables.get_foreign_keys("identity_email_changes")[0]
    assert foreign_key["referred_table"] == "identity_users"
    assert foreign_key["options"].get("ondelete") == "CASCADE"
    unique = {
        tuple(c["column_names"]) for c in tables.get_unique_constraints("identity_email_changes")
    }
    assert ("token_hash",) in unique

    command.downgrade(identity_alembic_config, "0008_staff_student_role")
    assert "identity_email_changes" not in inspect(engine).get_table_names()
    remaining = {column["name"] for column in inspect(engine).get_columns("identity_users")}
    assert not added & remaining
    assert "display_name" in remaining


def test_web_sign_in_migration_creates_authorization_requests(
    identity_alembic_config, identity_database_path
) -> None:
    """0010 adds identity_authorization_requests with a unique state and a mode CHECK."""
    command.upgrade(identity_alembic_config, "0009_profile_fields")
    engine = create_engine(f"sqlite:///{identity_database_path}")
    assert "identity_authorization_requests" not in inspect(engine).get_table_names()

    command.upgrade(identity_alembic_config, "0010_web_sign_in")
    tables = inspect(engine)
    columns = {c["name"]: c for c in tables.get_columns("identity_authorization_requests")}
    assert set(columns) == {
        "id",
        "state_digest",
        "binding_digest",
        "nonce",
        "code_verifier",
        "mode",
        "return_to",
        "session_id",
        "created_at",
        "expires_at",
    }
    assert columns["session_id"]["nullable"] is True
    assert columns["state_digest"]["nullable"] is False
    foreign_key = tables.get_foreign_keys("identity_authorization_requests")[0]
    assert foreign_key["referred_table"] == "identity_application_sessions"

    def insert(state: str, mode: str = "sign-in") -> None:
        with engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO identity_authorization_requests (id, state_digest, "
                    "binding_digest, nonce, code_verifier, mode, return_to, expires_at) "
                    "VALUES (:id, :state, 'b', 'n', 'v', :mode, '/', '2030-01-01 00:00:00')"
                ),
                {"id": uuid4().hex, "state": state, "mode": mode},
            )

    insert("state-1")
    with pytest.raises(IntegrityError):
        insert("state-1")
    with pytest.raises(IntegrityError):
        insert("state-2", mode="other")

    command.downgrade(identity_alembic_config, "0009_profile_fields")
    assert "identity_authorization_requests" not in inspect(engine).get_table_names()


def test_web_sign_in_migration_revokes_and_drops_test_session_flags(
    identity_alembic_config, identity_database_path
) -> None:
    """FR-013: test sessions are revoked, then the test-account columns and CHECK go away."""
    command.upgrade(identity_alembic_config, "0009_profile_fields")
    engine = create_engine(f"sqlite:///{identity_database_path}")
    user_id, test_session, real_session = uuid4().hex, uuid4().hex, uuid4().hex
    with engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO identity_users (id, identity_subject, email, display_name, "
                "given_name, status) VALUES (:id, 'iris-test:a', 'a@test.invalid', 'A', 'A', "
                "'active')"
            ),
            {"id": user_id},
        )
        for sid, flag in ((test_session, 1), (real_session, 0)):
            connection.execute(
                text(
                    "INSERT INTO identity_application_sessions (id, user_id, session_type, "
                    "expires_at, "
                    "is_test_session) VALUES (:id, :user, 'web', '2030-01-01 00:00:00', :flag)"
                ),
                {"id": sid, "user": user_id, "flag": flag},
            )

    command.upgrade(identity_alembic_config, "0010_web_sign_in")
    inspector = inspect(engine)
    assert "is_test_session" not in {
        c["name"] for c in inspector.get_columns("identity_application_sessions")
    }
    assert "is_test_account" not in {c["name"] for c in inspector.get_columns("identity_users")}
    with engine.connect() as connection:
        rows = dict(
            connection.execute(
                text("SELECT id, revoked_at IS NOT NULL FROM identity_application_sessions")
            ).all()
        )
    assert rows[test_session] and not rows[real_session]

    command.downgrade(identity_alembic_config, "0009_profile_fields")
    columns = {c["name"] for c in inspect(engine).get_columns("identity_users")}
    assert "is_test_account" in columns
    with pytest.raises(IntegrityError) as error, engine.begin() as connection:
        connection.execute(
            text(
                "INSERT INTO identity_users (id, identity_subject, email, display_name, "
                "given_name, status, is_test_account) VALUES (:id, 'real', 'r@example.org', "
                "'R', 'R', 'active', 1)"
            ),
            {"id": uuid4().hex},
        )
    assert "ck_identity_users_test_account_identity" in str(error.value)
