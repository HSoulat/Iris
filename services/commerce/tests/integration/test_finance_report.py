"""Finance summary and report: line rules, totals, VAT, CSV/PDF output, and audit-first download
(FR-031 to FR-035, FR-053, FR-054, FR-068; research §4, §13, §21, §22, §25).

The scenarios run on SQLite and, when COMMERCE_TEST_POSTGRES_URL is set, on PostgreSQL.
"""

import asyncio
import csv
import io
import logging
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import httpx
import pytest
from fixtures.commerce_api import commerce_api, headers, migrated_url
from sqlalchemy import func, select

from commerce.domain.finance import report_lines, summarise
from commerce.domain.pass_ledger import consume, grant
from commerce.main import app
from commerce.models import (
    Base,
    FinanceAdjustment,
    PassOffer,
    Payment,
    PaymentPartySnapshot,
    Refund,
    StudentPass,
    VoucherOffer,
    VoucherRedemption,
)
from commerce.models.passes import PassLedgerEntry

BOM = "﻿"
EXEMPTION = "TVA non applicable, art. 293 B du CGI"
PARIS = ZoneInfo("Europe/Paris")
OWNER = uuid4()
ALICE, BOB, CAROL, DAVE, ERIN = (uuid4() for _ in range(5))
SECRET = "sandbox_pay_provider_secret_123"


