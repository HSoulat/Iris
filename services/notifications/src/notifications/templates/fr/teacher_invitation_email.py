"""Professor invitation email, in French."""

SUBJECT = "Invitation à enseigner avec Iris"


def body(link: str, expires_at: str) -> str:
    return (
        "Vous êtes invité·e à rejoindre le studio comme professeur·e dans Iris.\n\n"
        f"Acceptez l’invitation ici : {link}\n\n"
        f"Ce lien ne fonctionne qu’une fois et expire le {expires_at}. "
        "Si vous n’attendiez pas cette invitation, ignorez ce message."
    )
