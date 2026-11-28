"""Render report lines as CSV or PDF in the owner's language (FR-031 to FR-034, research §4, §12).

Output is built in memory and returned as bytes; nothing is written to disk. Headings, dates,
and money follow ``lang`` (Babel, ``fr_FR`` / ``en_GB``). The CSV is UTF-8 with a BOM, and
free-text cells that a spreadsheet could read as a formula are prefixed with ``'``. The PDF
uses the light presentation (white page, dark text) whatever the app theme.
"""

from __future__ import annotations

import csv
import io
from datetime import date
from decimal import Decimal
from typing import Literal

from babel.dates import format_date
from babel.numbers import format_currency, format_percent, get_currency_precision
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from commerce.domain.finance import FinanceSummary, ReportLine

Lang = Literal["fr", "en"]
EXEMPTION_MENTION = "TVA non applicable, art. 293 B du CGI"
_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")
_LOCALES = {"fr": "fr_FR", "en": "en_GB"}

_TEXT = {
    "fr": {
        "columns": [
            "Date",
            "Référence",
            "Type",
            "Élève",
            "E-mail",
            "Article",
            "Brut",
            "Remise",
            "Remboursement",
            "Ajustement",
            "Net",
            "Devise",
            "Statut",
            "Référence d'origine",
            "Statut TVA",
            "Taux TVA",
            "Montant HT",
            "TVA",
        ],
        "kind": {"payment": "Paiement", "refund": "Remboursement", "adjustment": "Ajustement"},
        "status": {
            "confirmed": "confirmé",
            "partially_refunded": "partiellement remboursé",
            "refunded": "remboursé",
            "succeeded": "effectué",
            "recorded": "enregistré",
        },
        "vat_status": {"exempt": "exonéré", "registered": "assujetti"},
        "former": "Ancien élève",
        "title": "Rapport financier",
        "period": "Période",
        "totals": "Totaux",
        "total_rows": [
            ("gross_minor", "Chiffre d'affaires brut"),
            ("discounts_minor", "Remises"),
            ("refunds_minor", "Remboursements"),
            ("adjustments_minor", "Ajustements"),
            ("net_minor", "Net"),
            ("vat_collected_minor", "TVA collectée"),
            ("payment_count", "Paiements"),
            ("refund_count", "Remboursements (nombre)"),
            ("passes_sold", "Cartes vendues"),
            ("pass_sessions_used", "Séances de carte utilisées"),
            ("vouchers_redeemed", "Bons utilisés"),
        ],
    },
    "en": {
        "columns": [
            "Date",
            "Reference",
            "Type",
            "Student",
            "Email",
            "Item",
            "Gross",
            "Discount",
            "Refund",
            "Adjustment",
            "Net",
            "Currency",
            "Status",
            "Original reference",
            "VAT status",
            "VAT rate",
            "Amount excl. VAT",
            "VAT",
        ],
        "kind": {"payment": "Payment", "refund": "Refund", "adjustment": "Adjustment"},
        "status": {
            "confirmed": "confirmed",
            "partially_refunded": "partially refunded",
            "refunded": "refunded",
            "succeeded": "completed",
            "recorded": "recorded",
        },
        "vat_status": {"exempt": "exempt", "registered": "registered"},
        "former": "Former student",
        "title": "Financial report",
        "period": "Period",
        "totals": "Totals",
        "total_rows": [
            ("gross_minor", "Gross revenue"),
            ("discounts_minor", "Discounts"),
            ("refunds_minor", "Refunds"),
            ("adjustments_minor", "Adjustments"),
            ("net_minor", "Net"),
            ("vat_collected_minor", "VAT collected"),
            ("payment_count", "Payments"),
            ("refund_count", "Refunds (count)"),
            ("passes_sold", "Passes sold"),
            ("pass_sessions_used", "Pass sessions used"),
            ("vouchers_redeemed", "Vouchers redeemed"),
        ],
    },
}


def money(minor: int, currency: str, lang: Lang) -> str:
    """Format minor units in the report language, e.g. ``15,00 €`` or ``€15.00``."""
    precision = get_currency_precision(currency)
    amount = Decimal(minor).scaleb(-precision)
    return format_currency(amount, currency, locale=_LOCALES[lang])


def day(value: date, lang: Lang) -> str:
    return format_date(value, "medium", locale=_LOCALES[lang])


def safe_cell(value: str) -> str:
    """Neutralize spreadsheet formulas: prefix a leading ``= + - @``, tab, or CR with ``'``."""
    return f"'{value}" if value.startswith(_FORMULA_PREFIXES) else value


def _optional_money(minor: int | None, currency: str, lang: Lang) -> str:
    return "" if minor is None else money(minor, currency, lang)


