"""Email change confirmation, in English."""

SUBJECT = "Confirm your new Iris email address"


def body(link: str) -> str:
    return (
        "You asked to use this email address for your Iris account.\n\n"
        f"Confirm it here: {link}\n\n"
        "This link works once and expires soon. "
        "If you did not make this request, ignore this message."
    )
