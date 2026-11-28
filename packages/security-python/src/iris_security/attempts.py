"""Failed-attempt limits for guessable secrets: voucher codes and invitation links (FR-022).

Each service keeps its own ``<service>_failed_attempts`` table (``FailedAttemptColumns``),
so counts survive restarts and are shared by every replica without new infrastructure.
A failure is recorded once per subject: the signed-in account and the network address.
Addresses are stored only as salted SHA-256 digests; attempted codes and tokens are never
stored. Callers check ``throttled`` before looking anything up, and answer a throttled
request with the same "try again later" response whether or not the code exists.
"""

from __future__ import annotations

import hashlib
import os
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from fastapi import Request
from sqlalchemy import DateTime, Index, String, Uuid, delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

WINDOW = timedelta(minutes=15)
ACCOUNT_LIMIT = 10
ADDRESS_LIMIT = 30
# Rejected attempts against one existing voucher or invitation before it is locked.
ITEM_LOCK_THRESHOLD = 20
THROTTLED_DETAIL = "Too many attempts. Please try again later."


class FailedAttemptColumns:
    """Columns for a service-owned failed-attempt table; one row per subject per failure."""

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    scope: Mapped[str] = mapped_column(String(32), nullable=False)
    subject: Mapped[str] = mapped_column(String(80), nullable=False)
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


def failed_attempt_table_args(service: str) -> tuple[object, ...]:
    return (Index(f"ix_{service}_failed_attempts_lookup", "scope", "subject", "occurred_at"),)


@dataclass(frozen=True, slots=True)
class Caller:
    """Who is attempting: the signed-in account (if any) and the client address."""

    account_id: UUID | None
    address: str

    def subjects(self) -> list[tuple[str, int]]:
        """Each subject key with its limit within the window."""
        keys = [(f"addr:{_digest(self.address)}", ADDRESS_LIMIT)]
        if self.account_id is not None:
            keys.insert(0, (f"acct:{self.account_id}", ACCOUNT_LIMIT))
        return keys


def caller_of(request: Request, account_id: UUID | None) -> Caller:
    """The client address as resolved by the server's trusted-proxy settings.

    Behind an ingress, uvicorn must trust the ingress through ``FORWARDED_ALLOW_IPS``;
    otherwise every client shares the ingress address and the address limit applies to all.
    """
    address = request.client.host if request.client else "unknown"
    return Caller(account_id=account_id, address=address)


async def throttled(
    session: AsyncSession, model: Any, scope: str, caller: Caller, now: datetime | None = None
) -> str | None:
    """Return the throttled subject kind (``account``/``address``), or None when allowed."""
    since = (now or datetime.now(UTC)) - WINDOW
    for subject, limit in caller.subjects():
        count = await session.scalar(
            select(func.count()).where(
                model.scope == scope, model.subject == subject, model.occurred_at > since
            )
        )
        if int(count or 0) >= limit:
            return "account" if subject.startswith("acct:") else "address"
    return None


async def record_failure(
    session: AsyncSession, model: Any, scope: str, caller: Caller, now: datetime | None = None
) -> str | None:
    """Record one failure; return the subject kind that just reached its limit, if any.

    Rows older than the window are deleted for these subjects as a side effect.
    """
    current_time = now or datetime.now(UTC)
    since = current_time - WINDOW
    newly_throttled: str | None = None
    for subject, limit in caller.subjects():
        await session.execute(
            delete(model).where(
                model.scope == scope, model.subject == subject, model.occurred_at <= since
            )
        )
        session.add(model(scope=scope, subject=subject, occurred_at=current_time))
        await session.flush()
        count = await session.scalar(
            select(func.count()).where(
                model.scope == scope, model.subject == subject, model.occurred_at > since
            )
        )
        if int(count or 0) == limit and newly_throttled is None:
            newly_throttled = "account" if subject.startswith("acct:") else "address"
    return newly_throttled


def _digest(address: str) -> str:
    salt = os.environ.get("IRIS_ATTEMPT_SALT", "iris-attempts")
    return hashlib.sha256(f"{salt}:{address}".encode()).hexdigest()[:64]
