from alembic import command
from sqlalchemy import create_engine, inspect


def test_migration_harness_uses_an_isolated_database(
    commerce_alembic_config, commerce_database_path
) -> None:
    command.upgrade(commerce_alembic_config, "head")

    with create_engine(f"sqlite:///{commerce_database_path}").connect() as connection:
        tables = inspect(connection).get_table_names()
        assert "alembic_version" in tables
        assert "commerce_outbox_events" in tables


FEATURE_002_TABLES = {
    "commerce_vat_settings",
    "commerce_finance_adjustments",
    "commerce_payment_party_snapshots",
}


def _seed_pre_feature_002(database_path) -> dict[str, str]:
    """Payments and refunds as they exist before feature 002, to check its backfills."""
    from datetime import UTC, datetime
    from uuid import uuid4

    from sqlalchemy import text

    ids = {name: uuid4().hex for name in ("confirmed", "refunded", "pending", "refund")}
    updated = datetime(2026, 9, 30, 22, 30, tzinfo=UTC)  # 1 October 00:30 in Paris
    with create_engine(f"sqlite:///{database_path}").begin() as connection:
        for name, status in (
            ("confirmed", "confirmed"),
            ("refunded", "refunded"),
            ("pending", "pending"),
        ):
            connection.execute(
                text(
                    "INSERT INTO commerce_payments (id, student_user_id, purchase_type, "
                    "purchase_reference, provider, amount_minor, discount_minor, currency, "
                    "status, idempotency_key, version, created_at, updated_at) VALUES (:id, "
                    ":student, 'class_booking', :ref, 'sandbox', 1500, 0, 'EUR', :status, :key, "
                    "1, :created, :updated)"
                ),
                {
                    "id": ids[name],
                    "student": uuid4().hex,
                    "ref": uuid4().hex,
                    "status": status,
                    "key": name,
                    "created": datetime(2026, 9, 29, 8, 0, tzinfo=UTC),
                    "updated": updated,
                },
            )
        connection.execute(
            text(
                "INSERT INTO commerce_refunds (id, payment_id, amount_minor, reason, status, "
                "idempotency_key, attempts, version, created_at, updated_at) VALUES (:id, "
                ":payment, 1500, 'student_cancellation', 'succeeded', 'refund-1', 1, 1, "
                ":updated, :updated)"
            ),
            {"id": ids["refund"], "payment": ids["refunded"], "updated": updated},
        )
    return ids


