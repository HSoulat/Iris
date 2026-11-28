"""Fake studio, commerce, and notifications clients for the personal-data steps (T129, T130).

They stand in for the services' internal APIs (`GET /internal/v1/personal-data/{userId}` and
`POST .../erase`) that identity calls through its workload clients, and record every call.
"""

from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any

import httpx

SERVICES = ("studio", "commerce", "notifications")
SLICES: dict[str, dict[str, Any]] = {
    "studio": {"bookings": [{"id": "b-1", "status": "confirmed"}], "waitlistEntries": []},
    "commerce": {"passes": [{"id": "p-1", "sessionsLeft": 4}], "payments": []},
    "notifications": {"preferences": {"classReminders": True}, "devices": []},
}


@dataclass
class FakeService:
    """One service's internal API; `erase_results` are consumed one per erase call."""

    name: str
    log: list[tuple[str, str, str]]
    fail_reads: bool = False
    erase_results: list[int] = field(default_factory=list)
    erase_default: int = 204

    async def get_json(self, path, *, operation, expected_statuses, request_id=None):
        self.log.append((self.name, "read", path))
        assert operation == f"{self.name}.personal_data.read"
        assert 200 in expected_statuses
        if self.fail_reads:
            raise httpx.ConnectError("service down")
        return httpx.Response(200, json={"service": self.name, "data": SLICES[self.name]})

    async def post_json(self, path, payload, *, operation, expected_statuses, request_id=None):
        self.log.append((self.name, "erase", path))
        assert operation == f"{self.name}.personal_data.erase"
        assert path.endswith("/erase") and request_id
        status = self.erase_results.pop(0) if self.erase_results else self.erase_default
        if status not in expected_statuses:
            raise httpx.HTTPStatusError(
                "failed", request=httpx.Request("POST", path), response=httpx.Response(status)
            )
        return httpx.Response(status)


class FakeServices:
    """The three clients sharing one ordered call log."""

    def __init__(self) -> None:
        self.log: list[tuple[str, str, str]] = []
        self.clients = {name: FakeService(name, self.log) for name in SERVICES}

    def __getitem__(self, name: str) -> FakeService:
        return self.clients[name]

    def install(self, app: Any) -> dict[str, Any]:
        """Put the clients on app state; return the previous ones for restoring."""
        previous = {name: getattr(app.state, f"{name}_client", None) for name in SERVICES}
        for name, client in self.clients.items():
            setattr(app.state, f"{name}_client", client)
        return previous

    @staticmethod
    def restore(app: Any, previous: dict[str, Any]) -> None:
        for name, client in previous.items():
            setattr(app.state, f"{name}_client", client)


@asynccontextmanager
async def api_with_services(url: str, services: FakeServices, *, real_auth: bool = False):
    """The identity harness with the fake clients on app state (the harness swaps studio's)."""
    from fixtures.identity_api import identity_api
    from identity.main import app

    async with identity_api(url, real_auth=real_auth) as harness:
        previous = services.install(app)
        try:
            yield harness
        finally:
            services.restore(app, previous)
