"""Encrypt voucher codes at rest and key the lookup digest (removes risk acceptance RA-007-01).

Adds ``code_ciphertext`` (AES-256-GCM, bound to the row id; see ``commerce.voucher_crypto``),
re-keys every stored voucher (the ciphertext from ``code_display``, ``code_digest`` as an HMAC
of the code), then drops ``code_display`` and its index so no readable code remains. Retired
pre-007 rows (no code) are left untouched. The migration needs ``COMMERCE_VOUCHER_CODE_KEY``
whenever a row has a code, and fails with a clear message otherwise.

The downgrade decrypts back into ``code_display`` and restores the unsalted SHA-256 digest;
it needs the same key.

Revision ID: 0011_voucher_code_encryption
Revises: 0010_voucher_code_display
"""

import hashlib
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from commerce.voucher_crypto import (
    KEY_ENV,
    VoucherKeyError,
    decrypt_code,
    encrypt_code,
    lookup_digest,
)

revision: str = "0011_voucher_code_encryption"
down_revision: str | None = "0010_voucher_code_display"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "commerce_voucher_offers"
_INDEX = "ix_commerce_voucher_offers_code_display"

vouchers = sa.table(
    _TABLE,
    sa.column("id", sa.Uuid()),
    sa.column("code_digest", sa.String()),
    sa.column("code_display", sa.String()),
    sa.column("code_ciphertext", sa.String()),
)


def _require_key(rows: Sequence[object], direction: str) -> None:
    """Fail with a clear message when there is data to convert but no usable key."""
    if not rows:
        return
    try:
        lookup_digest("probe")
    except VoucherKeyError as error:
        raise RuntimeError(
            f"{KEY_ENV} must be set to migrate voucher codes ({direction}): {error}"
        ) from None


def upgrade() -> None:
    connection = op.get_bind()
    rows = connection.execute(
        sa.select(vouchers.c.id, vouchers.c.code_display).where(
            vouchers.c.code_display.is_not(None)
        )
    ).all()
    # Checked before any DDL, so a missing key leaves the schema untouched (SQLite DDL is
    # not transactional).
    _require_key(rows, "upgrade")
    op.add_column(_TABLE, sa.Column("code_ciphertext", sa.String(length=255), nullable=True))
    for voucher_id, code in rows:
        connection.execute(
            sa.update(vouchers)
            .where(vouchers.c.id == voucher_id)
            .values(code_ciphertext=encrypt_code(code, voucher_id), code_digest=lookup_digest(code))
        )
    op.drop_index(_INDEX, table_name=_TABLE)
    with op.batch_alter_table(_TABLE) as batch:
        batch.drop_column("code_display")


def downgrade() -> None:
    connection = op.get_bind()
    rows = connection.execute(
        sa.select(vouchers.c.id, vouchers.c.code_ciphertext).where(
            vouchers.c.code_ciphertext.is_not(None)
        )
    ).all()
    _require_key(rows, "downgrade")
    op.add_column(_TABLE, sa.Column("code_display", sa.String(length=64), nullable=True))
    for voucher_id, ciphertext in rows:
        code = decrypt_code(ciphertext, voucher_id)
        connection.execute(
            sa.update(vouchers)
            .where(vouchers.c.id == voucher_id)
            .values(
                code_display=code,
                code_digest=hashlib.sha256(code.encode("utf-8")).hexdigest(),
            )
        )
    op.create_index(_INDEX, _TABLE, ["code_display"])
    with op.batch_alter_table(_TABLE) as batch:
        batch.drop_column("code_ciphertext")
