import asyncio
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import httpx
import jwt
from iris_events import AuthenticatedServiceClient, deliver_outbox_event
from iris_security.workload import WorkloadOIDCSettings, WorkloadOIDCTokenVerifier
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from notifications.db import get_session
from notifications.events.inbox import InboxEvent, accept_event
from notifications.main import app


class TokenProvider:
    async def get_access_token(self, audience: str, operation: str) -> str:
        assert audience == "notifications"
        assert operation == "notifications.events.accept"
        return "short-lived-service-token"


class StaticWorkloadVerifier(WorkloadOIDCTokenVerifier):
    def __init__(self, claims: dict[str, object]) -> None:
        super().__init__(
            WorkloadOIDCSettings(
                issuer="https://issuer.example.test",
                jwks_url="https://issuer.example.test/jwks",
                audience="iris-internal",
            )
        )
        self.claims = claims

    def verify_access_token(self, token: str) -> dict[str, object]:
        if token != "signed-workload-token":
            raise jwt.InvalidTokenError("Invalid test token")
        return self.claims


def test_inbox_deduplicates_event_ids_and_delivery_uses_scoped_authentication() -> None:
    async def run() -> None:
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with engine.begin() as connection:
            await connection.run_sync(InboxEvent.__table__.create)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        event_id = uuid4()
        body = {
            "eventId": str(event_id),
            "eventType": "studio.class.updated",
            "aggregateType": "class",
            "aggregateId": str(uuid4()),
            "aggregateVersion": 2,
            "occurredAt": datetime.now(UTC).isoformat(),
        }
        async with sessions() as session:
            async with session.begin():
                assert await accept_event(session, body) is True
                assert await accept_event(session, body) is False

        requests: list[httpx.Request] = []

        async def handle(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(409)

        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as http_client:
            service_client = AuthenticatedServiceClient(
                base_url="https://notifications.internal",
                audience="notifications",
                token_provider=TokenProvider(),
                http_client=http_client,
            )
            outbox_event = SimpleNamespace(
                event_id=event_id,
                event_type=body["eventType"],
                aggregate_type=body["aggregateType"],
                aggregate_id=body["aggregateId"],
                aggregate_version=body["aggregateVersion"],
                occurred_at=datetime.fromisoformat(body["occurredAt"]),
                data={},
                delivered_at=None,
                next_attempt_at=datetime.now(UTC),
                last_error_code="transport_error",
            )
            status_code = await deliver_outbox_event(
                outbox_event,
                service_client,
                request_id="request-123",
            )
        assert status_code == 409
        assert outbox_event.delivered_at is not None
        assert outbox_event.next_attempt_at is None
        assert outbox_event.last_error_code is None
        assert len(requests) == 1
        assert requests[0].headers["authorization"] == "Bearer short-lived-service-token"
        assert requests[0].headers["x-request-id"] == "request-123"
        await engine.dispose()

    asyncio.run(run())


def test_authenticated_client_rejects_insecure_targets_and_public_paths() -> None:
    async def run() -> None:
        async with httpx.AsyncClient() as http_client:
            try:
                AuthenticatedServiceClient(
                    base_url="http://notifications.internal",
                    audience="notifications",
                    token_provider=TokenProvider(),
                    http_client=http_client,
                )
            except ValueError as error:
                assert "HTTPS" in str(error)
            else:
                raise AssertionError("HTTP service URL must be rejected")

            service_client = AuthenticatedServiceClient(
                base_url="https://notifications.internal",
                audience="notifications",
                token_provider=TokenProvider(),
                http_client=http_client,
            )
            try:
                await service_client.post_json(
                    "/api/v1/events",
                    {},
                    operation="notifications.events.accept",
                    expected_statuses={202},
                )
            except ValueError as error:
                assert "internal API path" in str(error)
            else:
                raise AssertionError("Public API paths must be rejected")

    asyncio.run(run())


def test_internal_event_route_authenticates_and_acknowledges_deduplicated_events() -> None:
    async def run() -> None:
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with engine.begin() as connection:
            await connection.run_sync(InboxEvent.__table__.create)
        sessions = async_sessionmaker(engine, expire_on_commit=False)

        async def session_override():
            async with sessions() as session:
                yield session

        now = datetime.now(UTC)
        previous_verifier = app.state.workload_token_verifier
        previous_overrides = app.dependency_overrides.copy()
        app.state.workload_token_verifier = None
        app.dependency_overrides[get_session] = session_override
        event = {
            "eventId": str(uuid4()),
            "eventType": "studio.class.updated",
            "aggregateType": "class",
            "aggregateId": str(uuid4()),
            "aggregateVersion": 2,
            "occurredAt": now.isoformat(),
            "data": {"changeCategories": ["time", "location"]},
        }
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://test",
            ) as client:
                unconfigured = await client.post(
                    "/internal/v1/events",
                    json=event,
                    headers={"Authorization": "Bearer signed-workload-token"},
                )
            assert unconfigured.status_code == 503
        finally:
            app.dependency_overrides.clear()
            app.dependency_overrides.update(previous_overrides)
            app.state.workload_token_verifier = previous_verifier

        app.state.workload_token_verifier = StaticWorkloadVerifier(
            {
                "sub": "service:studio",
                "client_id": "studio",
                "token_use": "service",
                "iat": now.timestamp(),
                "exp": (now + timedelta(minutes=4)).timestamp(),
                "scope": "notifications.events.accept",
            }
        )
        app.dependency_overrides[get_session] = session_override
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://test",
            ) as client:
                headers = {"Authorization": "Bearer signed-workload-token"}
                first = await client.post("/internal/v1/events", json=event, headers=headers)
                duplicate = await client.post("/internal/v1/events", json=event, headers=headers)
                invalid = await client.post(
                    "/internal/v1/events",
                    json=event,
                    headers={"Authorization": "Bearer invalid-token"},
                )
                sensitive_data = await client.post(
                    "/internal/v1/events",
                    json={**event, "data": {"studentEmail": "student@example.test"}},
                    headers=headers,
                )
                boolean_version = await client.post(
                    "/internal/v1/events",
                    json={**event, "aggregateVersion": True},
                    headers=headers,
                )
            assert first.status_code == 202
            assert duplicate.status_code == 409
            assert invalid.status_code == 401
            assert sensitive_data.status_code == 422
            assert boolean_version.status_code == 422
        finally:
            app.dependency_overrides.clear()
            app.dependency_overrides.update(previous_overrides)
            app.state.workload_token_verifier = previous_verifier
            await engine.dispose()

    asyncio.run(run())
