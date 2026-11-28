# Identity provider: Keycloak

Iris uses self-hosted Keycloak for sign-in, passwords, authenticator-app MFA, and recovery
codes. The Iris identity
service keeps profiles, studio roles, invitations, sessions, and the audit history; Keycloak
keeps credentials, OTP secrets, and recovery codes. Iris never stores those.

## Deployment

- Chart: [`infra/helm/keycloak`](../../infra/helm/keycloak), official
  `quay.io/keycloak/keycloak` image pinned by the chart `appVersion`.
- One namespace per environment (for example `keycloak`), separate from the Iris services,
  with its **own PostgreSQL database and user**. Never share the Iris service databases.
- Per-environment values: [`infra/environments/keycloak/`](../../infra/environments/keycloak)
  (`development.yaml`, `staging.yaml`, `production.yaml`). Replace the `.invalid` placeholder
  domains before deploying staging or production.
- TLS ends at the ingress; Keycloak trusts `X-Forwarded-*` (`KC_PROXY_HEADERS=xforwarded`).
  Route only the public paths (`/realms/`, `/resources/`, `/js/`) from the internet; keep
  `/admin/` reachable only from the operators' network. Port 9000 (health/metrics) is
  cluster-internal.
- Production runs two replicas; sessions are shared through the database (default
  `jdbc-ping` clustering).
- Backups follow the same policy as the other databases: point-in-time recovery, at most
  1 hour of data loss.

Secrets (created by the external secret manager, never committed):

| Secret (default name) | Keys | Purpose |
|---|---|---|
| `keycloak-database` | `url` (`jdbc:postgresql://…/keycloak`), `username`, `password` | Keycloak's own database |
| `keycloak-bootstrap-admin` | `username`, `password` | First-start administrator; create a named admin, then delete this user and the Secret |
| `keycloak-smtp` | `username`, `password` | Brevo SMTP relay for email verification and password reset |

Install:

```bash
helm upgrade --install keycloak infra/helm/keycloak --namespace keycloak \
  -f infra/environments/keycloak/<environment>.yaml
```

## Realm

The realm file ([`files/realm.json`](../../infra/helm/keycloak/files/realm.json)) is
imported on first start only; later edits go through the admin console or a reviewed
import, never by overwriting a live realm. Keycloak's built-in client scopes (`basic` for
`sub`, `profile`, `email`, `roles`, `acr`) are kept; the Iris audience and `amr` mappers sit
on the `iris-web` and `iris-native` clients. Do not add a `clientScopes` list to the import:
it replaces the built-in scopes and tokens lose `sub`.

- **Students** register themselves with their email (verified outside development) and sign
  in with a password; no MFA.
- **Owner and professor** accounts carry the realm role `iris-staff`. The `iris browser`
  flow then requires an authenticator-app code, or one unused recovery code, after the
  password. Tokens carry the `amr` claim (`pwd`, `otp`), which Identity checks before it
  records MFA for a session.
- **Password lockout** stays with Keycloak: brute-force protection after 10 failures, up to
  15 minutes' wait. Iris's own limits cover voucher codes and invitation links.
- Clients:
  - `iris-web`: confidential, authorization code + PKCE, redirect
    `<web origin>/api/v1/auth/callback`. Identity exchanges the code server-side and sets
    the HttpOnly session cookie.
  - `iris-native`: public, authorization code + PKCE, redirect `iris://auth/callback`
    (Android; iOS is on standby).
  - `iris-identity-admin`: service account with only `manage-users`/`view-users`, used by
    Identity to grant or remove `iris-staff`, add the `CONFIGURE_TOTP` and
    `CONFIGURE_RECOVERY_AUTHN_CODES` required actions for new staff, and remove a
    professor's OTP and recovery-code credentials for the owner-verified MFA reset.
    It also updates a user's email address for the profile email change: after
    the new address is confirmed, Identity sets `email` (and the username, because the realm
    uses the email as username) through the admin API, always and only for the requester's own
    identity subject.
- User profile: the realm declares the user profile (`realm.json`, `components`) with `email`
  set to `edit: admin` only, so users can't change their email in the Keycloak account
  console. The only way to change it is the confirmed email change in Iris, which Identity
  performs with `iris-identity-admin`. `username`, `firstName` and `lastName` keep Keycloak's
  default permissions (view admin/user, edit admin/user) and `email` stays required for users.
  Apply the setting to an existing realm by re-importing or editing the user profile in the
  admin console; the chart import does not change a realm that already exists.