def test_finance_vat_migration_adds_schema_and_backfills(
    commerce_alembic_config, commerce_database_path
) -> None:
    import re

    import pytest
    from sqlalchemy import text
    from sqlalchemy.exc import IntegrityError

    command.upgrade(commerce_alembic_config, "0003_pass_offers_and_vouchers")
    ids = _seed_pre_feature_002(commerce_database_path)
    command.upgrade(commerce_alembic_config, "head")

    engine = create_engine(f"sqlite:///{commerce_database_path}")
    with engine.connect() as connection:
        inspector = inspect(connection)
        assert FEATURE_002_TABLES.issubset(inspector.get_table_names())
        payment_columns = {c["name"]: c for c in inspector.get_columns("commerce_payments")}
        assert {
            "confirmed_at",
            "reference",
            "vat_status",
            "vat_rate_bp",
            "local_timezone",
            "local_date",
        }.issubset(payment_columns)
        assert payment_columns["reference"]["nullable"] is False
        assert payment_columns["local_timezone"]["nullable"] is False
        refund_columns = {c["name"] for c in inspector.get_columns("commerce_refunds")}
        assert {
            "completed_at",
            "vat_status",
            "vat_rate_bp",
            "policy_override",
            "note",
            "local_timezone",
            "local_date",
        }.issubset(refund_columns)

        rows = {
            row.id: row
            for row in connection.execute(
                text(
                    "SELECT id, confirmed_at, reference, vat_status, vat_rate_bp, "
                    "local_timezone, local_date FROM commerce_payments"
                )
            )
        }
        # Confirmed and later-refunded payments were confirmed: both get confirmed_at.
        assert rows[ids["confirmed"]].confirmed_at is not None
        assert rows[ids["refunded"]].confirmed_at is not None
        assert rows[ids["pending"]].confirmed_at is None
        assert rows[ids["pending"]].local_date is None
        # 22:30 UTC on 30 September is 1 October in Paris.
        assert str(rows[ids["confirmed"]].local_date) == "2026-10-01"
        assert {row.vat_status for row in rows.values()} == {"exempt"}
        assert {row.vat_rate_bp for row in rows.values()} == {None}
        assert {row.local_timezone for row in rows.values()} == {"Europe/Paris"}
        references = [row.reference for row in rows.values()]
        assert len(set(references)) == len(references)
        assert all(re.fullmatch(r"PAY-\d{8}-[0-9A-F]{6}", ref) for ref in references)

        refund = connection.execute(
            text(
                "SELECT completed_at, vat_status, local_date FROM commerce_refunds WHERE id = :id"
            ),
            {"id": ids["refund"]},
        ).one()
        assert refund.completed_at is not None
        assert refund.vat_status == "exempt"
        assert str(refund.local_date) == "2026-10-01"

        vat = connection.execute(text("SELECT status, rate_bp FROM commerce_vat_settings")).all()
        assert [tuple(row) for row in vat] == [("exempt", None)]

    with engine.connect() as connection:
        # An owner partial refund needs its note (data model Refund.note).
        with pytest.raises(IntegrityError):
            connection.execute(
                text(
                    "INSERT INTO commerce_refunds (id, payment_id, amount_minor, reason, status, "
                    "idempotency_key, attempts, version, vat_status, local_timezone, "
                    "policy_override) VALUES (:id, :payment, 500, 'owner_partial', 'pending', "
                    "'partial-1', 0, 1, 'exempt', 'Europe/Paris', 0)"
                ),
                {"id": ids["refund"][::-1], "payment": ids["confirmed"]},
            )
        connection.rollback()
        # Registered VAT needs a rate in 1..10,000 basis points.
        with pytest.raises(IntegrityError):
            connection.execute(
                text(
                    "INSERT INTO commerce_vat_settings (id, status, rate_bp, effective_from) "
                    "VALUES (:id, 'registered', NULL, CURRENT_TIMESTAMP)"
                ),
                {"id": ids["refund"][::-1]},
            )
        connection.rollback()
        with pytest.raises(IntegrityError):
            connection.execute(
                text(
                    "INSERT INTO commerce_finance_adjustments (id, reference, payment_id, "
                    "amount_minor, reason, vat_status, local_timezone, local_date, recorded_at, "
                    "recorded_by_user_id) VALUES (:id, 'ADJ-20261001-ABCDEF', :payment, 0, "
                    "'Correction', 'exempt', 'Europe/Paris', '2026-10-01', CURRENT_TIMESTAMP, :id)"
                ),
                {"id": ids["refund"][::-1], "payment": ids["confirmed"]},
            )
        connection.rollback()
    engine.dispose()

    # Feature 003's 0005_test_transactions chains after 0004, so step back to before both.
    command.downgrade(commerce_alembic_config, "0003_pass_offers_and_vouchers")
    with create_engine(f"sqlite:///{commerce_database_path}").connect() as connection:
        inspector = inspect(connection)
        assert not FEATURE_002_TABLES & set(inspector.get_table_names())
        assert "reference" not in {c["name"] for c in inspector.get_columns("commerce_payments")}
        assert "note" not in {c["name"] for c in inspector.get_columns("commerce_refunds")}


def test_test_transaction_migration_adds_the_marker(
    commerce_alembic_config, commerce_database_path
) -> None:
    command.upgrade(commerce_alembic_config, "0005_test_transactions")
    sync_url = f"sqlite:///{commerce_database_path}"
    with create_engine(sync_url).connect() as connection:
        column = {c["name"]: c for c in inspect(connection).get_columns("commerce_payments")}[
            "is_test_transaction"
        ]
        assert column["nullable"] is False
    command.downgrade(commerce_alembic_config, "0004_finance_vat")
    with create_engine(sync_url).connect() as connection:
        names = {c["name"] for c in inspect(connection).get_columns("commerce_payments")}
        assert "is_test_transaction" not in names


