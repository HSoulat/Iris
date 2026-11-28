"""Feature 011 helpers: an identity_directory double with ``lookup_contacts`` and roster seeding.

Assumed interface (T018 must match): ``IdentityDirectory.lookup_contacts(ids: set[UUID]) ->
dict[UUID, dict]`` maps each known user ID to an item shaped like Identity's
``POST /internal/v1/users/contacts`` response (``id``, ``phone``, ``address``, ``birthDate``);
unknown IDs are omitted; a failed lookup raises ``IdentityDirectoryUnavailable``.
"""

from datetime import UTC, datetime
from decimal import Decimal
from uuid import UUID, uuid4

from fixtures.booking_api import AnyTeacherDirectory
from studio.models import Booking, WaitlistEntry

ADDRESS = {
    "line1": "12 rue des Lilas",
    "line2": None,
    "postcode": "75011",
    "city": "Paris",
    "country": "FR",
}


def contact_item(user_id: UUID) -> dict:
    return {
        "id": str(user_id),
        "phone": "+33612345678",
        "address": ADDRESS,
        "birthDate": "1990-04-02",
    }


class ContactDirectory(AnyTeacherDirectory):
    """Knows the contacts of ``known`` users; ``fail`` simulates Identity being down."""

    def __init__(self, known: set[UUID] | None = None, *, fail: bool = False) -> None:
        self.known = known
        self.fail = fail
        self.calls: list[set[UUID]] = []

    async def lookup_contacts(self, ids):
        from studio.identity_directory import IdentityDirectoryUnavailable

        self.calls.append(set(ids))
        if self.fail:
            raise IdentityDirectoryUnavailable("down")
        return {
            user_id: contact_item(user_id)
            for user_id in ids
            if self.known is None or user_id in self.known
        }


async def add_student_booking(
    sessions, class_id: UUID, *, status: str = "confirmed", student_id: UUID | None = None
) -> UUID:
    """Insert a free booking with the given status for ``student_id`` and return the student."""
    student = student_id or uuid4()
    async with sessions() as session, session.begin():
        session.add(
            Booking(
                id=uuid4(),
                class_session_id=class_id,
                student_user_id=student,
                status=status,
                price_minor=0,
                currency="EUR",
                settlement_type="free",
                idempotency_key=uuid4().hex,
                confirmed_at=datetime.now(UTC),
                version=1,
            )
        )
    return student


async def add_waitlist_entry(
    sessions, class_id: UUID, *, status: str = "waiting", student_id: UUID | None = None
) -> UUID:
    """Insert a waitlist entry (``waiting`` or ``withdrawn``) and return the student."""
    student = student_id or uuid4()
    async with sessions() as session, session.begin():
        session.add(
            WaitlistEntry(
                class_session_id=class_id,
                student_user_id=student,
                status=status,
                idempotency_key=uuid4().hex,
                rank=Decimal(1),
                created_at=datetime.now(UTC),
            )
        )
    return student
