"""Account deletion orchestration (FR-060 to FR-062, research §16).

`request_deletion` signs the student out and records an `in_progress` request. The worker
(`identity.jobs.account_deletion`) then calls commerce, studio, and notifications in that
order (commerce first, so its payment-party snapshot exists before anything is erased), then
removes the profile, roles, sessions, and agreement acceptances. Each service call is
idempotent. A failing step backs off exponentially and, after `MAX_ATTEMPTS`, sets
`stalled_at` so the owner sees an attention item. A service answering 409 means a payment is
still being confirmed: the step waits without counting an attempt.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import httpx
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from identity.domain.security_audit import record_audit
from identity.models.accounts import ApplicationSession, EmailChange, RoleAssignment, User
from identity.models.agreement import AgreementAcceptance
from identity.models.deletion import DELETION_STEPS, AccountDeletionRequest, initial_steps
from identity.observability import account_deletion_steps

logger = logging.getLogger(__name__)

MAX_ATTEMPTS = 8
BACKOFF_BASE = timedelta(seconds=30)
BACKOFF_CAP = timedelta(hours=1)
PAYMENT_WAIT = timedelta(minutes=5)
PAYMENT_PENDING = "payment_pending"
PRIVILEGED_ROLES = frozenset({"owner", "professor"})
CONFIRMATION_PHRASES = {"fr": "SUPPRIMER", "en": "DELETE"}
_PAYMENT_IN_FLIGHT = 409


def confirmation_phrase_matches(language: str, phrase: str) -> bool:
    """The phrase shown in the student's language, compared without case or outer spaces."""
    expected = CONFIRMATION_PHRASES.get(language, CONFIRMATION_PHRASES["fr"])
    return phrase.strip().casefold() == expected.casefold()


def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


async def request_deletion(
    session: AsyncSession, user: User, *, now: datetime | None = None
) -> AccountDeletionRequest:
    """Disable the account, revoke every session, and record the request (idempotent)."""
    current = now or datetime.now(UTC)
    existing = await session.scalar(
        select(AccountDeletionRequest).where(
            AccountDeletionRequest.user_id == user.id,
            AccountDeletionRequest.status == "in_progress",
        )
    )
    if existing is not None:
        return existing
    user.status = "disabled"
    await session.execute(
        update(ApplicationSession)
        .where(ApplicationSession.user_id == user.id, ApplicationSession.revoked_at.is_(None))
        .values(revoked_at=current)
    )
    request = AccountDeletionRequest(
        user_id=user.id, status="in_progress", steps=initial_steps(), requested_at=current
    )
    session.add(request)
    await session.flush()
    return request


async def process_open_requests(
    session: AsyncSession,
    clients: Mapping[str, Any],
    *,
    now: datetime | None = None,
    limit: int = 50,
) -> int:
    """Advance every unstalled `in_progress` request; return how many completed."""
    current = now or datetime.now(UTC)
    ids = list(
        await session.scalars(
            select(AccountDeletionRequest.id)
            .where(
                AccountDeletionRequest.status == "in_progress",
                AccountDeletionRequest.stalled_at.is_(None),
            )
            .order_by(AccountDeletionRequest.requested_at)
            .limit(limit)
        )
    )
    completed = 0
    for request_id in ids:
        request = await session.get(AccountDeletionRequest, request_id)
        if request is not None and await process_request(session, request, clients, current):
            completed += 1
    return completed


async def process_request(
    session: AsyncSession,
    request: AccountDeletionRequest,
    clients: Mapping[str, Any],
    now: datetime,
) -> bool:
    """Run the pending steps in order, then finish. True when the request completed."""
    for step in DELETION_STEPS:
        state = dict(request.steps[step])
        if state["status"] == "done":
            continue
        due = state.get("next_attempt_at")
        if due is not None and _utc(datetime.fromisoformat(due)) > now:
            return False  # Backing off; try again on a later run.
        outcome = await _erase(clients.get(step), step, request)
        state = _next_state(state, outcome, now)
        request.steps = {**request.steps, step: state}
        if state["status"] == "failed":
            request.stalled_at = now
        await session.commit()
        _record(step, request, outcome, state)
        if state["status"] != "done":
            return False
    await _finish(session, request, now)
    return True


async def _erase(client: Any, step: str, request: AccountDeletionRequest) -> str:
    """Call the service's erase step: `done`, `payment_pending`, or a failure code."""
    if client is None:
        return "unavailable"
    try:
        response = await client.post_json(
            f"/internal/v1/personal-data/{request.user_id}/erase",
            {},
            operation=f"{step}.personal_data.erase",
            expected_statuses={204, _PAYMENT_IN_FLIGHT},
            request_id=str(request.id),
        )
    except httpx.HTTPStatusError as error:
        return f"http_{error.response.status_code}"
    except Exception as error:  # Codes only; upstream detail may carry personal data.
        return "timeout" if isinstance(error, httpx.TimeoutException) else "transport_error"
    return PAYMENT_PENDING if response.status_code == _PAYMENT_IN_FLIGHT else "done"


def _next_state(state: dict[str, Any], outcome: str, now: datetime) -> dict[str, Any]:
    if outcome == "done":
        return {**state, "status": "done", "last_error_code": None, "next_attempt_at": None}
    if outcome == PAYMENT_PENDING:
        return {
            **state,
            "last_error_code": PAYMENT_PENDING,
            "next_attempt_at": (now + PAYMENT_WAIT).isoformat(),
        }
    attempts = int(state["attempts"]) + 1
    if attempts >= MAX_ATTEMPTS:
        return {
            **state,
            "status": "failed",
            "attempts": attempts,
            "last_error_code": outcome,
            "next_attempt_at": None,
        }
    delay = min(BACKOFF_BASE * 2 ** (attempts - 1), BACKOFF_CAP)
    return {
        **state,
        "attempts": attempts,
        "last_error_code": outcome,
        "next_attempt_at": (now + delay).isoformat(),
    }


def _record(
    step: str, request: AccountDeletionRequest, outcome: str, state: dict[str, Any]
) -> None:
    label = (
        "done"
        if state["status"] == "done"
        else "stalled"
        if state["status"] == "failed"
        else "deferred"
        if outcome == PAYMENT_PENDING
        else "retry"
    )
    account_deletion_steps.labels(step=step, outcome=label).inc()
    logger.info(
        "Account deletion step",
        extra={
            "request_id": str(request.id),
            "step": step,
            "outcome": label,
            "attempts": state["attempts"],
            "error_code": state["last_error_code"],
        },
    )


async def _finish(session: AsyncSession, request: AccountDeletionRequest, now: datetime) -> None:
    """Remove the profile and everything hanging off it, then close the request."""
    user_id: UUID = request.user_id
    for model in (ApplicationSession, RoleAssignment, AgreementAcceptance, EmailChange):
        await session.execute(delete(model).where(model.user_id == user_id))
    await session.execute(delete(User).where(User.id == user_id))
    # The audit row names the request, not the deleted person.
    await record_audit(
        session,
        "privacy.account_deleted",
        request_id=str(request.id),
        metadata={"deletion_request_id": str(request.id)},
        now=now,
    )
    request.status = "completed"
    request.completed_at = now
    await session.commit()
    account_deletion_steps.labels(step="profile", outcome="done").inc()
    logger.info("Account deleted", extra={"request_id": str(request.id)})
