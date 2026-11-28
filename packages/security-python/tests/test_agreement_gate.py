"""Shared contract: the end-user agreement gate (feature 002 FR-063, research §24).

Identity's status payload may carry ``agreementAcceptanceRequired``. While true, the shared
request dependency answers 428 (problem type ``agreement-acceptance-required``) to students in
every service. An absent field means false, so services and payloads from before the change
keep working; owners and professors are never gated; identity marks its five exempt operations.
"""

import asyncio
from uuid import uuid4

import httpx
import pytest
from fastapi import Depends, FastAPI, Request
from iris_security.authorization import Principal
from iris_security.http import optional_principal, require_principal
from iris_security.principal import (
    AGREEMENT_PROBLEM_TYPE,
    agreement_exempt,
    install_agreement_gate_handler,
    principal_from_status,
)

STUDIO = uuid4()


def _status(roles: list[str], **extra: object) -> dict[str, object]:
    return {"active": True, "userId": str(uuid4()), "roles": roles, **extra}


def _principal(roles: list[str], **extra: object) -> Principal:
    principal = principal_from_status(_status(roles, **extra), STUDIO)
    assert principal is not None
    return principal


def _app(principal: Principal) -> FastAPI:
    app = FastAPI()
    install_agreement_gate_handler(app)

    async def current(_: Request) -> Principal:
        return principal

    app.dependency_overrides[optional_principal] = current

    @app.get("/gated")
    async def gated(_: Principal = Depends(require_principal)) -> dict[str, bool]:  # noqa: B008
        return {"ok": True}

    @app.get("/exempt")
    @agreement_exempt
    async def exempt(_: Principal = Depends(require_principal)) -> dict[str, bool]:  # noqa: B008
        return {"ok": True}

    return app


def _get(app: FastAPI, path: str) -> httpx.Response:
    async def call() -> httpx.Response:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            return await client.get(path)

    return asyncio.run(call())


def test_student_with_required_flag_gets_428_problem() -> None:
    response = _get(_app(_principal(["student"], agreementAcceptanceRequired=True)), "/gated")
    assert response.status_code == 428
    assert response.headers["content-type"].startswith("application/problem+json")
    body = response.json()
    assert body["type"] == AGREEMENT_PROBLEM_TYPE == "agreement-acceptance-required"
    assert body["code"] == "agreement.acceptance_required"
    assert body["status"] == 428


@pytest.mark.parametrize(
    "extra", [{"agreementAcceptanceRequired": False}, {}], ids=["false", "absent"]
)
def test_student_passes_when_flag_is_false_or_absent(extra: dict[str, object]) -> None:
    assert _get(_app(_principal(["student"], **extra)), "/gated").status_code == 200


@pytest.mark.parametrize("role", ["owner", "professor"])
def test_owners_and_professors_are_never_gated(role: str) -> None:
    principal = _principal([role], agreementAcceptanceRequired=True)
    assert principal.agreement_acceptance_required is False
    assert _get(_app(principal), "/gated").status_code == 200


def test_privileged_role_wins_over_student_role() -> None:
    principal = _principal(["student", "owner"], agreementAcceptanceRequired=True)
    assert _get(_app(principal), "/gated").status_code == 200


def test_exemption_hook_lets_a_marked_operation_through() -> None:
    app = _app(_principal(["student"], agreementAcceptanceRequired=True))
    assert _get(app, "/exempt").status_code == 200
    assert _get(app, "/gated").status_code == 428


def test_non_boolean_flag_is_not_treated_as_required() -> None:
    principal = _principal(["student"], agreementAcceptanceRequired="yes")
    assert principal.agreement_acceptance_required is False


def test_principal_constructs_without_flag() -> None:
    assert Principal(user_id=uuid4()).agreement_acceptance_required is False
