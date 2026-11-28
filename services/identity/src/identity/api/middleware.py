"""HTTP conventions shared by identity API endpoints."""

import logging
import re
from http import HTTPStatus
from typing import Any
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from identity.api.internal_audit import internal_audit_router
from identity.api.owner_admin import router as owner_admin_router
from identity.api.problems import VALIDATION_CODES, CodedProblem
from identity.api.router import router
from identity.api.student_accounts import internal_router as identity_internal_router
from identity.api.student_accounts import router as student_accounts_router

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
    request: Request, status_code: int, detail: str, extra: dict[str, Any] | None = None
) -> JSONResponse:
    try:
        title = HTTPStatus(status_code).phrase
    except ValueError:
        title = "HTTP Error"
    return JSONResponse(
        status_code=status_code,
        media_type="application/problem+json",
        content={
            "type": "about:blank",
            "title": title,
            "status": status_code,
            "detail": detail,
            "instance": request.url.path,
            "requestId": request.state.request_id,
            **(extra or {}),
        },
    )


async def _http_exception_handler(
    request: Request, exception: StarletteHTTPException
) -> JSONResponse:
    detail = exception.detail if isinstance(exception.detail, str) else "Request failed"
    extra = exception.extra() if isinstance(exception, CodedProblem) else None
    response = _problem(request, exception.status_code, detail, extra)
    if exception.headers:
        response.headers.update(exception.headers)
    return response


async def _validation_exception_handler(
    request: Request, exception: RequestValidationError
) -> JSONResponse:
    extra = None
    for error in exception.errors():
        location = error.get("loc", ())
        if len(location) >= 2:
            mapped = VALIDATION_CODES.get((request.url.path, str(location[0]), str(location[-1])))
            if mapped is not None:
                extra = {"code": mapped[0], "field": mapped[1]}
                break
    return _problem(request, 422, "Request validation failed", extra)


async def _unhandled_exception_handler(request: Request, exception: Exception) -> JSONResponse:
    logger.exception(
        "Unhandled identity API exception",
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
    app.include_router(student_accounts_router, prefix="/api/v1")
    app.include_router(owner_admin_router, prefix="/api/v1")
    app.include_router(identity_internal_router)
    app.include_router(internal_audit_router)
