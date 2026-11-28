"""Owner-only finance summary and downloadable report (FR-026, FR-031 to FR-035).

The report is generated on request from the same lines and totals as the summary and is never
stored. The download is written to the security log first; if identity cannot record it, the
download is refused with an empty ``503`` (fail closed, FR-034). Only the range and the row
count are logged here, never names.
"""

from __future__ import annotations

import logging
from collections.abc import Iterator
from datetime import date
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import StreamingResponse

from commerce.api.deps import Session, Studio
from commerce.api.passes import AnyUser
from commerce.api.problems import TypedProblem, forbidden
from commerce.domain.finance import (
    MAX_RANGE_DAYS,
    ReportUnavailable,
    pass_sessions_used,
    report_lines,
    summarise,
)
from commerce.domain.finance_report import render_csv, render_pdf
from commerce.identity_client import AuditUnavailable, IdentityClient
from commerce.observability import report_generations
from commerce.security.authorization import Action, ResourceScope, is_authorized
from commerce.studio_client import StudioClient, StudioProfile, StudioUnavailable

router = APIRouter(tags=["Commerce"])
logger = logging.getLogger(__name__)

FromDate = Annotated[date, Query(alias="fromDate")]
ToDate = Annotated[date, Query(alias="toDate")]
_CHUNK = 64 * 1024
_MEDIA = {"csv": "text/csv; charset=utf-8", "pdf": "application/pdf"}


def _require_owner(principal) -> None:
    """Owner with recent MFA only (MANAGE_STUDIO); everyone else is denied."""
    if not is_authorized(
        principal, Action.MANAGE_STUDIO, ResourceScope(studio_id=principal.studio_id)
    ):
        raise forbidden(
            principal,
            Action.MANAGE_STUDIO,
            ResourceScope(studio_id=principal.studio_id),
            "Only the owner can view financial figures",
        )


def _check_range(from_date: date, to_date: date) -> None:
    if from_date > to_date:
        raise TypedProblem(422, "finance-range-invalid", "fromDate must not be after toDate.")
    if (to_date - from_date).days + 1 > MAX_RANGE_DAYS:
        raise TypedProblem(
            422, "finance-range-too-long", f"The range is limited to {MAX_RANGE_DAYS} days."
        )


async def _studio_profile(studio: StudioClient) -> StudioProfile | None:
    try:
        return await studio.get_studio()
    except StudioUnavailable:
        return None


@router.get("/admin/finance/summary", operation_id="getFinanceSummary")
async def get_finance_summary(
    principal: AnyUser,
    session: Session,
    studio: Studio,
    from_date: FromDate,
    to_date: ToDate,
) -> dict[str, Any]:
    """Period totals, computed by the function that totals the report lines (FR-032)."""
    _require_owner(principal)
    _check_range(from_date, to_date)
    profile = await _studio_profile(studio)
    lines = await report_lines(session, from_date, to_date)
    used = await pass_sessions_used(session, from_date, to_date)
    return summarise(
        lines, currency=profile.currency if profile else "EUR", pass_sessions_used=used
    ).as_contract()


def _chunks(content: bytes) -> Iterator[bytes]:
    for start in range(0, len(content), _CHUNK):
        yield content[start : start + _CHUNK]


@router.get("/admin/finance/report", operation_id="downloadFinanceReport")
async def download_finance_report(
    principal: AnyUser,
    session: Session,
    request: Request,
    studio: Studio,
    from_date: FromDate,
    to_date: ToDate,
    format: Literal["csv", "pdf"],  # noqa: A002 - the contract's query parameter name
    lang: Literal["fr", "en"] = "fr",
) -> Response:
    """Generate the report, record the download, then stream it as an attachment."""
    _require_owner(principal)
    _check_range(from_date, to_date)
    identity = IdentityClient(getattr(request.app.state, "identity_client", None))
    profile = await _studio_profile(studio)
    try:
        lines = await report_lines(session, from_date, to_date, identity=identity, lang=lang)
    except ReportUnavailable:
        logger.warning("finance_report_names_unavailable")
        raise HTTPException(503, "Student names are unavailable; try again") from None
    used = await pass_sessions_used(session, from_date, to_date)
    summary = summarise(
        lines, currency=profile.currency if profile else "EUR", pass_sessions_used=used
    )

    # Audit first: when identity cannot record the download, nothing is sent (FR-034).
    try:
        await identity.record_audit(
            "finance.report.downloaded",
            actor_id=principal.user_id,
            request_id=getattr(request.state, "request_id", "unknown"),
            metadata={
                "format": format,
                "from_date": from_date.isoformat(),
                "to_date": to_date.isoformat(),
                "row_count": len(lines),
            },
        )
    except AuditUnavailable:
        logger.warning("finance_report_audit_unavailable")
        return Response(status_code=503)

    render = render_csv if format == "csv" else render_pdf
    content = render(lines, summary, from_date, to_date, lang)
    report_generations.labels(format=format).inc()
    logger.info(
        "finance_report_downloaded",
        extra={
            "format": format,
            "from_date": from_date.isoformat(),
            "to_date": to_date.isoformat(),
            "row_count": len(lines),
        },
    )
    filename = f"iris-finance-{from_date.isoformat()}_{to_date.isoformat()}.{format}"
    return StreamingResponse(
        _chunks(content),
        media_type=_MEDIA[format],
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Content-Length": str(len(content)),
            "Cache-Control": "no-store",
        },
    )
