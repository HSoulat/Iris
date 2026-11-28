"""Professor booking change email, in English."""

SUBJECTS = {
    "studio.booking.confirmed": "A new booking for one of your classes",
    "studio.booking.cancelled": "A booking was cancelled for one of your classes",
}
DEFAULT_SUBJECT = "A booking changed for one of your classes"
MISSING_LINK = "the Iris teacher roster"


def body(link: str) -> str:
    return (
        "The roster for one of your classes has changed.\n\n"
        f"Sign in to review it: {link}\n\n"
        "Student contact details are available only inside Iris."
    )
