"""Identity-owned users, role assignments, sessions, invitations, and audit records."""

from datetime import date, datetime
from typing import Any
from uuid import UUID, uuid4

from iris_security.attempts import FailedAttemptColumns, failed_attempt_table_args
from sqlalchemy import (
    JSON,
    CheckConstraint,
    Date,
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
from sqlalchemy.orm import Mapped, mapped_column, relationship

from identity.models.base import Base


def split_display_name(display_name: str) -> tuple[str, str]:
    """Split a full name into ``(given_name, family_name)`` (feature 011, research R3).

    The last whitespace-separated word is the family name and the rest the given name; a
    one-word name is all given name. Migration ``0009`` carries a frozen copy of this rule.
    """
    words = display_name.split()
    if not words:
        return "", ""
    if len(words) == 1:
        return words[0][:80], ""
    return " ".join(words[:-1])[:80], words[-1][:80]


class User(Base):
    """Application-level user profile linked to an external OIDC identity subject."""

    __tablename__ = "identity_users"
    __table_args__ = (
        CheckConstraint("email = lower(email)", name="ck_identity_users_email_normalized"),
        CheckConstraint("status in ('active', 'disabled')", name="ck_identity_users_status"),
        CheckConstraint(
            "preferred_language in ('fr', 'en')", name="ck_identity_users_preferred_language"
        ),
        # The postal address is set as a whole or not at all (line 2 stays optional).
        CheckConstraint(
            "(address_line1 IS NULL) = (address_postcode IS NULL) AND "
            "(address_line1 IS NULL) = (address_city IS NULL) AND "
            "(address_line1 IS NULL) = (address_country IS NULL)",
            name="ck_identity_users_address_all_or_nothing",
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    identity_subject: Mapped[str] = mapped_column(String(255), nullable=False, unique=True)
    email: Mapped[str] = mapped_column(String(320), nullable=False, unique=True)
    # Derived from the split name on profile save; still written as-is by sign-in for now.
    display_name: Mapped[str] = mapped_column(String(160), nullable=False)
    given_name: Mapped[str] = mapped_column(String(80), nullable=False)
    family_name: Mapped[str] = mapped_column(
        String(80), nullable=False, default="", server_default=""
    )
    public_display_name: Mapped[str | None] = mapped_column(String(60))
    phone: Mapped[str | None] = mapped_column(String(24))
    address_line1: Mapped[str | None] = mapped_column(String(120))
    address_line2: Mapped[str | None] = mapped_column(String(120))
    address_postcode: Mapped[str | None] = mapped_column(String(20))
    address_city: Mapped[str | None] = mapped_column(String(80))
    address_country: Mapped[str | None] = mapped_column(String(60))
    birth_date: Mapped[date | None] = mapped_column(Date)
    # ETag value of GET /me/profile, +1 on every profile save.
    profile_version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default="1"
    )
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="active")
    # Interface and email language; French unless the person chose English (FR-048).
    preferred_language: Mapped[str] = mapped_column(
        String(2), nullable=False, default="fr", server_default="fr"
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now()
    )

    role_assignments: Mapped[list["RoleAssignment"]] = relationship(
        back_populates="user",
        foreign_keys="RoleAssignment.user_id",
    )
    sessions: Mapped[list["ApplicationSession"]] = relationship(back_populates="user")

    def __init__(self, **kwargs: Any) -> None:
        # Callers that only know the full name get the R3 split (until profile save owns it).
        if "given_name" not in kwargs and "display_name" in kwargs:
            kwargs["given_name"], family = split_display_name(kwargs["display_name"])
            kwargs.setdefault("family_name", family)
        super().__init__(**kwargs)


class RoleAssignment(Base):
    """Studio-scoped role assignment with at most one active owner and professor."""

    __tablename__ = "identity_role_assignments"
    __table_args__ = (
        CheckConstraint(
            "role in ('student', 'professor', 'owner')",
            name="ck_identity_role_assignments_role",
        ),
        CheckConstraint(
            "status in ('active', 'revoked')",
            name="ck_identity_role_assignments_status",
        ),
        Index(
            "uq_identity_active_teacher_role",
            "studio_id",
            "role",
            unique=True,
            postgresql_where=text("status = 'active' AND role IN ('owner', 'professor')"),
            sqlite_where=text("status = 'active' AND role IN ('owner', 'professor')"),
        ),
        Index(
            "uq_identity_active_user_role",
            "user_id",
            "role",
            "studio_id",
            unique=True,
            postgresql_where=text("status = 'active'"),
            sqlite_where=text("status = 'active'"),
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("identity_users.id", ondelete="CASCADE"), nullable=False
    )
    role: Mapped[str] = mapped_column(String(16), nullable=False)
    studio_id: Mapped[UUID] = mapped_column(Uuid, nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="active")
    granted_by: Mapped[UUID | None] = mapped_column(
        Uuid, ForeignKey("identity_users.id", ondelete="SET NULL"), nullable=True
    )
    granted_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    user: Mapped[User] = relationship(back_populates="role_assignments", foreign_keys=[user_id])


class ApplicationSession(Base):
    """Application session metadata; raw cookies and bearer tokens are never persisted."""

    __tablename__ = "identity_application_sessions"
    __table_args__ = (
        CheckConstraint(
            "session_type in ('web', 'native')",
            name="ck_identity_sessions_type",
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("identity_users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    session_type: Mapped[str] = mapped_column(String(16), nullable=False)
    provider_session_id: Mapped[str | None] = mapped_column(String(255))
    credential_digest: Mapped[str | None] = mapped_column(String(128), unique=True)
    csrf_secret_digest: Mapped[str | None] = mapped_column(String(128))
    issued_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    last_activity_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    mfa_authenticated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    user: Mapped[User] = relationship(back_populates="sessions")


class TeacherInvitation(Base):
    """Single-use invitation stored as a digest and bounded by an explicit expiry."""

    __tablename__ = "identity_teacher_invitations"
    __table_args__ = (
        CheckConstraint(
            "accepted_at IS NULL OR revoked_at IS NULL",
            name="ck_identity_invitation_terminal_state",
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    email: Mapped[str] = mapped_column(String(320), nullable=False, index=True)
    token_digest: Mapped[str] = mapped_column(String(128), nullable=False, unique=True)
    invited_by_user_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("identity_users.id"), nullable=False
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    accepted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # FR-022: rejected acceptance attempts with this link; locked at the threshold until the
    # owner re-enables it. A locked invitation still expires on schedule.
    failed_attempt_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
    locked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


class FailedAttempt(Base, FailedAttemptColumns):
    """Failed invitation acceptances per account/address for the FR-022 attempt limits."""

    __tablename__ = "identity_failed_attempts"
    __table_args__ = failed_attempt_table_args("identity")


class SecurityAuditEvent(Base):
    """Append-only, non-secret security audit metadata with a 12-month retention horizon."""

    __tablename__ = "identity_security_audit_events"
    __table_args__ = (
        Index("ix_identity_audit_occurred_at", "occurred_at"),
        CheckConstraint("event_type <> ''", name="ck_identity_audit_event_type"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    actor_user_id: Mapped[UUID | None] = mapped_column(
        Uuid, ForeignKey("identity_users.id", ondelete="SET NULL")
    )
    subject_user_id: Mapped[UUID | None] = mapped_column(
        Uuid, ForeignKey("identity_users.id", ondelete="SET NULL")
    )
    event_type: Mapped[str] = mapped_column(String(100), nullable=False)
    occurred_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    request_id: Mapped[str | None] = mapped_column(String(128))
    source_ip: Mapped[str | None] = mapped_column(String(45))
    event_metadata: Mapped[dict[str, Any]] = mapped_column(
        "metadata", JSON, nullable=False, default=dict
    )


class TeacherRevocation(Base):
    """Professor offboarding: sign-in is disabled at start; role is revoked at completion."""

    __tablename__ = "identity_teacher_revocations"

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    teacher_user_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("identity_users.id"), nullable=False, unique=True
    )
    started_by_user_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("identity_users.id"), nullable=False
    )
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class EmailChange(Base):
    """Pending email change of one person (feature 011); the confirmation token is hashed."""

    __tablename__ = "identity_email_changes"
    __table_args__ = (
        UniqueConstraint("new_email", name="uq_identity_email_changes_new_email"),
        UniqueConstraint("token_hash", name="uq_identity_email_changes_token_hash"),
    )

    user_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("identity_users.id", ondelete="CASCADE"), primary_key=True
    )
    # Stored lowercase; the service layer normalizes before writing.
    new_email: Mapped[str] = mapped_column(String(320), nullable=False)
    # Hex SHA-256 of the 32-byte token.
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    requested_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class AuthorizationRequest(Base):
    """Single-use web sign-in request (feature 014): state, nonce, and PKCE verifier.

    Only digests of the ``state`` and of the ``__Host-iris_auth`` binding cookie are stored.
    The row is deleted when the callback consumes it.
    """

    __tablename__ = "identity_authorization_requests"
    __table_args__ = (
        CheckConstraint(
            "mode in ('sign-in', 'register', 'reauthenticate')",
            name="ck_identity_authorization_requests_mode",
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    # SHA-256 (hex) of the random state (32 bytes, base64url).
    state_digest: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    # SHA-256 (hex) of the __Host-iris_auth cookie value.
    binding_digest: Mapped[str] = mapped_column(Text, nullable=False)
    nonce: Mapped[str] = mapped_column(Text, nullable=False)
    # PKCE verifier (43-128 chars); single use.
    code_verifier: Mapped[str] = mapped_column(Text, nullable=False)
    mode: Mapped[str] = mapped_column(Text, nullable=False)
    # Already validated: same-origin path, max 2048 chars.
    return_to: Mapped[str] = mapped_column(Text, nullable=False)
    # Set only for ``reauthenticate``.
    session_id: Mapped[UUID | None] = mapped_column(
        Uuid, ForeignKey("identity_application_sessions.id", ondelete="CASCADE")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    # created_at + 10 minutes.
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
