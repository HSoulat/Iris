"""Versioned end-user agreement (terms of use and privacy notice) and acceptances (FR-063)."""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from identity.models.base import Base

ACCEPTANCE_METHODS = ("person", "seed", "automatic")
_ONE_DRAFT = "state = 'draft'"


class AgreementVersion(Base):
    """One version of the agreement in French and English; published versions are immutable."""

    __tablename__ = "identity_agreement_versions"
    __table_args__ = (
        CheckConstraint("version > 0", name="ck_identity_agreement_versions_version"),
        CheckConstraint(
            "state in ('draft', 'published')", name="ck_identity_agreement_versions_state"
        ),
        CheckConstraint(
            "state <> 'published' OR (published_at IS NOT NULL "
            "AND terms_fr IS NOT NULL AND length(terms_fr) > 0 "
            "AND terms_en IS NOT NULL AND length(terms_en) > 0 "
            "AND privacy_fr IS NOT NULL AND length(privacy_fr) > 0 "
            "AND privacy_en IS NOT NULL AND length(privacy_en) > 0)",
            name="ck_identity_agreement_versions_publishable",
        ),
        UniqueConstraint("version", name="uq_identity_agreement_versions_version"),
        Index(
            "uq_identity_agreement_versions_one_draft",
            "state",
            unique=True,
            postgresql_where=text(_ONE_DRAFT),
            sqlite_where=text(_ONE_DRAFT),
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    state: Mapped[str] = mapped_column(String(16), nullable=False, default="draft")
    terms_fr: Mapped[str | None] = mapped_column(Text)
    terms_en: Mapped[str | None] = mapped_column(Text)
    privacy_fr: Mapped[str | None] = mapped_column(Text)
    privacy_en: Mapped[str | None] = mapped_column(Text)
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    published_by_user_id: Mapped[UUID | None] = mapped_column(Uuid)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )


class AgreementAcceptance(Base):
    """A person's acceptance of one agreement version. Non-`person` methods are written only
    for feature 003 test accounts (003 FR-011a)."""

    __tablename__ = "identity_agreement_acceptances"
    __table_args__ = (
        CheckConstraint(
            "method in ('person', 'seed', 'automatic')",
            name="ck_identity_agreement_acceptances_method",
        ),
    )

    user_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("identity_users.id", ondelete="CASCADE"), primary_key=True
    )
    agreement_version: Mapped[int] = mapped_column(
        Integer, ForeignKey("identity_agreement_versions.version"), primary_key=True
    )
    accepted_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    method: Mapped[str] = mapped_column(
        String(16), nullable=False, default="person", server_default="person"
    )
