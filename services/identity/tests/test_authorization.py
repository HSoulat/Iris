from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import UUID

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from iris_security.workload import WorkloadOIDCSettings, WorkloadOIDCTokenVerifier

from identity.authorization.policies import (
    Action,
    Principal,
    ResourceScope,
    Role,
    is_authorized,
    verify_workload_identity,
)

USER_A = UUID("00000000-0000-0000-0000-000000000001")
USER_B = UUID("00000000-0000-0000-0000-000000000002")
STUDIO = UUID("10000000-0000-0000-0000-000000000001")


def test_student_access_is_limited_to_owned_resources() -> None:
    student = Principal(USER_A, frozenset({Role.STUDENT}), STUDIO, active=True)

    assert is_authorized(
        student,
        Action.MANAGE_OWN_BOOKING,
        ResourceScope(studio_id=STUDIO, owner_user_id=USER_A),
    )
    assert not is_authorized(
        student,
        Action.MANAGE_OWN_BOOKING,
        ResourceScope(studio_id=STUDIO, owner_user_id=USER_B),
    )
    assert not is_authorized(
        None,
        Action.MANAGE_OWN_BOOKING,
        ResourceScope(studio_id=STUDIO, owner_user_id=USER_A),
    )


def test_professor_requires_assigned_resource_and_recent_mfa() -> None:
    now = datetime(2026, 1, 1, tzinfo=UTC)
    professor = Principal(
        USER_A,
        frozenset({Role.PROFESSOR}),
        STUDIO,
        active=True,
        mfa_authenticated_at=now - timedelta(minutes=5),
    )

    assert is_authorized(
        professor,
        Action.READ_ASSIGNED_ROSTER,
        ResourceScope(studio_id=STUDIO, assigned_teacher_id=USER_A),
        now,
    )
    assert not is_authorized(
        professor,
        Action.READ_ASSIGNED_ROSTER,
        ResourceScope(studio_id=STUDIO, assigned_teacher_id=USER_B),
        now,
    )
    expired_mfa = Principal(
        USER_A,
        professor.roles,
        STUDIO,
        active=True,
        mfa_authenticated_at=now - timedelta(minutes=16),
    )
    assert not is_authorized(
        expired_mfa,
        Action.READ_ASSIGNED_ROSTER,
        ResourceScope(studio_id=STUDIO, assigned_teacher_id=USER_A),
        now,
    )


def test_owner_privileged_access_is_studio_scoped_and_explicit() -> None:
    now = datetime(2026, 1, 1, tzinfo=UTC)
    owner = Principal(
        USER_A,
        frozenset({Role.OWNER}),
        STUDIO,
        active=True,
        mfa_authenticated_at=now,
    )

    assert is_authorized(
        owner,
        Action.MANAGE_OFFERS,
        ResourceScope(studio_id=STUDIO),
        now,
    )
    assert not is_authorized(
        owner,
        Action.MANAGE_OFFERS,
        ResourceScope(studio_id=USER_B),
        now,
    )
    assert not is_authorized(
        owner,
        Action.MANAGE_OWN_BOOKING,
        ResourceScope(studio_id=STUDIO, owner_user_id=USER_A),
        now,
    )


def test_workload_identity_is_short_lived_and_operation_scoped() -> None:
    now = datetime(2026, 1, 1, tzinfo=UTC)
    verifier = Mock()
    verifier.verify_access_token.return_value = {
        "sub": "service:commerce",
        "client_id": "commerce",
        "token_use": "service",
        "iat": now.timestamp(),
        "exp": (now + timedelta(minutes=4)).timestamp(),
        "scope": "booking.confirm payment.refund",
    }

    identity = verify_workload_identity(
        "signed-token",
        verifier,
        expected_service="commerce",
        operation="booking.confirm",
        now=now,
    )
    assert identity.service_name == "commerce"
    assert identity.operations == frozenset({"booking.confirm", "payment.refund"})

    with pytest.raises(PermissionError, match="not authorized"):
        verify_workload_identity(
            "signed-token",
            verifier,
            expected_service="commerce",
            operation="audit.read",
            now=now,
        )
    verifier.verify_access_token.return_value["token_use"] = "user"
    with pytest.raises(PermissionError, match="Invalid workload"):
        verify_workload_identity(
            "signed-token",
            verifier,
            expected_service="commerce",
            operation="booking.confirm",
            now=now,
        )


def test_workload_identity_accepts_only_an_explicit_service_allowlist() -> None:
    now = datetime(2026, 1, 1, tzinfo=UTC)
    verifier = Mock()
    verifier.verify_access_token.return_value = {
        "sub": "service:commerce",
        "client_id": "commerce",
        "token_use": "service",
        "iat": now.timestamp(),
        "exp": (now + timedelta(minutes=4)).timestamp(),
        "scope": "notifications.events.accept",
    }
    identity = verify_workload_identity(
        "signed-token",
        verifier,
        expected_service={"studio", "commerce"},
        operation="notifications.events.accept",
        now=now,
    )
    assert identity.service_name == "commerce"

    with pytest.raises(PermissionError, match="Invalid workload"):
        verify_workload_identity(
            "signed-token",
            verifier,
            expected_service={"studio"},
            operation="notifications.events.accept",
            now=now,
        )


def test_workload_oidc_verifier_checks_signature_issuer_and_audience() -> None:
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    settings = WorkloadOIDCSettings(
        issuer="https://issuer.example.test",
        jwks_url="https://issuer.example.test/jwks",
        audience="iris-internal",
    )

    class TestJwksClient:
        def get_signing_key_from_jwt(self, _: str) -> SimpleNamespace:
            return SimpleNamespace(key=private_key.public_key())

    verifier = WorkloadOIDCTokenVerifier(settings, jwks_client=TestJwksClient())
    now = datetime.now(UTC)
    token = jwt.encode(
        {
            "sub": "service:studio",
            "client_id": "studio",
            "token_use": "service",
            "iat": now.timestamp(),
            "exp": (now + timedelta(minutes=4)).timestamp(),
            "iss": settings.issuer,
            "aud": settings.audience,
            "scope": "notifications.events.accept",
        },
        private_key,
        algorithm="RS256",
    )
    claims = verifier.verify_access_token(token)
    assert claims["sub"] == "service:studio"