def _row(line: ReportLine, lang: Lang) -> list[str]:
    """The line's cells, formatted. Text from users or other services goes through safe_cell."""
    text = _TEXT[lang]
    rate = (
        ""
        if line.vat_rate_bp is None
        else format_percent(Decimal(line.vat_rate_bp) / 10_000, "#,##0.##%", locale=_LOCALES[lang])
    )
    currency = line.currency
    return [
        day(line.date, lang),
        line.reference,
        text["kind"][line.kind],
        safe_cell(line.student_name or text["former"]),
        safe_cell(line.student_email or ""),
        safe_cell(line.item),
        money(line.gross_minor, currency, lang),
        money(line.discount_minor, currency, lang),
        money(line.refund_minor, currency, lang),
        money(line.adjustment_minor, currency, lang),
        money(line.net_minor, currency, lang),
        currency,
        text["status"].get(line.status, line.status),
        line.original_reference or "",
        text["vat_status"][line.vat_status],
        rate,
        _optional_money(line.amount_excl_vat_minor, currency, lang),
        _optional_money(line.vat_minor, currency, lang),
    ]


def _totals(summary: FinanceSummary, lang: Lang) -> list[tuple[str, str]]:
    rows = []
    for key, label in _TEXT[lang]["total_rows"]:
        value = getattr(summary, key)
        shown = money(value, summary.currency, lang) if key.endswith("_minor") else str(value)
        rows.append((label, shown))
    return rows


def has_exempt_line(lines: list[ReportLine]) -> bool:
    return any(line.vat_status == "exempt" for line in lines)


def render_csv(
    lines: list[ReportLine],
    summary: FinanceSummary,
    from_date: date,
    to_date: date,
    lang: Lang,
) -> bytes:
    """UTF-8 CSV with a BOM: header, one row per line, then the totals and exemption mention."""
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, lineterminator="\r\n")
    text = _TEXT[lang]
    writer.writerow(text["columns"])
    for line in lines:
        writer.writerow(_row(line, lang))
    writer.writerow([])
    writer.writerow([text["period"], f"{from_date.isoformat()} - {to_date.isoformat()}"])
    for label, value in _totals(summary, lang):
        writer.writerow([label, value])
    if has_exempt_line(lines):
        writer.writerow([])
        writer.writerow([EXEMPTION_MENTION])
    return ("﻿" + buffer.getvalue()).encode("utf-8")


def _pdf_text(value: str) -> str:
    """Base-14 fonts lack the narrow no-break space Babel uses in French numbers."""
    return value.replace(" ", " ").replace(" ", " ")


def render_pdf(
    lines: list[ReportLine],
    summary: FinanceSummary,
    from_date: date,
    to_date: date,
    lang: Lang,
) -> bytes:
    """A printable summary: period, totals, and the lines, on white pages with dark text."""
    text = _TEXT[lang]
    out = io.BytesIO()
    document = SimpleDocTemplate(
        out,
        pagesize=landscape(A4),
        leftMargin=12 * mm,
        rightMargin=12 * mm,
        topMargin=12 * mm,
        bottomMargin=12 * mm,
        title=text["title"],
        invariant=True,
    )
    styles = getSampleStyleSheet()
    small = ParagraphStyle("small", parent=styles["BodyText"], fontSize=7, leading=9)
    story = [
        Paragraph(text["title"], styles["Title"]),
        Paragraph(
            f"{text['period']}: {day(from_date, lang)} - {day(to_date, lang)}", styles["BodyText"]
        ),
        Spacer(1, 4 * mm),
        Paragraph(text["totals"], styles["Heading2"]),
    ]
    totals = Table(
        [[label, _pdf_text(value)] for label, value in _totals(summary, lang)],
        colWidths=[70 * mm, 40 * mm],
        hAlign="LEFT",
    )
    totals.setStyle(
        TableStyle(
            [
                ("FONTSIZE", (0, 0), (-1, -1), 9),
                ("TEXTCOLOR", (0, 0), (-1, -1), colors.black),
                ("ALIGN", (1, 0), (1, -1), "RIGHT"),
                ("LINEBELOW", (0, 0), (-1, -1), 0.25, colors.lightgrey),
            ]
        )
    )
    story += [totals, Spacer(1, 6 * mm)]

    wanted = (0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 12, 17)
    header = [text["columns"][i] for i in wanted]
    body = []
    for line in lines:
        cells = _row(line, lang)
        picked = [Paragraph(_pdf_text(_escape(cells[i])), small) for i in wanted]
        body.append(picked)
    table = Table(
        [[Paragraph(f"<b>{_escape(h)}</b>", small) for h in header], *body],
        repeatRows=1,
    )
    table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#EEEEEE")),
                ("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#444444")),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ]
        )
    )
    story.append(table)
    if has_exempt_line(lines):
        story += [Spacer(1, 4 * mm), Paragraph(EXEMPTION_MENTION, styles["BodyText"])]
    document.build(story)
    return out.getvalue()


def _escape(value: str) -> str:
    """Paragraph markup: escape what the user or another service supplied."""
    return value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
