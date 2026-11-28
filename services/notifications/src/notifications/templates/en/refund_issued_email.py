"""Refund confirmation email, in English."""

SUBJECT = "Your refund has been issued"


def body(amount: str) -> str:
    return (
        f"We have refunded {amount} to your original payment method.\n\n"
        "Depending on your bank, it can take a few days to appear on your statement. "
        "You can review your payments in Iris."
    )