@pytest.fixture(params=["sqlite", "postgresql"])
def database_url(request, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[str]:
    yield from migrated_url(request.param, tmp_path, monkeypatch)


@dataclass
class ProfileIdentity:
    """Internal identity client: serves profiles and records audit events."""

    profiles: dict[UUID, tuple[str, str]]
    events: list[dict[str, Any]] = field(default_factory=list)
    fail_audit: bool = False

    async def post_json(self, path, payload, *, operation, expected_statuses, request_id=None):
        if path.endswith("/security-audit-events"):
            if self.fail_audit:
                raise httpx.ConnectError("identity down")
            self.events.append(payload)
            return httpx.Response(201)
        assert path == "/internal/v1/users/profiles"
        items = [
            {
                "id": user_id,
                "displayName": self.profiles[UUID(user_id)][0],
                "email": self.profiles[UUID(user_id)][1],
                "preferredLanguage": "fr",
            }
            for user_id in payload["userIds"]
            if UUID(user_id) in self.profiles
        ]
        return httpx.Response(200, json={"items": items})


@contextmanager
def identity_with_profiles(fail_audit: bool = False) -> Iterator[ProfileIdentity]:
    identity = ProfileIdentity(
        profiles={
            ALICE: ("Alice Martin", "alice@example.test"),
            BOB: ("Bob Durand", "bob@example.test"),
            DAVE: ("Dave Petit", "dave@example.test"),
            ERIN: ("Erin Test", "erin@example.test"),
        },
        fail_audit=fail_audit,
    )
    previous = getattr(app.state, "identity_client", None)
    app.state.identity_client = identity
    try:
        yield identity
    finally:
        app.state.identity_client = previous


def owner_headers() -> dict[str, str]:
    return headers(OWNER, roles="owner")


def local_noon(day: date, zone: str = "Europe/Paris") -> datetime:
    return datetime.combine(day, time(12), ZoneInfo(zone)).astimezone(UTC)


async def _no_quote(booking_id):
    raise AssertionError("report generation must not ask Studio for a quote")


@dataclass
class Seed:
    payments: dict[str, Payment] = field(default_factory=dict)


async def seed(harness) -> Seed:
    """Two months: September VAT exempt, October at 20 %, studio zone changes at the end."""
    out = Seed()
    # The report is built from the checkout snapshot: any Studio quote is a test failure.
    harness.studio.quote = _no_quote

    def payment(
        name: str,
        student: UUID,
        amount: int,
        day: date | None,
        *,
        status: str = "confirmed",
        kind: str = "class_booking",
        title: str = "Vinyasa",
        discount: int = 0,
        vat_bp: int | None = None,
        zone: str = "Europe/Paris",
    ) -> Payment:
        confirmed = local_noon(day, zone) if day else None
        row = Payment(
            student_user_id=student,
            purchase_type=kind,
            purchase_reference=uuid4(),
            item_title=title if kind == "class_booking" else None,
            item_title_en=f"{title} (en)" if kind == "class_booking" else None,
            item_starts_at=(
                datetime(2026, 10, 20, 17, 30, tzinfo=UTC) if kind == "class_booking" else None
            ),
            provider="sandbox",
            provider_payment_id=f"{SECRET}_{name}",
            provider_redirect_url=f"https://sandbox.example.test/{SECRET}_{name}",
            amount_minor=amount,
            discount_minor=discount,
            currency="EUR",
            status=status,
            idempotency_key=f"{SECRET}-key-{name}",
            reference=f"PAY-{(day or date(2026, 9, 1)):%Y%m%d}-{name.upper():0<6}"[:19],
            confirmed_at=confirmed,
            vat_status="registered" if vat_bp else "exempt",
            vat_rate_bp=vat_bp,
            local_timezone=zone,
            local_date=day,
        )
        out.payments[name] = row
        return row

    async with harness.sessions() as session:
        p1 = payment(
            "p1", ALICE, 1500, date(2026, 9, 10), status="refunded", title='=HYPERLINK("x")'
        )
        p2 = payment("p2", BOB, 8000, date(2026, 9, 15), kind="session_pass", discount=1000)
        p3 = payment("p3", CAROL, 2000, date(2026, 9, 20), title="+SUM(1)")
        # Never lines: not confirmed.
        payment("p4", ALICE, 1500, None, status="pending")
        payment("p5", ALICE, 1500, None, status="failed")
        payment("p6", ALICE, 1500, None, status="cancelled")
        p7 = payment("p7", DAVE, 1200, date(2026, 10, 12), status="partially_refunded", vat_bp=2000)
        p8 = payment("p8", ERIN, 600, date(2026, 10, 14), vat_bp=2000, title="-Yin")
        session.add_all([p1, p2, p3, p7, p8])
        session.add_all(
            [out.payments[n] for n in ("p4", "p5", "p6")],
        )
        await session.flush()

        # The pass sale: offer, pass, voucher redemption, and ledger movements.
        offer = PassOffer(
            name="Carte 10 séances",
            session_count=10,
            validity_days=90,
            price_minor=9000,
            currency="EUR",
            status="published",
            created_by=OWNER,
        )
        session.add(offer)
        await session.flush()
        voucher = VoucherOffer(
            code_digest="d" * 64,
            discount_type="fixed",
            discount_value=1000,
            currency="EUR",
            valid_from=datetime(2026, 1, 1, tzinfo=UTC),
            redemption_limit=5,
            created_by=OWNER,
        )
        session.add(voucher)
        await session.flush()
        session.add(
            VoucherRedemption(
                voucher_offer_id=voucher.id,
                student_user_id=BOB,
                payment_id=p2.id,
                discount_minor=1000,
                currency="EUR",
                status="redeemed",
                redeemed_at=p2.confirmed_at,
            )
        )
        bought = p2.confirmed_at
        student_pass = StudentPass(
            offer_id=offer.id,
            student_user_id=BOB,
            payment_id=p2.id,
            purchased_at=bought,
            valid_from=bought,
            expires_at=bought + timedelta(days=90),
            status="active",
        )
        session.add(student_pass)
        await session.flush()
        await grant(session, student_pass, 10, idempotency_key="g1", created_by="seed")
        for index, (kind, delta, at) in enumerate(
            (
                ("consume", -1, datetime(2026, 9, 29, 23, 30, tzinfo=UTC)),  # Paris: 30 Sept
                ("consume", -1, datetime(2026, 9, 30, 8, 0, tzinfo=UTC)),
                ("restore", 1, datetime(2026, 9, 30, 9, 0, tzinfo=UTC)),
                ("consume", -1, datetime(2026, 10, 3, 8, 0, tzinfo=UTC)),
            )
        ):
            session.add(
                PassLedgerEntry(
                    student_pass_id=student_pass.id,
                    entry_type=kind,
                    session_delta=delta,
                    idempotency_key=f"l{index}",
                    created_by="seed",
                    created_at=at,
                    local_timezone="Europe/Paris",
                    local_date=at.astimezone(PARIS).date(),
                )
            )

        session.add(
            PaymentPartySnapshot(
                student_user_id=CAROL,
                name="Carol Deleted",
                email="carol@example.test",
                retain_until=datetime(2036, 1, 1, tzinfo=UTC),
            )
        )

        def refund(name: str, pay: Payment, amount: int, day: date | None, status: str):
            done = local_noon(day) if day else None
            return Refund(
                payment_id=pay.id,
                amount_minor=amount,
                reason="owner_partial" if amount < pay.amount_minor else "student_cancellation",
                note="partial" if amount < pay.amount_minor else None,
                status=status,
                idempotency_key=f"refund-{name}",
                completed_at=done,
                local_date=day,
                vat_status=pay.vat_status,
                vat_rate_bp=pay.vat_rate_bp,
                local_timezone="Europe/Paris",
            )

        session.add_all(
            [
                # October refund of a September (VAT exempt) payment: no VAT on the line.
                refund("r1", p1, 1500, date(2026, 10, 5), "succeeded"),
                refund("r2", p7, 500, date(2026, 10, 15), "succeeded"),
                refund("r3", p7, 100, None, "failed"),  # not a line
            ]
        )
        session.add(
            FinanceAdjustment(
                reference="ADJ-20261020-AAAAAA",
                payment_id=p7.id,
                amount_minor=-200,
                reason="Rounding",
                vat_status="registered",
                vat_rate_bp=2000,
                local_timezone="Europe/Paris",
                local_date=date(2026, 10, 20),
                recorded_at=local_noon(date(2026, 10, 20)),
                recorded_by_user_id=OWNER,
            )
        )
        await session.commit()
    return out


def parse_csv(text: str) -> tuple[list[str], list[list[str]]]:
    assert text.startswith(BOM)
    rows = list(csv.reader(io.StringIO(text[1:])))
    header = rows[0]
    lines = []
    for row in rows[1:]:
        if not row:
            break
        lines.append(row)
    return header, lines


def column(header: list[str], rows: list[list[str]], name: str) -> list[str]:
    return [row[header.index(name)] for row in rows]


async def summary(harness, start: str, end: str) -> dict[str, Any]:
    response = await harness.client.get(
        "/api/v1/admin/finance/summary",
        params={"fromDate": start, "toDate": end},
        headers=owner_headers(),
    )
    assert response.status_code == 200, response.text
    return response.json()


async def report(harness, start: str, end: str, fmt: str = "csv", lang: str = "fr"):
    return await harness.client.get(
        "/api/v1/admin/finance/report",
        params={"fromDate": start, "toDate": end, "format": fmt, "lang": lang},
        headers=owner_headers(),
    )


def test_lines_follow_the_report_rules_and_summary_equals_their_sum(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            with identity_with_profiles():
                await seed(harness)
                async with harness.sessions() as session:
                    sept = await report_lines(session, date(2026, 9, 1), date(2026, 9, 30))
                    octo = await report_lines(session, date(2026, 10, 1), date(2026, 10, 31))
                # Payment lines: every confirmed payment, whatever its status, by confirmation.
                assert [(row.reference[:3], row.status) for row in sept] == [
                    ("PAY", "refunded"),
                    ("PAY", "confirmed"),
                    ("PAY", "confirmed"),
                ]
                assert all(row.refund_minor == 0 for row in sept)
                assert [row.date for row in sept] == [date(2026, 9, d) for d in (10, 15, 20)]
                # Pending, failed, and cancelled checkouts, and the failed refund, never appear.
                kinds = [(row.kind, row.status) for row in octo]
                assert kinds == [
                    ("refund", "succeeded"),
                    ("payment", "partially_refunded"),
                    ("payment", "confirmed"),
                    ("refund", "succeeded"),
                    ("adjustment", "recorded"),
                ]
                assert (
                    sum(1 for row in sept + octo if row.kind == "payment" and row.is_pass_sale) == 1
                )

                s = summarise(sept)
                assert (s.gross_minor, s.discounts_minor, s.refunds_minor) == (12500, 1000, 0)
                assert (s.adjustments_minor, s.net_minor, s.vat_collected_minor) == (0, 11500, 0)
                assert (s.payment_count, s.refund_count, s.passes_sold) == (3, 0, 1)
                assert s.vouchers_redeemed == 1

                o = summarise(octo)
                assert (o.gross_minor, o.discounts_minor, o.refunds_minor) == (1800, 0, 2000)
                assert o.adjustments_minor == -200
                assert o.net_minor == 1800 - 0 - 2000 + (-200) == -400
                assert (o.payment_count, o.refund_count) == (2, 2)
                # 200 + 100 (payments) - 83 (refund of 500) - 33 (adjustment of -200)
                assert o.vat_collected_minor == 184

                # The API summary uses the same function; the whole range adds up (SC-009).
                whole = await summary(harness, "2026-09-01", "2026-10-31")
                assert whole["currency"] == "EUR"
                assert whole["grossMinor"] == 12500 + 1800
                assert whole["refundsMinor"] == 2000
                assert whole["netMinor"] == 11500 + (-400)
                assert whole["passesSold"] == 1
                assert whole["vouchersRedeemed"] == 1
                assert whole["paymentCount"] == 5
                assert whole["refundCount"] == 2
                assert whole["adjustmentsMinor"] == -200
                assert whole["vatCollectedMinor"] == 184
                assert whole["netMinor"] == (
                    whole["grossMinor"]
                    - whole["discountsMinor"]
                    - whole["refundsMinor"]
                    + whole["adjustmentsMinor"]
                )
                # Pass sessions: consumes minus restores dated in the period.
                assert (await summary(harness, "2026-09-01", "2026-09-30"))["passSessionsUsed"] == 1
                assert (await summary(harness, "2026-10-01", "2026-10-31"))["passSessionsUsed"] == 1
                assert whole["passSessionsUsed"] == 2

    asyncio.run(scenario())


def test_refund_and_adjustment_lines_reference_the_payment_and_use_its_vat(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            with identity_with_profiles():
                data = await seed(harness)
                async with harness.sessions() as session:
                    lines = await report_lines(session, date(2026, 10, 1), date(2026, 10, 31))
                by_kind = {(row.kind, row.original_reference): row for row in lines}
                p1, p7 = data.payments["p1"].reference, data.payments["p7"].reference

                # FR-053: exempt-period payment refunded under 20 %: no VAT on the refund.
                r1 = by_kind[("refund", p1)]
                assert (r1.vat_status, r1.vat_rate_bp) == ("exempt", None)
                assert r1.vat_minor is None and r1.amount_excl_vat_minor is None
                assert (r1.refund_minor, r1.net_minor, r1.date) == (-1500, -1500, date(2026, 10, 5))

                # Partial refund of a 20 % payment: VAT reversed on the refunded amount.
                r2 = by_kind[("refund", p7)]
                assert (r2.vat_rate_bp, r2.amount_excl_vat_minor, r2.vat_minor) == (2000, -417, -83)
                assert r2.reference != p7

                adjustment = by_kind[("adjustment", p7)]
                assert adjustment.reference == "ADJ-20261020-AAAAAA"
                assert (adjustment.adjustment_minor, adjustment.net_minor) == (-200, -200)
                assert (adjustment.vat_status, adjustment.vat_rate_bp) == ("registered", 2000)
                assert (adjustment.amount_excl_vat_minor, adjustment.vat_minor) == (-167, -33)

                payment = next(row for row in lines if row.reference == p7)
                assert (payment.amount_excl_vat_minor, payment.vat_minor) == (1000, 200)
                assert payment.vat_rate_bp == 2000

    asyncio.run(scenario())


def test_earlier_period_is_unchanged_by_later_refunds_and_a_time_zone_change(
    database_url: str,
) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            with identity_with_profiles():
                await seed(harness)
                before = (await report(harness, "2026-09-01", "2026-09-30")).text
                totals_before = await summary(harness, "2026-09-01", "2026-09-30")

                # The studio moves to Auckland; a transaction at 20:00 UTC on 30 Sept is
                # 1 Oct there, so it belongs to October, and September does not shift.
                harness.studio.timezone = "Pacific/Auckland"
                async with harness.sessions() as session:
                    instant = datetime(2026, 9, 30, 20, 0, tzinfo=UTC)
                    session.add(
                        Payment(
                            student_user_id=ALICE,
                            purchase_type="class_booking",
                            purchase_reference=uuid4(),
                            provider="sandbox",
                            amount_minor=700,
                            currency="EUR",
                            status="confirmed",
                            idempotency_key="auckland",
                            reference="PAY-20261001-AAAAAB",
                            confirmed_at=instant,
                            local_timezone="Pacific/Auckland",
                            local_date=instant.astimezone(ZoneInfo("Pacific/Auckland")).date(),
                        )
                    )
                    # A later refund of a September payment is an October line only.
                    p3 = await session.scalar(
                        select(Payment).where(Payment.reference.like("PAY-20260920-%"))
                    )
                    p3.status = "partially_refunded"
                    session.add(
                        Refund(
                            payment_id=p3.id,
                            amount_minor=300,
                            reason="owner_partial",
                            note="late",
                            status="succeeded",
                            idempotency_key="late",
                            completed_at=local_noon(date(2026, 10, 25)),
                            local_date=date(2026, 10, 25),
                            vat_status="exempt",
                            local_timezone="Europe/Paris",
                        )
                    )
                    await session.commit()

                after = (await report(harness, "2026-09-01", "2026-09-30")).text
                assert await summary(harness, "2026-09-01", "2026-09-30") == totals_before
                header, rows_before = parse_csv(before)
                _, rows_after = parse_csv(after)
                assert len(rows_before) == len(rows_after) == 3
                keep = [header.index(n) for n in ("Date", "Référence", "Brut", "Net")]
                for row_a, row_b in zip(rows_before, rows_after, strict=True):
                    assert [row_a[i] for i in keep] == [row_b[i] for i in keep]
                # Only the status text may differ.
                assert column(header, rows_after, "Statut")[2] == "partiellement remboursé"
                assert column(header, rows_before, "Statut")[2] == "confirmé"

                october = await summary(harness, "2026-10-01", "2026-10-31")
                assert october["paymentCount"] == 3  # the Auckland payment joins October
                assert october["refundCount"] == 3

    asyncio.run(scenario())


def test_csv_columns_vat_names_and_exemption_mention(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            with identity_with_profiles():
                data = await seed(harness)
                response = await report(harness, "2026-09-01", "2026-10-31")
                assert response.status_code == 200
                assert response.headers["content-type"].startswith("text/csv")
                assert response.headers["content-disposition"].startswith("attachment;")
                assert response.content.startswith(b"\xef\xbb\xbf")
                text = response.content.decode("utf-8")
                header, rows = parse_csv(text)

                names = column(header, rows, "Élève")
                assert "Alice Martin" in names and "Dave Petit" in names
                # Deleted student: snapshot; unknown with no snapshot would be "Ancien élève".
                assert "Carol Deleted" in names
                assert "carol@example.test" in column(header, rows, "E-mail")
                for needed in ("Taux TVA", "Montant HT", "TVA", "Net"):
                    assert needed in header
                p7 = data.payments["p7"].reference
                row = next(r for r in rows if r[header.index("Référence")] == p7)
                assert (
                    row[header.index("Taux TVA")] == "20 %".replace(" ", " ")
                    or "20" in row[header.index("Taux TVA")]
                )
                assert EXEMPTION in text

                # No exempt line in a window of 20 % payments only: no mention.
                registered_only = await report(harness, "2026-10-12", "2026-10-14")
                assert EXEMPTION not in registered_only.content.decode("utf-8")

    asyncio.run(scenario())


def test_unknown_student_without_snapshot_is_a_former_student(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            with identity_with_profiles():
                await seed(harness)
                async with harness.sessions() as session:
                    await session.delete(await session.get(PaymentPartySnapshot, CAROL))
                    await session.commit()
                for lang, expected in (("fr", "Ancien élève"), ("en", "Former student")):
                    text = (await report(harness, "2026-09-01", "2026-09-30", lang=lang)).text
                    assert expected in text

    asyncio.run(scenario())


def test_csv_prefixes_formula_cells(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            with identity_with_profiles() as identity:
                await seed(harness)
                identity.profiles[ALICE] = ("@alice", "alice@example.test")
                identity.profiles[BOB] = ("\tBob", "bob@example.test")
                identity.profiles[DAVE] = ("\rDave", "dave@example.test")
                text = (await report(harness, "2026-09-01", "2026-10-31")).text
                header, rows = parse_csv(text)
                items = " ".join(column(header, rows, "Article"))
                assert "'=HYPERLINK(" in items
                assert items.count("=HYPERLINK") == items.count("'=HYPERLINK")
                names = column(header, rows, "Élève")
                assert "'@alice" in names
                assert "'\tBob" in names
                assert "'\rDave" in names
                assert "'+SUM(1)" in " ".join(column(header, rows, "Article"))
                assert "'-Yin" in " ".join(column(header, rows, "Article"))
                # Nothing else starts with a formula character.
                for row in rows:
                    for cell in row:
                        assert not cell.startswith(("=", "+", "@", "\t", "\r")), cell

    asyncio.run(scenario())


def test_lang_changes_headings_dates_and_money(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            with identity_with_profiles():
                await seed(harness)
                french = (await report(harness, "2026-09-01", "2026-09-30", lang="fr")).text
                english = (await report(harness, "2026-09-01", "2026-09-30", lang="en")).text
                default = (await report(harness, "2026-09-01", "2026-09-30")).text
                assert default == french
                fr_header, fr_rows = parse_csv(french)
                en_header, en_rows = parse_csv(english)
                assert fr_header != en_header
                assert "Référence" in fr_header and "Reference" in en_header
                assert column(en_header, en_rows, "Date") != column(fr_header, fr_rows, "Date")
                assert "15,00" in column(fr_header, fr_rows, "Brut")[0]
                assert column(en_header, en_rows, "Gross")[0] == "€15.00"
                assert "partiellement" not in english

    asyncio.run(scenario())


def test_no_card_or_provider_credential_in_any_cell(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            with identity_with_profiles():
                await seed(harness)
                for lang in ("fr", "en"):
                    csv_text = (await report(harness, "2026-09-01", "2026-10-31", lang=lang)).text
                    assert SECRET not in csv_text
                    assert "sandbox.example.test" not in csv_text
                pdf = (await report(harness, "2026-09-01", "2026-10-31", "pdf")).content
                assert SECRET.encode() not in pdf

    asyncio.run(scenario())


def generated(fmt: str) -> float:
    from commerce.observability import registry

    labels = {"format": fmt}
    return registry.get_sample_value("iris_commerce_report_generations_total", labels) or 0.0


def test_pdf_summary_is_a_downloadable_attachment(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            with identity_with_profiles():
                await seed(harness)
                before = generated("pdf")
                for lang in ("fr", "en"):
                    response = await report(harness, "2026-09-01", "2026-10-31", "pdf", lang)
                    assert response.status_code == 200
                    assert response.headers["content-type"] == "application/pdf"
                    assert response.headers["content-disposition"].startswith("attachment;")
                    assert ".pdf" in response.headers["content-disposition"]
                    assert response.content.startswith(b"%PDF-")
                    assert len(response.content) > 1000
                assert generated("pdf") - before == 2

    asyncio.run(scenario())


def test_download_is_audited_before_streaming_and_fails_closed(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            with identity_with_profiles() as identity:
                await seed(harness)
                csv_before = generated("csv")
                response = await report(harness, "2026-09-01", "2026-09-30", "csv", "en")
                assert response.status_code == 200
                assert len(identity.events) == 1
                event = identity.events[0]
                assert event["eventType"] == "finance.report.downloaded"
                assert event["actorId"] == str(OWNER)
                assert event["metadata"] == {
                    "format": "csv",
                    "from_date": "2026-09-01",
                    "to_date": "2026-09-30",
                    "row_count": 3,
                }
                # The summary is not a download and writes nothing to the security log.
                await summary(harness, "2026-09-01", "2026-09-30")
                assert len(identity.events) == 1

            with identity_with_profiles(fail_audit=True) as failing:
                for fmt in ("csv", "pdf"):
                    refused = await report(harness, "2026-09-01", "2026-09-30", fmt)
                    assert refused.status_code == 503
                    assert refused.content == b""
                assert failing.events == []
                assert generated("csv") == csv_before + 1  # refused downloads count nothing

    asyncio.run(scenario())


def test_range_validation(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            with identity_with_profiles() as identity:
                for start, end in (
                    ("2026-01-01", "2027-01-02"),  # 367 days inclusive
                    ("2026-10-02", "2026-10-01"),  # reversed
                ):
                    assert (await report(harness, start, end)).status_code == 422
                    response = await harness.client.get(
                        "/api/v1/admin/finance/summary",
                        params={"fromDate": start, "toDate": end},
                        headers=owner_headers(),
                    )
                    assert response.status_code == 422
                assert (await report(harness, "2026-01-01", "2026-12-31")).status_code == 200
                assert (await report(harness, "2026-01-01", "2026-01-01", "xls")).status_code == 422
                assert (
                    await report(harness, "2026-01-01", "2026-01-31", "csv", "de")
                ).status_code == 422
                assert len(identity.events) == 1  # only the valid download was audited

    asyncio.run(scenario())


def test_report_is_never_stored(database_url: str, tmp_path: Path, monkeypatch) -> None:
    async def scenario() -> None:
        scratch = tmp_path / "scratch"
        scratch.mkdir()
        monkeypatch.setattr(tempfile, "tempdir", str(scratch))
        monkeypatch.chdir(scratch)
        async with commerce_api(database_url) as harness:
            with identity_with_profiles():
                await seed(harness)

                async def counts() -> dict[str, int]:
                    async with harness.sessions() as session:
                        return {
                            table.name: await session.scalar(
                                select(func.count()).select_from(table)
                            )
                            for table in Base.metadata.sorted_tables
                        }

                before = await counts()
                for fmt in ("csv", "pdf"):
                    assert (
                        await report(harness, "2026-09-01", "2026-10-31", fmt)
                    ).status_code == 200
                await summary(harness, "2026-09-01", "2026-10-31")
                assert await counts() == before
                assert list(scratch.iterdir()) == []

    asyncio.run(scenario())


def test_items_come_from_the_checkout_snapshot_without_asking_studio(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            with identity_with_profiles():
                await seed(harness)  # any studio.quote call fails the test
                async with harness.sessions() as session:
                    # A renamed class does not matter, and a pre-snapshot payment has no item.
                    session.add(
                        Payment(
                            student_user_id=ALICE,
                            purchase_type="class_booking",
                            purchase_reference=uuid4(),
                            provider="sandbox",
                            amount_minor=900,
                            currency="EUR",
                            status="confirmed",
                            idempotency_key="legacy",
                            reference="PAY-20260925-LEGACY",
                            confirmed_at=local_noon(date(2026, 9, 25)),
                            local_timezone="Europe/Paris",
                            local_date=date(2026, 9, 25),
                        )
                    )
                    await session.commit()
                    fr = await report_lines(session, date(2026, 9, 1), date(2026, 9, 30))
                    en = await report_lines(session, date(2026, 9, 1), date(2026, 9, 30), lang="en")
                by_ref = {line.reference: line for line in fr}
                # 17:30 UTC on 20 Oct is 19:30 in Paris: the same day.
                assert by_ref["PAY-20260925-LEGACY"].item == ""
                assert any(line.item == "+SUM(1) (2026-10-20)" for line in fr)
                assert any(line.item == "+SUM(1) (en) (2026-10-20)" for line in en)
                assert any(line.item == "" for line in fr if line.is_pass_sale is False)
                pass_line = next(line for line in fr if line.is_pass_sale)
                assert pass_line.item == "Carte 10 séances"

    asyncio.run(scenario())


def test_a_studio_zone_change_does_not_move_an_earlier_ledger_entry(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            with identity_with_profiles():
                await seed(harness)
                before = {
                    "sept": await summary(harness, "2026-09-01", "2026-09-30"),
                    "oct": await summary(harness, "2026-10-01", "2026-10-31"),
                }
                # 20:30 UTC on 30 Sept: still September in Paris, already 1 October in Auckland.
                instant = datetime(2026, 9, 30, 20, 30, tzinfo=UTC)
                async with harness.sessions() as session:
                    student_pass = await session.scalar(select(StudentPass))
                    await consume(
                        session,
                        student_pass,
                        booking_id=uuid4(),
                        idempotency_key="before-the-move",
                        now=instant,
                        timezone="Europe/Paris",
                    )
                    await session.commit()
                harness.studio.timezone = "Pacific/Auckland"
                async with harness.sessions() as session:
                    student_pass = await session.scalar(select(StudentPass))
                    later = await consume(
                        session,
                        student_pass,
                        booking_id=uuid4(),
                        idempotency_key="after-the-move",
                        now=instant,
                        timezone=harness.studio.timezone,
                    )
                    await session.commit()
                    assert later.local_date == date(2026, 10, 1)
                sept = await summary(harness, "2026-09-01", "2026-09-30")
                octo = await summary(harness, "2026-10-01", "2026-10-31")
                assert sept["passSessionsUsed"] == before["sept"]["passSessionsUsed"] + 1
                assert octo["passSessionsUsed"] == before["oct"]["passSessionsUsed"] + 1

    asyncio.run(scenario())


def test_report_is_refused_without_audit_when_names_cannot_be_resolved(database_url: str) -> None:
    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            with identity_with_profiles() as identity:
                await seed(harness)

                async def down(*args, **kwargs):
                    raise httpx.ConnectError("identity down")

                original = identity.post_json

                async def selective(path, *args, **kwargs):
                    if path == "/internal/v1/users/profiles":
                        return await down()
                    return await original(path, *args, **kwargs)

                identity.post_json = selective  # type: ignore[method-assign]
                for fmt in ("csv", "pdf"):
                    refused = await report(harness, "2026-09-01", "2026-09-30", fmt)
                    assert refused.status_code == 503
                    assert b"Alice" not in refused.content
                assert identity.events == []
                # The summary needs no names and still answers.
                assert (await summary(harness, "2026-09-01", "2026-09-30"))["paymentCount"] == 3

    asyncio.run(scenario())


def test_download_logs_only_the_range_and_row_count(database_url: str) -> None:
    class Capture(logging.Handler):
        def __init__(self) -> None:
            super().__init__(logging.DEBUG)
            self.records: list[logging.LogRecord] = []

        def emit(self, record: logging.LogRecord) -> None:
            self.records.append(record)

    caplog = Capture()

    async def scenario() -> None:
        async with commerce_api(database_url) as harness:
            with identity_with_profiles():
                await seed(harness)
                for name in ("commerce.api.finance", "commerce.domain.finance"):
                    logging.getLogger(name).addHandler(caplog)
                    logging.getLogger(name).setLevel(logging.DEBUG)
                    # Alembic's fileConfig (run by the migrated database) disables loggers.
                    logging.getLogger(name).disabled = False
                try:
                    response = await report(harness, "2026-09-01", "2026-10-31")
                finally:
                    for name in ("commerce.api.finance", "commerce.domain.finance"):
                        logging.getLogger(name).removeHandler(caplog)
                assert response.status_code == 200
                assert response.headers["cache-control"] == "no-store"
                assert int(response.headers["content-length"]) == len(response.content)
                logged = " ".join(
                    f"{record.getMessage()} {record.__dict__}" for record in caplog.records
                )
                for private in ("Alice", "Bob", "Dave", "Carol", "example.test", "HYPERLINK"):
                    assert private not in logged
                done = [r for r in caplog.records if r.getMessage() == "finance_report_downloaded"]
                assert len(done) == 1
                assert done[0].__dict__["row_count"] == 8

    asyncio.run(scenario())
