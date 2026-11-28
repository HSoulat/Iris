"""Public image variants (FR-042, research §3): WebP with immutable caching."""

from uuid import uuid4

from fixtures.migrated import migrated_database_url, run_public  # noqa: F401

from studio.models import MediaAsset


def test_serves_each_width_as_immutable_webp(migrated_database_url: str) -> None:  # noqa: F811
    asset = MediaAsset(
        id=uuid4(),
        alt_text="Salle",
        variant_480=b"small",
        variant_960=b"medium",
        variant_1600=b"large",
        width=1600,
        height=1000,
        uploaded_by_user_id=uuid4(),
    )

    async def scenario(client, _sessions) -> None:
        for width, payload in ((480, b"small"), (960, b"medium"), (1600, b"large")):
            response = await client.get(f"/api/v1/media/{asset.id}/{width}")
            assert response.status_code == 200
            assert response.headers["content-type"] == "image/webp"
            assert response.headers["cache-control"] == "public, max-age=31536000, immutable"
            assert response.content == payload
        assert (await client.get(f"/api/v1/media/{asset.id}/700")).status_code == 422
        assert (await client.get(f"/api/v1/media/{uuid4()}/480")).status_code == 404

    run_public(migrated_database_url, [asset], scenario)
