from fastapi.testclient import TestClient

from notifications.main import app

client = TestClient(app)


def test_health_endpoints_report_service_status() -> None:
    assert client.get("/health/live").json() == {"status": "ok"}
    response = client.get("/health/ready")
    assert response.status_code == 503
    assert response.json() == {"status": "not_ready"}