def test_per_student_voucher_limit_migration_defaults_to_one(
    commerce_alembic_config, commerce_database_path
) -> None:
    command.upgrade(commerce_alembic_config, "head")
    sync_url = f"sqlite:///{commerce_database_path}"
    with create_engine(sync_url).connect() as connection:
        column = {c["name"]: c for c in inspect(connection).get_columns("commerce_voucher_offers")}[
            "per_student_limit"
        ]
        assert column["nullable"] is False
        assert str(column["default"]).strip("'\"") == "1"
    command.downgrade(commerce_alembic_config, "0005_test_transactions")
    with create_engine(sync_url).connect() as connection:
        names = {c["name"] for c in inspect(connection).get_columns("commerce_voucher_offers")}
        assert "per_student_limit" not in names


def test_report_snapshot_migration_backfills_ledger_dates_and_adds_columns(
    commerce_alembic_config, commerce_database_path
) -> None:
    from datetime import UTC, datetime
    from uuid import uuid4

    import pytest
    from sqlalchemy import text
    from sqlalchemy.exc import IntegrityError

    command.upgrade(commerce_alembic_config, "0007_voucher_attempt_limits")
    sync_url = f"sqlite:///{commerce_database_path}"
    entry_id = uuid4().hex
    with create_engine(sync_url).begin() as connection:
        connection.execute(
            text(
                "INSERT INTO commerce_pass_ledger_entries (id, student_pass_id, entry_type, "
                "session_delta, idempotency_key, created_by, created_at) VALUES (:id, :pass, "
                "'consume', -1, 'old-entry', 'student', :at)"
            ),
            # 22:30 UTC on 30 September is 1 October in Paris.
            {"id": entry_id, "pass": uuid4().hex, "at": datetime(2026, 9, 30, 22, 30, tzinfo=UTC)},
        )

    command.upgrade(commerce_alembic_config, "head")
    with create_engine(sync_url).connect() as connection:
        inspector = inspect(connection)
        payment_columns = {c["name"]: c for c in inspector.get_columns("commerce_payments")}
        for name in ("item_title", "item_title_en", "item_starts_at"):
            assert payment_columns[name]["nullable"] is True
        ledger = {c["name"]: c for c in inspector.get_columns("commerce_pass_ledger_entries")}
        assert ledger["local_timezone"]["nullable"] is False
        assert ledger["local_date"]["nullable"] is False
        indexes = {i["name"] for i in inspector.get_indexes("commerce_pass_ledger_entries")}
        assert "ix_commerce_pass_ledger_local_date" in indexes
        row = connection.execute(
            text("SELECT local_timezone, local_date FROM commerce_pass_ledger_entries")
        ).one()
        assert (row.local_timezone, str(row.local_date)) == ("Europe/Paris", "2026-10-01")
        adjustment_columns = {
            c["name"]: c for c in inspector.get_columns("commerce_finance_adjustments")
        }
        assert adjustment_columns["idempotency_key"]["nullable"] is True

    # The adjustment key is unique and 16 to 128 characters long.
    payment_id = uuid4().hex

    def adjustment(key: str | None, reference: str) -> None:
        with create_engine(sync_url).begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO commerce_finance_adjustments (id, reference, payment_id, "
                    "amount_minor, reason, vat_status, local_timezone, local_date, recorded_at, "
                    "recorded_by_user_id, idempotency_key) VALUES (:id, :reference, :payment, "
                    "100, 'Fix', 'exempt', 'Europe/Paris', '2026-10-01', CURRENT_TIMESTAMP, "
                    ":id, :key)"
                ),
                {"id": uuid4().hex, "reference": reference, "payment": payment_id, "key": key},
            )

    adjustment("k" * 16, "ADJ-1")
    adjustment(None, "ADJ-2")
    adjustment(None, "ADJ-3")  # NULL keys never collide
    with pytest.raises(IntegrityError):
        adjustment("k" * 16, "ADJ-4")
    with pytest.raises(IntegrityError):
        adjustment("short", "ADJ-5")
    with pytest.raises(IntegrityError):
        adjustment("k" * 129, "ADJ-6")

    command.downgrade(commerce_alembic_config, "0007_voucher_attempt_limits")
    with create_engine(sync_url).connect() as connection:
        inspector = inspect(connection)
        assert "item_title" not in {c["name"] for c in inspector.get_columns("commerce_payments")}
        assert "local_date" not in {
            c["name"] for c in inspector.get_columns("commerce_pass_ledger_entries")
        }
        assert "idempotency_key" not in {
            c["name"] for c in inspector.get_columns("commerce_finance_adjustments")
        }


