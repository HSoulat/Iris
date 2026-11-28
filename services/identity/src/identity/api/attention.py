"""Identity attention items for the admin Overview (FR-025, US4 AS3).

Owner only: pending teacher invitations, professor offboardings in progress, and student
account deletions that stalled after exhausting their retries. Kinds with nothing to do are
omitted. `label` is a plain English fallback; the client shows its own text for each `kind`.
"""

from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter
from iris_security.authorization import Action
from sqlalchemy import func, select

from identity.api.teacher_invitations import CurrentPrincipal, Session, require_owner_action
from identity.models.accounts import TeacherInvitation, TeacherRevocation
from identity.models.deletion import AccountDeletionRequest

router = APIRouter(tags=["Identity and security"])


def item(kind: str, count: int, severity: str, label: str, target: str) -> dict[str, Any]:
    return {"kind": kind, "count": count, "severity": severity, "label": label, "target": target}


@router.get("/admin/attention/identity", operation_id="listIdentityAttentionItems")
async def list_identity_attention(
    principal: CurrentPrincipal, session: Session
) -> dict[str, list[dict[str, Any]]]:
    """Return non-empty attention counts, most severe first."""
    require_owner_action(principal, Action.MANAGE_TEACHER_INVITATIONS)

    async def count(model, *conditions) -> int:
        return int(
            await session.scalar(select(func.count()).select_from(model).where(*conditions)) or 0
        )

    stalled = await count(
        AccountDeletionRequest,
        AccountDeletionRequest.status == "in_progress",
        AccountDeletionRequest.stalled_at.is_not(None),
    )
    offboarding = await count(TeacherRevocation, TeacherRevocation.completed_at.is_(None))
    invitations = await count(
        TeacherInvitation,
        TeacherInvitation.accepted_at.is_(None),
        TeacherInvitation.revoked_at.is_(None),
        TeacherInvitation.expires_at > datetime.now(UTC),
    )
    candidates = [
        ("account_deletion_stalled", stalled, "critical", "Account deletions stalled", "security"),
        ("offboarding_in_progress", offboarding, "warning", "Offboardings in progress", "team"),
        ("invitation_pending", invitations, "info", "Invitations pending", "team"),
    ]
    return {
        "items": [
            item(kind, n, severity, label, f"/admin/{section}")
            for kind, n, severity, label, section in candidates
            if n
        ]
    }
