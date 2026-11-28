"""HTTP conventions shared by commerce API endpoints."""

import logging
import re
from http import HTTPStatus
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from commerce.api.adjustments import router as adjustments_router
from commerce.api.attention import router as attention_router
from commerce.api.checkouts import router as checkouts_router
from commerce.api.finance import router as finance_router
from commerce.api.internal_compensation import router as compensation_router
from commerce.api.internal_facts import router as facts_router
from commerce.api.internal_refunds import router as internal_refunds_router
from commerce.api.pass_applications import router as pass_applications_router
from commerce.api.passes import router as passes_router
from commerce.api.personal_data import router as personal_data_router
from commerce.api.problems import ForbiddenProblem, TypedProblem
from commerce.api.provider_webhooks import router as webhooks_router
from commerce.api.router import router
from commerce.api.support import router as support_router
from commerce.api.vat import router as vat_router
from commerce.api.vouchers import router as vouchers_router

logger = logging.getLogger(__name__)
_REQUEST_ID_PATTERN = re.compile(r"[A-Za-z0-9._-]{1,128}\Z")


class CorrelationIdMiddleware:
    """Attach a validated request ID to request state and every response."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = dict(scope.get("headers", []))
        supplied = headers.get(b"x-request-id", b"").decode("ascii", errors="ignore")
        request_id = supplied if _REQUEST_ID_PATTERN.fullmatch(supplied) else str(uuid4())
        scope.setdefault("state", {})["request_id"] = request_id
        response_started = False

        async def send_with_request_id(message: Message) -> None:
            nonlocal response_started
            if message["type"] == "http.response.start":
                response_started = True
                response_headers = [
                    (name, value)
                    for name, value in message.get("headers", [])
                    if name.lower() != b"x-request-id"
                ]
                response_headers.append((b"x-request-id", request_id.encode("ascii")))
                message = {**message, "headers": response_headers}
            await send(message)

        try:
            await self.app(scope, receive, send_with_request_id)
        except Exception as exception:
            if response_started:
                raise
            response = await _unhandled_exception_handler(Request(scope, receive), exception)
            await response(scope, receive, send_with_request_id)


def _problem(
    request: Request,
    status_code: int,
    detail: str,
    *,
    problem_type: str = "about:blank",
    title: str | None = None,
    code: str | None = None,
    field: str | None = None,
) -> JSONResponse:
    if title is None:
        try:
            title = HTTPStatus(status_code).phrase
        except ValueError:
            title = "HTTP Error"
    return JSONResponse(
        status_code=status_code,
        media_type="application/problem+json",
        content={
            "type": problem_type,
            "title": title,
            "status": status_code,
            "detail": detail,
            "instance": request.url.path,
            "requestId": request.state.request_id,
            **({"code": code} if code else {}),
            **({"field": field} if field else {}),
        },
    )


async def _http_exception_handler(
    request: Request, exception: StarletteHTTPException
) -> JSONResponse:
    detail = exception.detail if isinstance(exception.detail, str) else "Request failed"
    if isinstance(exception, TypedProblem):
        response = _problem(
            request,
            exception.status_code,
            detail,
            problem_type=exception.problem_type,
            title=exception.title,
            code=exception.code,
            field=exception.field,
        )
    elif isinstance(exception, ForbiddenProblem):
        response = _problem(request, exception.status_code, detail, code=exception.code)
    else:
        response = _problem(request, exception.status_code, detail)
    if exception.headers:
        response.headers.update(exception.headers)
    return response


async def _validation_exception_handler(
    request: Request, _: RequestValidationError
) -> JSONResponse:
    return _problem(request, 422, "Request validation failed")


async def _unhandled_exception_handler(request: Request, exception: Exception) -> JSONResponse:
    logger.exception(
        "Unhandled commerce API exception",
        exc_info=exception,
        extra={
            "request_id": request.state.request_id,
            "exception_type": type(exception).__name__,
        },
    )
    return _problem(request, 500, "An unexpected error occurred")


def configure_api(app: FastAPI) -> None:
    """Install problem responses, correlation IDs, and the versioned route boundary."""
    app.add_middleware(CorrelationIdMiddleware)
    app.add_exception_handler(StarletteHTTPException, _http_exception_handler)
    app.add_exception_handler(RequestValidationError, _validation_exception_handler)
    app.include_router(router, prefix="/api/v1")
    for feature_router in (
        checkouts_router,
        pass_applications_router,
        webhooks_router,
        passes_router,
        vouchers_router,
        vat_router,
        finance_router,
        adjustments_router,
        attention_router,
        support_router,
    ):
        app.include_router(feature_router, prefix="/api/v1")
    # Internal operations are served at the service root, outside the public /api/v1 tree.
    app.include_router(compensation_router)
    app.include_router(facts_router)
    app.include_router(internal_refunds_router)
    app.include_router(personal_data_router)