- Owner account recovery (lost authenticator and codes) is a manual, verified support
  process by a realm administrator; email alone never bypasses MFA.

## Web sign-in flow

- `GET /api/v1/auth/sign-in` starts it: Identity stores a single-use row in
  `identity_authorization_requests` (state, nonce, PKCE verifier), binds it to the browser
  with the `__Host-iris_auth` cookie (10 minutes), and redirects to Keycloak (authorization
  code + PKCE S256). `GET /api/v1/auth/callback` exchanges the code server-side through
  `OIDC_INTERNAL_BASE_URL` with the `iris-web` secret, then creates the web session on
  `__Host-iris_session` (8 hours) and redirects to the validated return path.
- Modes: sign in, reauthenticate (`prompt=login&max_age=0`, for recent-MFA), and register
  (`prompt=create`).
- Errors carry stable codes: `auth.sign_in_cancelled`, `auth.sign_in_expired`,
  `auth.sign_in_unavailable`, `auth.account_disabled`, `auth.sign_in_failed`. Recent-MFA 403s
  carry `auth.recent_mfa_required`.
- An `amr` of `otp` or `recovery` counts as the second factor. The OTP and recovery
  authenticator configs need `default.reference.value` or Keycloak omits `amr`.
- Sign-out ends the Keycloak session too (admin `DELETE sessions/{sid}`), best-effort.
- `realm.staffSecondFactor` (chart values): `required` (default) or `optional`; `optional`
  is allowed only in development. The services' `IRIS_MFA_OPTIONAL` is effective only when
  `IRIS_ENV` is `development` or `test`, is refused at startup in staging and production,
  and is blocked by the Helm guard `iris.mfaOptionalGuard` and CI
  (`scripts/check-mfa-optional-config.py`). The old `IRIS_TEST_SIGNIN` is ignored with a
  startup warning; the earlier test sign-in, test accounts, and test outbox are removed.
- Settings (`OIDC_INTERNAL_BASE_URL`, `OIDC_WEB_CLIENT_SECRET` in Secret
  `iris-identity-oidc`): see [configuration.md](configuration.md).
- Development accounts: `seed.py dev-accounts --studio-id`, described in
  [getting-started.md](../development/getting-started.md). Playwright signs in through
  Keycloak (`apps/client/tests/e2e/fixtures/sign-in-as.ts`).

## Wiring the Iris services

| Setting | Where | Value |
|---|---|---|
| `OIDC_ISSUER` | Identity | `<keycloak hostname>/realms/<realm>` |
| `OIDC_JWKS_URL` | Identity | `<issuer>/protocol/openid-connect/certs` |
| `OIDC_API_AUDIENCE` | Identity | `iris-api` (added by the `iris-api` client scope) |
| `OIDC_WEB_CLIENT_ID` | Identity | `iris-web` |
| `OIDC_ALLOWED_ALGORITHMS` | Identity | `RS256` (Keycloak's default realm key) |
| `EXPO_PUBLIC_OIDC_ISSUER` | Android build | same as `OIDC_ISSUER` |
| `EXPO_PUBLIC_OIDC_NATIVE_CLIENT_ID` | Android build | `iris-native` |
| `EXPO_PUBLIC_OIDC_API_AUDIENCE` | Android build | `iris-api` |

The `iris-web` client secret and the `iris-identity-admin` client secret are copied from the
admin console into the identity service's runtime secrets (`secretEnv`); the setting names
are defined by the identity provider integration.

## Known gaps

- Android native flow: nothing creates native sessions from bearer
  tokens, so `_status_for` drops staff roles for bearer callers and `amr` is not recorded
  for them. A follow-up feature must fix this.
- Identity never calls `KeycloakAdminClient.grant_staff_role`, so granting `iris-staff` (and
  the OTP/recovery required actions) on a role change or invitation acceptance is not
  automatic yet. Follow-up work; until then a realm administrator grants the role.
- The web session lasts 8 hours (`__Host-iris_session`). No lifetime is specified, so
  this is a chosen default.
- Only the development realm (`iris-development`) is defined. Staging and production need their
  domains, database, and Secrets first.
