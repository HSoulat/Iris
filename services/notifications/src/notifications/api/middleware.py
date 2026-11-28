"""HTTP conventions shared by notifications API endpoints."""

import logging
import re
from http import HTTPStatus
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from notifications.api.router import router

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


def _problem(request: Request, status_code: int, detail: str) -> JSONResponse:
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
        },
    )


async def _http_exception_handler(
    request: Request, exception: StarletteHTTPException
) -> JSONResponse:
    detail = exception.detail if isinstance(exception.detail, str) else "Request failed"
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
        "Unhandled notifications API exception",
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
