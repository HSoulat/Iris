"""Professor booking change email, in French."""

SUBJECTS = {
    "studio.booking.confirmed": "Nouvelle réservation pour l’un de vos cours",
    "studio.booking.cancelled": "Une réservation a été annulée pour l’un de vos cours",
}
DEFAULT_SUBJECT = "Une réservation a changé pour l’un de vos cours"
MISSING_LINK = "la liste des participants dans Iris"


def body(link: str) -> str:
    return (
        "La liste des participants de l’un de vos cours a changé.\n\n"
        f"Connectez-vous pour la consulter : {link}\n\n"
        "Les coordonnées des élèves ne sont disponibles que dans Iris."
    )
