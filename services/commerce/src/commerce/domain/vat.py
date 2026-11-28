"""VAT on VAT-inclusive prices (FR-053, FR-054, research §13).

The setting in force is copied onto each payment when it is created, and onto each refund from
its payment, so a later change never alters a past transaction. Amounts are integer minor
units; the net amount is rounded half to even.
"""

from __future__ import annotations

import logging
from datetime import UTC, date, datetime
from typing import NamedTuple
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from commerce.models import VatSetting
from commerce.models.payment import default_timezone
from commerce.studio_client import StudioClient, StudioUnavailable

logger = logging.getLogger(__name__)

RATE_SCALE = 10_000


class VatSplit(NamedTuple):
    """Net (HT) amount and VAT of a VAT-inclusive (TTC) amount; both signed like the input."""

    net_ht: int
    vat: int


def split_vat(ttc_minor: int, rate_bp: int | None) -> VatSplit | None:
    """Split a VAT-inclusive amount, or return None for an exempt transaction.

    ``net_ht = round_half_even(ttc * 10000 / (10000 + rate_bp))`` and ``vat = ttc - net_ht``.
    A refund passes the refunded amount negated and gets negated parts back.
    """
    if rate_bp is None:
        return None
    magnitude = abs(ttc_minor)
    quotient, remainder = divmod(magnitude * RATE_SCALE, RATE_SCALE + rate_bp)
    twice = remainder * 2
    divisor = RATE_SCALE + rate_bp
    if twice > divisor or (twice == divisor and quotient % 2 == 1):
        quotient += 1
    net = quotient if ttc_minor >= 0 else -quotient
    return VatSplit(net_ht=net, vat=ttc_minor - net)


async def current_setting(session: AsyncSession, now: datetime | None = None) -> VatSetting:
    """Return the setting in force: the latest row whose effective time is not in the future."""
    at = now or datetime.now(UTC)
    setting = await session.scalar(
        select(VatSetting)
        .where(VatSetting.effective_from <= at)
        .order_by(VatSetting.effective_from.desc(), VatSetting.created_at.desc())
        .limit(1)
    )
    if setting is None:  # The migration seeds one; fail closed to exempt rather than guess.
        raise LookupError("No VAT setting is in force")
    return setting


async def studio_timezone(studio: StudioClient | None) -> str:
    """The studio time zone to record on a new transaction (FR-068)."""
    if studio is not None:
        try:
            return (await studio.get_studio()).timezone
        except StudioUnavailable:
            logger.warning(
                "Studio time zone unavailable; using the configured default",
                extra={
                    "event": "studio_timezone_fallback",
                    "fallback_timezone": default_timezone(),
                },
            )
    return default_timezone()


def local_date_of(instant: datetime, timezone: str) -> date:
    """The studio-local calendar day of an instant, in the transaction's own time zone."""
    aware = instant.replace(tzinfo=UTC) if instant.tzinfo is None else instant
    try:
        return aware.astimezone(ZoneInfo(timezone)).date()
    except ZoneInfoNotFoundError:
        return aware.astimezone(ZoneInfo(default_timezone())).date()
