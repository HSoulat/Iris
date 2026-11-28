"""Iris preset becomes the design palette (feature 010, US10, R11).

Rows that use the ``iris`` preset (``palette_kind = 'preset'``) in state ``draft`` or
``published`` get the new base ``tokens``; ``secondary_color`` moves from ``#7a6a3f`` to
``#d4a373`` only when it still holds the old value, and ``footer_color`` moves from ``neutral``
to ``main`` so the studio gets the green footer. ``previous`` rows, custom palettes and other
presets are left alone. The downgrade restores the old values on the same rows (``footer_color``
back to ``neutral`` only when it is ``main``, ``secondary_color`` only when it is ``#d4a373``).
The literals are embedded on purpose: migrations are frozen and do not import domain code.

Revision ID: 0017_iris_preset_010
Revises: 0016_appearance_colour_roles
"""

import logging
from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op

revision: str = "0017_iris_preset_010"
down_revision: str | Sequence[str] | None = "0016_appearance_colour_roles"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

logger = logging.getLogger("alembic.runtime.migration")

_OLD_TOKENS = {
    "light": {
        "surface": "#faf7f2",
        "card": "#ffffff",
        "ink": "#1f2a24",
        "muted": "#5b655e",
        "primary": "#3f6b55",
        "on-primary": "#ffffff",
        "accent": "#ad5337",
        "success": "#2f6b3f",
        "warning": "#8a5a00",
        "danger": "#a63a32",
        "divider": "#ddd5c9",
        "input-border": "#8f8576",
        "ring": "#3f6b55",
    },
    "dark": {
        "surface": "#141816",
        "card": "#1e2421",
        "ink": "#ece8e1",
        "muted": "#b0b8b2",
        "primary": "#86baa0",
        "on-primary": "#141816",
        "accent": "#e89678",
        "success": "#7fc48f",
        "warning": "#e0b45c",
        "danger": "#f08a80",
        "divider": "#2e3632",
        "input-border": "#7a847d",
        "ring": "#86baa0",
    },
}
_NEW_TOKENS = {
    "light": {
        "surface": "#f7f5f0",
        "card": "#ffffff",
        "ink": "#243329",
        "muted": "#526356",
        "primary": "#243329",
        "on-primary": "#ffffff",
        "accent": "#9c5b42",
        "success": "#2f6b3f",
        "warning": "#8a5a00",
        "danger": "#a63a32",
        "divider": "#ded8cb",
        "input-border": "#8f8576",
        "ring": "#243329",
    },
    "dark": {
        "surface": "#161d18",
        "card": "#1f2822",
        "ink": "#ede9e1",
        "muted": "#b3bdb5",
        "primary": "#a9c7b2",
        "on-primary": "#161d18",
        "accent": "#e0a487",
        "success": "#7fc48f",
        "warning": "#e0b45c",
        "danger": "#f08a80",
        "divider": "#2f3a33",
        "input-border": "#7a867d",
        "ring": "#a9c7b2",
    },
}
_OLD_SECONDARY = "#7a6a3f"
_NEW_SECONDARY = "#d4a373"

_appearances = sa.table(
    "studio_appearances",
    sa.column("id", sa.Uuid),
    sa.column("state", sa.String),
    sa.column("palette_kind", sa.String),
    sa.column("preset_id", sa.String),
    sa.column("tokens", sa.JSON),
    sa.column("secondary_color", sa.String),
    sa.column("footer_color", sa.String),
)


def _convert(tokens: dict[str, Any], secondary: tuple[str, str], footer: tuple[str, str]) -> int:
    """Rewrite the Iris preset rows; ``secondary`` and ``footer`` are (from, to) pairs."""
    connection = op.get_bind()
    rows = connection.execute(
        sa.select(_appearances.c.id, _appearances.c.secondary_color, _appearances.c.footer_color)
        .where(_appearances.c.palette_kind == "preset")
        .where(_appearances.c.preset_id == "iris")
        .where(_appearances.c.state.in_(("draft", "published")))
    ).all()
    for row_id, row_secondary, row_footer in rows:
        values: dict[str, Any] = {"tokens": tokens}
        if row_secondary is not None and row_secondary.lower() == secondary[0].lower():
            values["secondary_color"] = secondary[1]
        if row_footer == footer[0]:
            values["footer_color"] = footer[1]
        connection.execute(
            sa.update(_appearances).where(_appearances.c.id == row_id).values(**values)
        )
    return len(rows)


def upgrade() -> None:
    count = _convert(_NEW_TOKENS, (_OLD_SECONDARY, _NEW_SECONDARY), ("neutral", "main"))
    logger.info("0017: recomputed the Iris preset on %d appearance row(s)", count)


def downgrade() -> None:
    count = _convert(_OLD_TOKENS, (_NEW_SECONDARY, _OLD_SECONDARY), ("main", "neutral"))
    logger.info("0017: restored the previous Iris preset on %d appearance row(s)", count)
