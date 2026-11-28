"""Commerce attention items for the admin Overview (FR-025, US4 AS3).

Owner only: refunds that failed and need a person. Professors get an empty list because
none of commerce's kinds concern them; students and anonymous callers are denied. Kinds with
nothing to do are omitted. `label` is a plain English fallback; the client shows its own text
for each `kind`.
"""

from typing import Any

from fastapi import APIRouter
from sqlalchemy import func, select

from commerce.api.deps import Session
from commerce.api.passes import AnyUser
from commerce.api.problems import forbidden
from commerce.models import Refund
from commerce.security.authorization import Action, ResourceScope, Role, is_authorized

router = APIRouter(tags=["Commerce"])


def item(kind: str, count: int, severity: str, label: str, target: str) -> dict[str, Any]:
    return {"kind": kind, "count": count, "severity": severity, "label": label, "target": target}


@router.get("/admin/attention/commerce", operation_id="listCommerceAttentionItems")
async def list_commerce_attention(
    principal: AnyUser, session: Session
) -> dict[str, list[dict[str, Any]]]:
    """Return non-empty attention counts, most severe first."""
    scope = ResourceScope(studio_id=principal.studio_id)
    # READ_OFFER_STATUS admits the owner and professors with recent MFA, and no one else.
    if not is_authorized(principal, Action.READ_OFFER_STATUS, scope):
        raise forbidden(principal, Action.READ_OFFER_STATUS, scope, "Teacher access is required")
    if Role.OWNER not in principal.roles:
        return {"items": []}
    failed = int(
        await session.scalar(
            select(func.count()).select_from(Refund).where(Refund.status == "failed")
        )
        or 0
    )
    items = [item("refund_failed", failed, "critical", "Refunds failed", "/admin/bookings")]
    return {"items": items if failed else []}
