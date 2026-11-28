"""Studio attention items for the admin Overview (FR-025, US4 AS3).

Each item counts things that need a person: class changes waiting for confirmation, class
cancellations still processing or failed, and failed pass restorations. Professors see only
their own classes' items and never `pass_restoration_failed`, which only the owner can act on.
`label` is a plain English fallback; the client shows its own text for each `kind`.
"""

from typing import Annotated, Any

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from studio.db import get_session
from studio.models import ClassCancellation, ClassChangeProposal, ClassSession, SettlementRequest
from studio.security.teacher import Teacher, is_owner

router = APIRouter(tags=["Classes and bookings"])


def item(kind: str, count: int, severity: str, label: str, target: str) -> dict[str, Any]:
    return {"kind": kind, "count": count, "severity": severity, "label": label, "target": target}


@router.get("/admin/attention/studio", operation_id="listStudioAttentionItems")
async def list_studio_attention(
    principal: Teacher,
    session: Annotated[AsyncSession, Depends(get_session)],
) -> dict[str, list[dict[str, Any]]]:
    """Return non-empty attention counts, most severe first."""
    owner = is_owner(principal)

    async def count_for(model, *conditions) -> int:
        statement = select(func.count()).select_from(model).where(*conditions)
        if not owner:
            statement = statement.join(
                ClassSession, ClassSession.id == model.class_session_id
            ).where(ClassSession.teacher_user_id == principal.user_id)
        return int(await session.scalar(statement) or 0)

    items: list[dict[str, Any]] = []
    failed = await count_for(ClassCancellation, ClassCancellation.status == "failed")
    if failed:
        items.append(
            item(
                "class_cancellation_failed",
                failed,
                "critical",
                "Class cancellations failed",
                "/admin/schedule",
            )
        )
    if owner:
        restorations = int(
            await session.scalar(
                select(func.count())
                .select_from(SettlementRequest)
                .where(
                    SettlementRequest.compensation == "restore_pass_session",
                    SettlementRequest.status == "failed",
                )
            )
            or 0
        )
        if restorations:
            items.append(
                item(
                    "pass_restoration_failed",
                    restorations,
                    "critical",
                    "Pass restorations failed",
                    "/admin/bookings",
                )
            )
    pending = await count_for(
        ClassChangeProposal, ClassChangeProposal.status == "pending_confirmation"
    )
    if pending:
        items.append(
            item(
                "change_confirmation_pending",
                pending,
                "warning",
                "Class changes waiting for confirmation",
                "/admin/schedule",
            )
        )
    processing = await count_for(ClassCancellation, ClassCancellation.status == "processing")
    if processing:
        items.append(
            item(
                "class_cancellation_processing",
                processing,
                "info",
                "Class cancellations in progress",
                "/admin/schedule",
            )
        )
    return {"items": items}
