# Identity service

Owns application users, studio roles, sessions, professor invitations and offboarding, and
the security audit trail. It is the authorization authority for every other service.

- **Roles**: every owner and professor account also holds `student` (T105), so staff can buy
  and book. It is granted on invitation acceptance, `seed owner`, and test-account seeding
  (migration `0008_staff_student_role` backfilled existing staff). Offboarding revokes only
  `professor`.
- **API**: `/me`, `/auth/csrf`, `/auth/web-session`, `/public/teachers`,
  `/teacher-invitations[/accept]`, `/teacher-revocations/{id}/start|complete`,
  `/teachers/{id}/mfa-resets`, `/security/audit-events`.
- **Internal**: `/internal/v1/authorization/status` (studio, commerce, notifications) and
  `/internal/v1/users/profiles` (studio, notifications).
- **Jobs**: `python -m identity.jobs.audit_retention` deletes audit events older than
  12 months (Helm CronJob).
- **Run**: `uv run uvicorn identity.main:app`; migrate with `uv run alembic upgrade head`.
- **Provider-gated**: MFA enrolment/reset and browser sign-in callbacks wait for the identity
  provider decision (tasks T023, T058).
