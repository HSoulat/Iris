"""Outbox events for pass-balance changes, routed only to the pass owner."""

from datetime import datetime
from uuid import uuid4

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from commerce.events.outbox import enqueue_event
from commerce.models import PassLedgerEntry, StudentPass


async def record_pass_balance_event(
    session: AsyncSession, student_pass: StudentPass, occurred_at: datetime
) -> None:
    """Enqueue a balance hint versioned by the pass's ledger length."""
    version = await session.scalar(
        select(func.count()).where(PassLedgerEntry.student_pass_id == student_pass.id)
    )
    await enqueue_event(
        session,
        event_id=uuid4(),
        event_type="commerce.pass.balance.updated",
        aggregate_type="student_pass",
        aggregate_id=student_pass.id,
        aggregate_version=max(int(version or 0), 1),
        occurred_at=occurred_at,
        data={"studentId": str(student_pass.student_user_id), "passId": str(student_pass.id)},
    )
