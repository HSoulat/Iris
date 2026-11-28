"""The shared internal client's GET carries the same scoped token and status checks."""

import asyncio

import httpx
import pytest
from iris_events import AuthenticatedServiceClient


class Tokens:
    async def get_access_token(self, audience: str, operation: str) -> str:
        assert (audience, operation) == ("studio", "studio.personal_data.read")
        return "short-lived-token"


def test_get_json_sends_a_bearer_token_and_validates_the_status() -> None:
    seen: list[httpx.Request] = []

    def handle(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200 if request.url.path.endswith("ok") else 500, json={})

    async def scenario() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as http:
            client = AuthenticatedServiceClient(
                base_url="https://studio.internal",
                audience="studio",
                token_provider=Tokens(),
                http_client=http,
            )
            response = await client.get_json(
                "/internal/v1/personal-data/ok",
                operation="studio.personal_data.read",
                expected_statuses={200},
                request_id="req-1",
            )
            assert response.status_code == 200
            assert seen[0].method == "GET"
            assert seen[0].headers["authorization"] == "Bearer short-lived-token"
            assert seen[0].content == b""
            with pytest.raises(httpx.HTTPStatusError):
                await client.get_json(
                    "/internal/v1/personal-data/bad",
                    operation="studio.personal_data.read",
                    expected_statuses={200},
                )
            with pytest.raises(ValueError):
                await client.get_json(
                    "/api/v1/me", operation="studio.personal_data.read", expected_statuses={200}
                )

    asyncio.run(scenario())
