"""Notice sent to the previous address after an email change, in English."""

SUBJECT = "The email address of your Iris account has changed"


def body() -> str:
    return (
        "The email address of your Iris account was just changed. "
        "This address is no longer used to sign in or to contact you.\n\n"
        "If you did not make this change, contact the studio right away."
    )