def test_admin_list_indexes_migration(commerce_alembic_config, commerce_database_path) -> None:
    """0009 adds the admin list indexes (feature 002, T110) and drops them on downgrade."""
    expected = {
        "commerce_pass_offers": {
            "ix_commerce_pass_offers_name_lower",
            "ix_commerce_pass_offers_admin_order",
        },
        "commerce_voucher_offers": {"ix_commerce_voucher_offers_admin_order"},
        "commerce_finance_adjustments": {
            "ix_commerce_finance_adjustments_reference_lower",
            "ix_commerce_finance_adjustments_recorded",
        },
    }

    def index_names(table: str) -> set[str]:
        with create_engine(f"sqlite:///{commerce_database_path}").connect() as connection:
            rows = connection.exec_driver_sql(
                "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ?", (table,)
            )
            return {row[0] for row in rows}

    command.upgrade(commerce_alembic_config, "head")
    for table, names in expected.items():
        assert names <= index_names(table)
    command.downgrade(commerce_alembic_config, "0008_report_snapshots")
    for table, names in expected.items():
        assert not names & index_names(table)


def test_voucher_code_display_migration(commerce_alembic_config, commerce_database_path) -> None:
    """0010 adds code_display and retires pre-007 vouchers (feature 007, T062, FR-021a)."""
    from uuid import uuid4

    sync_url = f"sqlite:///{commerce_database_path}"
    command.upgrade(commerce_alembic_config, "0009_admin_list_indexes")
    voucher_ids = [uuid4().hex, uuid4().hex]
    redemption_id, payment_id = uuid4().hex, uuid4().hex
    with create_engine(sync_url).begin() as connection:
        for index, voucher_id in enumerate(voucher_ids):
            connection.exec_driver_sql(
                "INSERT INTO commerce_voucher_offers (id, code_digest, discount_type, "
                "discount_value, eligibility, valid_from, redemption_limit, per_student_limit, "
                "status, version, created_by) VALUES (?, ?, 'percentage', 10, 'all', "
                "'2026-01-01 00:00:00', 5, 1, 'active', 1, ?)",
                (voucher_id, f"digest-{index}", uuid4().hex),
            )
        connection.exec_driver_sql(
            "INSERT INTO commerce_voucher_redemptions (id, voucher_offer_id, student_user_id, "
            "payment_id, discount_minor, currency, status, redeemed_at) "
            "VALUES (?, ?, ?, ?, 100, 'EUR', 'redeemed', '2026-01-02 00:00:00')",
            (redemption_id, voucher_ids[0], uuid4().hex, payment_id),
        )

    command.upgrade(commerce_alembic_config, "0010_voucher_code_display")
    with create_engine(sync_url).connect() as connection:
        columns = {c["name"]: c for c in inspect(connection).get_columns("commerce_voucher_offers")}
        assert columns["code_display"]["nullable"] is True
        rows = connection.exec_driver_sql(
            "SELECT id, status, code_digest, code_display FROM commerce_voucher_offers"
        ).fetchall()
        assert len(rows) == 2
        for voucher_id, status, digest, display in rows:
            assert status == "inactive"
            assert digest == f"retired:{voucher_id}"
            assert display is None
        redemptions = connection.exec_driver_sql(
            "SELECT id, voucher_offer_id, status FROM commerce_voucher_redemptions"
        ).fetchall()
        assert [tuple(r) for r in redemptions] == [(redemption_id, voucher_ids[0], "redeemed")]
        assert (
            connection.exec_driver_sql("SELECT count(*) FROM commerce_payments").scalar_one() == 0
        )
        uniques = inspect(connection).get_unique_constraints("commerce_voucher_offers")
        assert any(u["column_names"] == ["code_digest"] for u in uniques)

    command.downgrade(commerce_alembic_config, "0009_admin_list_indexes")
    with create_engine(sync_url).connect() as connection:
        names = {c["name"] for c in inspect(connection).get_columns("commerce_voucher_offers")}
        assert "code_display" not in names
        rows = connection.exec_driver_sql(
            "SELECT id, status, code_digest FROM commerce_voucher_offers"
        ).fetchall()
        assert len(rows) == 2
        assert all(r[1] == "inactive" and r[2] == f"retired:{r[0]}" for r in rows)


