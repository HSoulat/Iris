"""Voucher offers (stored as code digests) and transactional redemptions."""

from datetime import datetime
from uuid import UUID, uuid4

from iris_security.attempts import FailedAttemptColumns, failed_attempt_table_args
from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
    Uuid,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from commerce.models.base import Base


class FailedAttempt(Base, FailedAttemptColumns):
    """Failed voucher checks per account/address for the FR-022 attempt limits."""

    __tablename__ = "commerce_failed_attempts"
    __table_args__ = failed_attempt_table_args("commerce")


class VoucherOffer(Base):
    """A purchase discount; vouchers never grant sessions.

    Redemption looks up ``code_digest``, an HMAC of the normalised code.
    """

    __tablename__ = "commerce_voucher_offers"
    __table_args__ = (
        CheckConstraint(
            "discount_type in ('fixed', 'percentage')", name="ck_commerce_vouchers_type"
        ),
        CheckConstraint(
            "discount_value > 0 AND discount_value <= 10000",
            name="ck_commerce_vouchers_value",
        ),
        CheckConstraint(
            "discount_type <> 'fixed' OR currency IS NOT NULL",
            name="ck_commerce_vouchers_fixed_currency",
        ),
        CheckConstraint("redemption_limit > 0", name="ck_commerce_vouchers_limit"),
        CheckConstraint(
            "per_student_limit > 0 AND per_student_limit <= redemption_limit",
            name="ck_commerce_vouchers_per_student_limit",
        ),
        CheckConstraint("status in ('active', 'inactive')", name="ck_commerce_vouchers_status"),
        CheckConstraint(
            "eligibility in ('all', 'class_booking', 'session_pass')",
            name="ck_commerce_vouchers_eligibility",
        ),
        CheckConstraint(
            "valid_until IS NULL OR valid_until > valid_from",
            name="ck_commerce_vouchers_validity",
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    code_digest: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    # The normalised code, AES-256-GCM sealed (``commerce.voucher_crypto``) and shown to staff;
    # null on retired pre-007 vouchers, which are not listed. ``code_digest`` is its HMAC.
    code_ciphertext: Mapped[str | None] = mapped_column(String(255))
    discount_type: Mapped[str] = mapped_column(String(16), nullable=False)
    discount_value: Mapped[int] = mapped_column(Integer, nullable=False)
    currency: Mapped[str | None] = mapped_column(String(3))
    eligibility: Mapped[str] = mapped_column(String(16), nullable=False, default="all")
    valid_from: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    valid_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    redemption_limit: Mapped[int] = mapped_column(Integer, nullable=False)
    # Uses allowed per student (FR-012); never above the total limit.
    per_student_limit: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default="1"
    )
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="active")
    # FR-022: rejected attempts against this voucher; locked at the threshold until the
    # owner re-enables it.
    failed_attempt_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
    locked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_by: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class VoucherRedemption(Base):
    """One voucher use for one purchase; counted against the limit under a row lock."""

    __tablename__ = "commerce_voucher_redemptions"
    __table_args__ = (
        UniqueConstraint("payment_id", name="uq_commerce_voucher_redemptions_payment"),
        CheckConstraint("discount_minor >= 0", name="ck_commerce_voucher_redemptions_amount"),
        CheckConstraint(
            "status in ('reserved', 'redeemed', 'released')",
            name="ck_commerce_voucher_redemptions_status",
        ),
        Index("ix_commerce_voucher_redemptions_offer", "voucher_offer_id", "status"),
        Index(
            "ix_commerce_voucher_redemptions_student",
            "voucher_offer_id",
            "student_user_id",
            "status",
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), primary_key=True, default=uuid4)
    voucher_offer_id: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("commerce_voucher_offers.id"), nullable=False
    )
    student_user_id: Mapped[UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    payment_id: Mapped[UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("commerce_payments.id"), nullable=False
    )
    discount_minor: Mapped[int] = mapped_column(Integer, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="reserved")
    redeemed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
