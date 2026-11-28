"""Notice sent to the previous address after an email change, in French."""

SUBJECT = "L’adresse e-mail de votre compte Iris a changé"


def body() -> str:
    return (
        "L’adresse e-mail de votre compte Iris vient d’être modifiée. "
        "Cette adresse n’est plus utilisée pour vous connecter ni pour vous écrire.\n\n"
        "Si vous n’êtes pas à l’origine de ce changement, contactez le studio sans attendre."
    )
