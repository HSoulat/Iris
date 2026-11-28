"""Only identity's workload token reaches the internal personal-data operations (T128)."""

from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from integration.test_personal_data import _Verifier

from notifications.main import app


def test_personal_data_operations_deny_everyone_but_identity(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = uuid4()
    calls = [
        ("get", f"/internal/v1/personal-data/{user}", "notifications.personal_data.read"),
        ("post", f"/internal/v1/personal-data/{user}/erase", "notifications.personal_data.erase"),
    ]
    with TestClient(app) as client:
        monkeypatch.setattr(app.state, "workload_token_verifier", _Verifier(), raising=False)
        for method, path, operation in calls:
            send = getattr(client, method)
            for service in ("studio", "commerce", "notifications"):
                bearer = {"Authorization": f"Bearer service:{service}:{operation}"}
                assert send(path, headers=bearer).status_code == 403
            wrong = {"Authorization": "Bearer service:identity:notifications.events.accept"}
            assert send(path, headers=wrong).status_code == 403
            assert send(path).status_code == 401
