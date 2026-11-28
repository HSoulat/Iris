"""Single-studio test fixture values."""

from typing import Any


def studio_seed_values() -> dict[str, Any]:
    """Return stable, non-sensitive studio values for integration tests."""
    return {
        "name": "Iris Yoga Studio",
        "timezone": "Europe/Paris",
        "currency": "EUR",
        "description": "A welcoming neighborhood yoga studio.",
        "location": {"city": "Paris", "country": "FR"},
    }
