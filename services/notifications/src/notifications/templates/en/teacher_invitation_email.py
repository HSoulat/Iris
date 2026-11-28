"""Professor invitation email, in English."""

SUBJECT = "Your invitation to teach with Iris"


def body(link: str, expires_at: str) -> str:
    return (
        "You have been invited to join the studio as a teacher on Iris.\n\n"
        f"Accept the invitation here: {link}\n\n"
        f"This link works once and expires on {expires_at}. "
        "If you were not expecting this invitation, you can ignore this email."
    )
