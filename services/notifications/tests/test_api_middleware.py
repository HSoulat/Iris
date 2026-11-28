from uuid import UUID

from fastapi import FastAPI
from fastapi.testclient import TestClient

from notifications.api.middleware import configure_api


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
