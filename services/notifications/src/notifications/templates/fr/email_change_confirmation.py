"""Email change confirmation, in French."""

SUBJECT = "Confirmez votre nouvelle adresse e-mail Iris"


def body(link: str) -> str:
    return (
        "Vous avez demandé à utiliser cette adresse e-mail pour votre compte Iris.\n\n"
        f"Confirmez-la ici : {link}\n\n"
        "Ce lien ne fonctionne qu’une fois et expire bientôt. "
        "Si vous n’êtes pas à l’origine de cette demande, ignorez ce message."
    )
