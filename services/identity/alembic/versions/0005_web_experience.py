"""Feature 002: preferred language, end-user agreement versions and acceptances, and account
deletion requests.

Revision ID: 0005_web_experience
Revises: 0003_teacher_revocations

When feature 003 lands first, its `0004_test_signin` becomes the head and this revision must
be rebased onto it (tasks T028).
"""

from collections.abc import Sequence
from datetime import UTC, datetime
from uuid import uuid4

import sqlalchemy as sa
from alembic import op

revision: str = "0005_web_experience"
down_revision: str | None = "0003_teacher_revocations"
branch_labels: Sequence[str] | None = None
depends_on: Sequence[str] | None = None

_ONE_DRAFT = "state = 'draft'"
_ONE_OPEN_DELETION = "status = 'in_progress'"

# Version 1 is a starting template the owner replaces with their own wording, written with
# legal advice (spec Assumptions). It must state the 10-year payment record retention
# (FR-061, FR-063, SC-019).
TERMS_FR = (
    "<h2>Conditions d’utilisation</h2>"
    "<p>Iris permet de consulter le planning du studio, de réserver des cours, d’acheter des "
    "cartes de séances et de gérer vos réservations.</p>"
    "<p>Les réservations, paiements, annulations et remboursements suivent la politique "
    "d’annulation publiée par le studio.</p>"
    "<p>Le studio peut modifier ces conditions ; vous serez invité à accepter la nouvelle "
    "version à votre prochaine connexion.</p>"
)
TERMS_EN = (
    "<h2>Terms of use</h2>"
    "<p>Iris lets you browse the studio schedule, book classes, buy session passes, and manage "
    "your bookings.</p>"
    "<p>Bookings, payments, cancellations, and refunds follow the cancellation policy "
    "published by the studio.</p>"
    "<p>The studio may change these terms; you will be asked to accept the new version the "
    "next time you sign in.</p>"
)
PRIVACY_FR = (
    "<h2>Politique de confidentialité</h2>"
    "<p>Iris conserve votre nom, votre adresse e-mail, vos préférences de langue et de "
    "notification, vos réservations, vos inscriptions en liste d’attente, vos cartes de "
    "séances, ainsi que vos paiements et remboursements, afin de gérer vos cours.</p>"
    "<p>Vous pouvez télécharger une copie de vos données et supprimer votre compte à tout "
    "moment depuis la rubrique Compte.</p>"
    "<p>Lorsque vous supprimez votre compte, votre profil, vos préférences et vos appareils "
    "sont effacés. Pour respecter nos obligations comptables, votre nom et votre adresse "
    "e-mail sont conservés sur les seuls enregistrements de paiement et de remboursement "
    "pendant 10 ans après la suppression de votre compte, puis effacés.</p>"
)
PRIVACY_EN = (
    "<h2>Privacy notice</h2>"
    "<p>Iris keeps your name, email address, language and notification preferences, "
    "bookings, waitlist entries, session passes, and payments and refunds in order to manage "
    "your classes.</p>"
    "<p>You can download a copy of your data and delete your account at any time from "
    "Account.</p>"
    "<p>When you delete your account, your profile, preferences, and devices are erased. To "
    "meet legal accounting obligations, your name and email address are kept on payment and "
    "refund records only, for 10 years after the deletion of your account, and then "
    "erased.</p>"
)


