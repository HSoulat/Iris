"""Non-secret initial owner fixture values for tests."""

from uuid import UUID


def owner_seed_values(studio_id: UUID) -> dict[str, str | UUID]:
    """Return a deterministic, provider-neutral owner identity for integration tests."""
    return {
        "identity_subject": "test-issuer|iris-owner",
        "email": "owner@example.test",
        "display_name": "Iris Owner",
        "studio_id": studio_id,
    }
