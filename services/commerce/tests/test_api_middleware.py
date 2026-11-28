from uuid import UUID

from fastapi import FastAPI
from fastapi.testclient import TestClient

from commerce.api.middleware import configure_api


def test_problem_responses_and_request_ids() -> None:
    app = FastAPI()
    configure_api(app)

    @app.get("/api/v1/probe")
    def probe(limit: int) -> dict[str, int]:
        return {"limit": limit}

    client = TestClient(app)
    invalid = client.get("/api/v1/probe?limit=not-a-number", headers={"X-Request-ID": "test-123"})
    assert invalid.status_code == 422
    assert invalid.headers["content-type"].startswith("application/problem+json")
    assert invalid.headers["x-request-id"] == "test-123"
    assert invalid.json()["requestId"] == "test-123"
    assert invalid.json()["detail"] == "Request validation failed"
    assert "not-a-number" not in invalid.text

    missing = client.get("/missing", headers={"X-Request-ID": "invalid/id"})
    assert missing.status_code == 404
    assert missing.json()["type"] == "about:blank"
    assert UUID(missing.headers["x-request-id"])
    assert missing.json()["requestId"] == missing.headers["x-request-id"]


def test_typed_problem_can_carry_a_stable_code() -> None:
    from commerce.api.problems import VOUCHER_CODE_TAKEN, TypedProblem

    app = FastAPI()
    configure_api(app)

    @app.get("/api/v1/probe-code")
    def probe() -> None:
        raise TypedProblem(409, "conflict", "Code taken", code=VOUCHER_CODE_TAKEN)

    @app.get("/api/v1/probe-plain")
    def plain() -> None:
        raise TypedProblem(409, "conflict", "Plain")

    client = TestClient(app)
    assert VOUCHER_CODE_TAKEN == "voucher_code_taken"
    assert client.get("/api/v1/probe-code").json()["code"] == "voucher_code_taken"
    assert "code" not in client.get("/api/v1/probe-plain").json()


def test_voucher_problem_codes_are_registered_with_status_and_field() -> None:
    """T004a (FR-023, FR-035): the 422 voucher codes name their field; voucher_code_taken stays."""
    from commerce.api.problems import VOUCHER_PROBLEMS_007

    assert VOUCHER_PROBLEMS_007 == {
        "voucher_code_taken": (409, "code"),
        "voucher_percentage_too_high": (422, "discountValue"),
        "voucher_dates_invalid": (422, "validUntil"),
        "voucher_currency_mismatch": (422, "currency"),
    }
