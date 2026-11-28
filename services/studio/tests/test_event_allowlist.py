"""Event data allowlist for the series hint (feature 004, contracts/events-additions.md, T075).

``packages/events-python`` has no test suite of its own; studio uses the package as an
editable dependency, so its contract is checked here.
"""

from uuid import uuid4

import pytest
from iris_events.orm import validate_event_data


def test_series_id_is_accepted_on_class_created() -> None:
    validate_event_data("studio.class.created", {"seriesId": str(uuid4())})
    validate_event_data("studio.class.created", {})


@pytest.mark.parametrize(
    "event_type", ["studio.class.updated", "studio.class.cancelled", "studio.booking.confirmed"]
)
def test_series_id_is_refused_on_other_events(event_type: str) -> None:
    with pytest.raises(ValueError, match="not allowed"):
        validate_event_data(event_type, {"seriesId": str(uuid4())})


def test_series_id_must_be_a_uuid() -> None:
    with pytest.raises(ValueError, match="seriesId"):
        validate_event_data("studio.class.created", {"seriesId": "series-1"})