def upgrade() -> None:
    with op.batch_alter_table("identity_users") as batch:
        batch.add_column(
            sa.Column(
                "preferred_language", sa.String(length=2), nullable=False, server_default="fr"
            )
        )
        batch.create_check_constraint(
            "ck_identity_users_preferred_language", "preferred_language in ('fr', 'en')"
        )

    versions = op.create_table(
        "identity_agreement_versions",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("state", sa.String(length=16), nullable=False),
        sa.Column("terms_fr", sa.Text(), nullable=True),
        sa.Column("terms_en", sa.Text(), nullable=True),
        sa.Column("privacy_fr", sa.Text(), nullable=True),
        sa.Column("privacy_en", sa.Text(), nullable=True),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("published_by_user_id", sa.Uuid(), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.CheckConstraint("version > 0", name="ck_identity_agreement_versions_version"),
        sa.CheckConstraint(
            "state in ('draft', 'published')", name="ck_identity_agreement_versions_state"
        ),
        sa.CheckConstraint(
            "state <> 'published' OR (published_at IS NOT NULL "
            "AND terms_fr IS NOT NULL AND length(terms_fr) > 0 "
            "AND terms_en IS NOT NULL AND length(terms_en) > 0 "
            "AND privacy_fr IS NOT NULL AND length(privacy_fr) > 0 "
            "AND privacy_en IS NOT NULL AND length(privacy_en) > 0)",
            name="ck_identity_agreement_versions_publishable",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("version", name="uq_identity_agreement_versions_version"),
    )
    op.create_index(
        "uq_identity_agreement_versions_one_draft",
        "identity_agreement_versions",
        ["state"],
        unique=True,
        postgresql_where=sa.text(_ONE_DRAFT),
        sqlite_where=sa.text(_ONE_DRAFT),
    )
    op.bulk_insert(
        versions,
        [
            {
                "id": uuid4(),
                "version": 1,
                "state": "published",
                "terms_fr": TERMS_FR,
                "terms_en": TERMS_EN,
                "privacy_fr": PRIVACY_FR,
                "privacy_en": PRIVACY_EN,
                "published_at": datetime.now(UTC),
                "published_by_user_id": None,
            }
        ],
    )

    op.create_table(
        "identity_agreement_acceptances",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("agreement_version", sa.Integer(), nullable=False),
        sa.Column("accepted_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("method", sa.String(length=16), nullable=False, server_default="person"),
        sa.CheckConstraint(
            "method in ('person', 'seed', 'automatic')",
            name="ck_identity_agreement_acceptances_method",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["identity_users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["agreement_version"], ["identity_agreement_versions.version"]),
        sa.PrimaryKeyConstraint("user_id", "agreement_version"),
    )

    op.create_table(
        "identity_account_deletion_requests",
        sa.Column("id", sa.Uuid(), nullable=False),
        # The user row is removed on completion; the ID stays only to identify the request.
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("steps", sa.JSON(), nullable=False),
        sa.Column("requested_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("stalled_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "status in ('in_progress', 'completed')",
            name="ck_identity_account_deletion_requests_status",
        ),
        sa.CheckConstraint(
            "status <> 'completed' OR completed_at IS NOT NULL",
            name="ck_identity_account_deletion_requests_completed",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "uq_identity_account_deletion_requests_open",
        "identity_account_deletion_requests",
        ["user_id"],
        unique=True,
        postgresql_where=sa.text(_ONE_OPEN_DELETION),
        sqlite_where=sa.text(_ONE_OPEN_DELETION),
    )
    op.create_index(
        "ix_identity_account_deletion_requests_stalled",
        "identity_account_deletion_requests",
        ["status", "stalled_at"],
    )


def downgrade() -> None:
    op.drop_index(
        "ix_identity_account_deletion_requests_stalled",
        table_name="identity_account_deletion_requests",
    )
    op.drop_index(
        "uq_identity_account_deletion_requests_open",
        table_name="identity_account_deletion_requests",
    )
    op.drop_table("identity_account_deletion_requests")
    op.drop_table("identity_agreement_acceptances")
    op.drop_index(
        "uq_identity_agreement_versions_one_draft", table_name="identity_agreement_versions"
    )
    op.drop_table("identity_agreement_versions")
    with op.batch_alter_table("identity_users") as batch:
        batch.drop_constraint("ck_identity_users_preferred_language", type_="check")
        batch.drop_column("preferred_language")