def test_voucher_code_encryption_migration_round_trips(
    commerce_alembic_config, commerce_database_path, monkeypatch
) -> None:
    """0011 seals codes, keys the digest, drops code_display; the downgrade restores them."""
    import hashlib
    import os
    from uuid import UUID, uuid4

    import pytest

    from commerce.voucher_crypto import decrypt_code, lookup_digest

    sync_url = f"sqlite:///{commerce_database_path}"
    command.upgrade(commerce_alembic_config, "0010_voucher_code_display")
    coded, retired = uuid4(), uuid4()
    with create_engine(sync_url).begin() as connection:
        for voucher_id, digest, display in (
            (coded, hashlib.sha256(b"SPRING15").hexdigest(), "SPRING15"),
            (retired, f"retired:{retired.hex}", None),
        ):
            connection.exec_driver_sql(
                "INSERT INTO commerce_voucher_offers (id, code_digest, code_display, "
                "discount_type, discount_value, eligibility, valid_from, redemption_limit, "
                "per_student_limit, status, version, created_by) VALUES (?, ?, ?, "
                "'percentage', 10, 'all', '2026-01-01 00:00:00', 5, 1, 'active', 1, ?)",
                (voucher_id.hex, digest, display, uuid4().hex),
            )

    # With codes to convert, a missing key fails with a clear message.
    key = os.environ["COMMERCE_VOUCHER_CODE_KEY"]
    monkeypatch.delenv("COMMERCE_VOUCHER_CODE_KEY")
    with pytest.raises(RuntimeError, match="COMMERCE_VOUCHER_CODE_KEY"):
        command.upgrade(commerce_alembic_config, "head")
    monkeypatch.setenv("COMMERCE_VOUCHER_CODE_KEY", "YWJjZA==")  # valid base64, too short
    with pytest.raises(RuntimeError, match="at least 32 bytes"):
        command.upgrade(commerce_alembic_config, "head")
    monkeypatch.setenv("COMMERCE_VOUCHER_CODE_KEY", key)
    command.upgrade(commerce_alembic_config, "head")
    with create_engine(sync_url).connect() as connection:
        names = {c["name"] for c in inspect(connection).get_columns("commerce_voucher_offers")}
        assert "code_display" not in names and "code_ciphertext" in names
        indexes = inspect(connection).get_indexes("commerce_voucher_offers")
        assert not any("code_display" in (i["column_names"] or []) for i in indexes)
        rows = {
            UUID(str(r[0])): (r[1], r[2])
            for r in connection.exec_driver_sql(
                "SELECT id, code_digest, code_ciphertext FROM commerce_voucher_offers"
            )
        }
        digest, ciphertext = rows[coded]
        assert digest == lookup_digest("SPRING15")
        assert "SPRING15" not in ciphertext
        assert decrypt_code(ciphertext, coded) == "SPRING15"
        assert rows[retired] == (f"retired:{retired.hex}", None)

    command.downgrade(commerce_alembic_config, "0010_voucher_code_display")
    with create_engine(sync_url).connect() as connection:
        names = {c["name"] for c in inspect(connection).get_columns("commerce_voucher_offers")}
        assert "code_ciphertext" not in names and "code_display" in names
        rows = {
            UUID(str(r[0])): (r[1], r[2])
            for r in connection.exec_driver_sql(
                "SELECT id, code_digest, code_display FROM commerce_voucher_offers"
            )
        }
        assert rows[coded] == (hashlib.sha256(b"SPRING15").hexdigest(), "SPRING15")
        assert rows[retired] == (f"retired:{retired.hex}", None)


def test_remove_test_transactions_migration_drops_and_restores_the_marker(
    commerce_alembic_config, commerce_database_path
) -> None:
    command.upgrade(commerce_alembic_config, "head")
    sync_url = f"sqlite:///{commerce_database_path}"
    with create_engine(sync_url).connect() as connection:
        names = {c["name"] for c in inspect(connection).get_columns("commerce_payments")}
        assert "is_test_transaction" not in names
    command.downgrade(commerce_alembic_config, "0011_voucher_code_encryption")
    with create_engine(sync_url).connect() as connection:
        column = {c["name"]: c for c in inspect(connection).get_columns("commerce_payments")}[
            "is_test_transaction"
        ]
        assert column["nullable"] is False
