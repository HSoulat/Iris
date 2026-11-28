"""Refund confirmation email, in French."""

SUBJECT = "Votre remboursement a été effectué"


def body(amount: str) -> str:
    return (
        f"Nous avons remboursé {amount} sur votre moyen de paiement d’origine.\n\n"
        "Selon votre banque, le montant peut mettre quelques jours à apparaître sur votre "
        "compte. Vous pouvez consulter vos paiements dans Iris."
    )
