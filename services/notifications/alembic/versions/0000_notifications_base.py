"""Initialize the notifications migration chain.

Revision ID: 0000_notifications_base
Revises:
"""

from collections.abc import Sequence

revision: str = "0000_notifications_base"
down_revision: str | None = None
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None


def upgrade() -> None:
    """Create the initial migration version for notification-owned data."""


def downgrade() -> None:
    """Remove the initial migration version."""
