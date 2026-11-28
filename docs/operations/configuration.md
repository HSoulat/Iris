# Environment configuration and secrets

Iris configuration is injected at runtime; credentials and provider secrets are never
committed to this repository. `.env.example` contains variable names and non-secret local
defaults only. Copy it to a local, ignored `.env` file, then fill required values from a
local secret manager. Do not reuse local, test, staging, and production credentials.

## Environment boundaries

| Environment | `IRIS_ENV` | Data and identity boundary | Seed commands |
|---|---|---|---|
| Local development | `development` | Local Compose PostgreSQL/Redis and sandbox identity accounts | Allowed |
| Automated tests | `test` | Isolated, disposable database per test | Allowed |
| Staging | `staging` | Separate cloud project/cluster, database, provider sandbox credentials, and OIDC audience | Forbidden |
| Production | `production` | Production project/cluster, database, provider accounts, and OIDC audience | Forbidden |

Staging and production secrets must be injected from the platform secret manager through
Kubernetes Secrets or an approved external-secrets/CSI integration. Never render secret
values into Helm values files, ConfigMaps, build arguments, image layers, CI logs, or
checked-in manifests. Kubernetes Secret encryption at rest and namespace-level access
controls are required.

## Runtime variables

| Variable | Services | Requirement and handling |
|---|---|---|
| `IRIS_ENV` | All services, seed commands | Set explicitly (`development`, `test`, `staging`, `production`); only `development` and `test` permit seed operations and the test sign-in. Any other value counts as unknown |
| `IRIS_TEST_SIGNIN` | All services | Obsolete and ignored: it has no effect, and a service logs a warning when it is set. Remove it from every environment file and chart value (CI rejects committed `infra/environments/` files that still set it). The test sign-in it used to switch on is replaced by web sign-in and `IRIS_MFA_OPTIONAL` |
| `IRIS_MFA_OPTIONAL` | Identity, Studio, Commerce, Notifications | `true` (any case) makes the second factor optional for development and test only; default off. It takes effect only when `IRIS_ENV` is `development` or `test`. With `IRIS_ENV` `staging` or `production`, every service refuses to start and every chart refuses to render when it is `true` (`iris.mfaOptionalGuard`). CI rejects it in staging or production overlays (`scripts/check-mfa-optional-config.py`) |
| `IRIS_WEB_ORIGIN` | Identity | The exact web origin (for example `https://localhost:30856`). It is used to build the web sign-in redirect URI (`<origin>/api/v1/auth/callback`) |
| `IRIS_SECURITY_HARNESS` | Identity (security test harness only) | `true` only in the disposable Identity started by the security-parity test harness, with `IRIS_ENV=test`; allows `identity.seed harness-account` |
| `IDENTITY_DATABASE_URL` | Identity | Required; use `postgresql+asyncpg` and a service-scoped database credential |
| `STUDIO_DATABASE_URL` | Studio | Required; use `postgresql+asyncpg` and a service-scoped database credential |
| `COMMERCE_DATABASE_URL` | Commerce | Required; use `postgresql+asyncpg` and a service-scoped database credential |
| `COMMERCE_VOUCHER_CODE_KEY` | Commerce (service and `alembic upgrade head`) | Required, secret, no default; deliver it through the chart's `voucherCode` value (key `voucher-code-key` of `commerce-secrets`), never `config`. Base64 of at least 32 random bytes (`openssl rand -base64 32`). It protects voucher codes at rest: AES-256-GCM encryption (`code_ciphertext`) and the HMAC-SHA256 lookup digest are derived from it. The service refuses to start without it, and the migration `0011_voucher_code_encryption` needs it when voucher rows exist. Losing or changing it makes stored voucher codes unreadable and voucher search fail; rotation is not implemented yet (the key id in the ciphertext is the hook). Back it up together with the database credentials |
| `COMMERCE_BACKFILL_TIMEZONE` | Commerce migrations | IANA time zone in force at the studio when migration `0004_finance_vat` runs (default `Europe/Paris`). Existing payments and refunds are stamped with it so reports place them on the right local date. Set it before upgrading if the studio is elsewhere. Also the interim zone for new transactions until commerce reads it from studio |
| `NOTIFICATIONS_DATABASE_URL` | Notifications | Required; use `postgresql+asyncpg` and a service-scoped database credential |
| `OIDC_ISSUER` | Identity | Required before enabling sign-in; exact trusted HTTPS issuer URL |
| `OIDC_JWKS_URL` | Identity | Required before enabling sign-in; trusted HTTPS signing-key URL |
| `OIDC_API_AUDIENCE` | Identity | Required; audience for Iris API access tokens |
| `OIDC_WEB_CLIENT_ID` | Identity | Required; browser OIDC client ID used for ID-token audience checks |
| `OIDC_WEB_CLIENT_SECRET` | Identity | Web sign-in: secret of the `iris-web` client for the authorization-code token exchange. Required when web sign-in is enabled (the service refuses to start without it), never logged. Deliver it as a `secretEnv` entry (Secret `iris-identity-oidc`, key `client-secret`; example commented in `infra/helm/identity/values.yaml`), never in `config` |
| `OIDC_INTERNAL_BASE_URL` | Identity | Optional base URL for OIDC discovery and token calls from inside the cluster (for example `http://keycloak:8080`), so they skip the public ingress. Empty by default: calls use `OIDC_ISSUER`. Set in the chart's `config` (`OIDC_INTERNAL_BASE_URL` in `infra/helm/identity/values.yaml`) |
| `OIDC_ALLOWED_ALGORITHMS` | Identity | Optional; allowlist currently accepts only `RS256` and `ES256` |
| `WORKLOAD_OIDC_ISSUER` | Notifications | Required to accept internal events; trusted HTTPS issuer for service JWTs |
| `WORKLOAD_OIDC_JWKS_URL` | Notifications | Required with the workload issuer; trusted HTTPS signing-key URL |
| `WORKLOAD_OIDC_AUDIENCE` | Notifications | Required with the workload issuer; dedicated internal-event audience |
| `WORKLOAD_OIDC_ALLOWED_ALGORITHMS` | Notifications | Optional; allowlist currently accepts only `RS256` and `ES256` |
| `IRIS_STUDIO_ID` | Identity, Studio, Commerce, Notifications | Required; the single studio's UUID used as the authorization scope |
| `IDENTITY_INTERNAL_URL`, `IDENTITY_INTERNAL_AUDIENCE` | Studio, Commerce, Notifications | Required for authenticated user requests; HTTPS origin and workload audience of Identity's internal API. Requests fail closed with 503 when unset |
| `STUDIO_INTERNAL_URL`, `STUDIO_INTERNAL_AUDIENCE` | Commerce, Identity, Notifications | Notifications: reads the English on/off setting (`GET /internal/v1/studio/language-settings`, workload scope `studio.language_settings.read`), cached for 60 seconds; when unset or unanswered with no unexpired answer, mail is sent in French, a warning is logged, and `notifications_studio_settings_unavailable_total` increases. Commerce: required for booking checkout, pass application, and settlement. Identity: personal-data export and erase (`studio.personal_data.read/erase`) and teacher offboarding |
| `COMMERCE_INTERNAL_URL`, `COMMERCE_INTERNAL_AUDIENCE` | Studio worker, Notifications, Identity | Identity: personal-data export and erase (`commerce.personal_data.read/erase`); unset fails the export with 503 and leaves deletions retrying. Studio: required to deliver refund/pass-restore requests and the currency-lock check. Notifications: reads a refund (`commerce.refund.read`) before sending the refund email; unset means no refund email is sent |
| `NOTIFICATIONS_INTERNAL_URL`, `NOTIFICATIONS_INTERNAL_AUDIENCE` | Studio, Commerce workers, Identity | Required to deliver outbox events; Identity also uses it for the personal-data export and erase (`notifications.personal_data.read/erase`) |
| `WORKLOAD_TOKEN_URL`, `WORKLOAD_CLIENT_ID`, `WORKLOAD_CLIENT_SECRET` | Studio, Commerce, Notifications | OAuth 2.0 client-credentials endpoint for operation-scoped workload tokens; the secret comes from the secret manager |
| `KEYCLOAK_ADMIN_BASE_URL`, `KEYCLOAK_ADMIN_REALM`, `KEYCLOAK_ADMIN_CLIENT_ID`, `KEYCLOAK_ADMIN_CLIENT_SECRET` | Identity | Email change: base URL and realm of the Keycloak admin API, and the `iris-identity-admin` service-account client; the secret is a `secretEnv` entry (Helm example in `infra/helm/identity/values.yaml`), copied from the realm. Empty by default: an email change then answers `503` `profile.email_change_unavailable`. The maintainers' test-cluster deployment sets them only on request |
| `GEOCODER_BASE_URL`, `GEOCODER_CONTACT` | Studio | Address search (`GET /api/v1/admin/geocode`): Nominatim base URL (`https://nominatim.openstreetmap.org`) and the contact email or URL put in the `User-Agent`. Both empty by default: the search is disabled and answers `503` `geocode.unavailable`, and the dialog keeps manual latitude and longitude. The maintainers' test-cluster deployment sets them only on request, with a placeholder contact |
| `GEOCODER_MIN_INTERVAL_SECONDS` | Studio (API) | Minimum seconds between two geocoder calls of one pod, default 1. Helm: `geocoder.minIntervalSeconds` in `infra/helm/studio/values.yaml`, set to the replica count in `infra/environments/*.yaml` (staging 2, production 3) so the cluster stays within Nominatim's 1 request per second. Not read by the worker |
| `STUDIO_RESERVATION_MINUTES` | Studio | Optional; pending reservation and waitlist offer window, default 10 |
| `STUDIO_MEDIA_MAX_BYTES` | Studio (API) | Optional; largest accepted image upload in bytes, default 5242880 (5 MiB). Read on every upload. Helm: `media.maxUploadBytes` in `infra/helm/studio/values.yaml`, set per environment in `infra/environments/*.yaml`. The worker does not read it. The ingress must allow request bodies of at least this size plus about 64 KiB of form overhead; no ingress in this repo caps body size, but a cluster ingress that does (for example nginx `proxy-body-size`) must be raised to match |
| `PAYMENT_PROVIDER` | Commerce | `stripe` (the selected provider) or `sandbox` for local/test work; any other value fails startup. The sandbox refuses `IRIS_ENV=production` |
| `STRIPE_SECRET_KEY` | Commerce (`stripe`) | Runtime secret: a Stripe restricted key (`rk_…`) limited to Checkout Sessions (write), PaymentIntents (read), and Refunds (write). Test-mode keys outside production, live keys only with `IRIS_ENV=production`; startup fails otherwise |
| `STRIPE_WEBHOOK_SECRET` | Commerce (`stripe`) | Runtime secret: the signing secret (`whsec_…`) of this environment's webhook endpoint `https://<host>/api/v1/provider-webhooks/stripe`, subscribed to `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `refund.updated`, and `refund.failed` |
| `STRIPE_PRODUCT_NAME`, `STRIPE_API_BASE` | Commerce (`stripe`) | Optional: the line-item name shown on Stripe Checkout (default `Iris Yoga`) and an API base override for tests |
| `SANDBOX_PAYMENT_WEBHOOK_SECRET`, `SANDBOX_CHECKOUT_BASE_URL` | Commerce | Sandbox-only HMAC webhook secret (at least 32 characters) and hosted test checkout URL |
| `IRIS_WEB_BASE_URL` | Identity, Notifications | Public web origin used for invitation accept links and professor email roster links |
| `NOTIFICATIONS_TOKEN_ENCRYPTION_KEY` | Notifications | Required to register devices; Fernet key from the secret manager encrypting push tokens at rest |
| `REDIS_URL` | Notifications | Optional; enables live-event fan-out across replicas. Without it, run one notifications replica. When set it must be `redis://<user>:<password>@host:port/db` (the service refuses to start otherwise) and come from a Secret through chart `secretEnv`, never `config` |
| `NOTIFICATIONS_PROCESSOR` | Notifications | Optional; `on` (default) runs inbox processing and delivery in the API process |
| `IRIS_CA_BUNDLE` | All services | Optional PEM file trusted, in addition to system roots, for internal service calls and OIDC key fetching (set by the charts' `caBundle.configMap`) |
| `EXPO_PUBLIC_API_BASE_URL` | Web/native client (build time) | Public API origin inlined into the bundle. Optional for web: the web app defaults to its own origin, where the ingress serves `/api/v1`. Required for native builds. Never put secrets in `EXPO_PUBLIC_*` |
| `IRIS_PUBLIC_STUDIO_NAME`, `IRIS_PUBLIC_TAGLINE`, `IRIS_PUBLIC_SHARE_IMAGE` | Web image | Non-secret, set through the web chart's `config`. At container start `apps/client/docker/inject-og.sh` writes Open Graph `og:title`, `og:description`, and `og:image` into the served `index.html` (HTML-escaped; empty tagline and image are omitted; name defaults to `Iris`). Link previews are studio-level for every page by design: chat and social apps do not run JavaScript, so a shared class or news link shows the studio name, tagline, and image. Each page still sets its own title and description at runtime for browsers and search engines that render JavaScript |
| `IRIS_STUDIO_URL` (web chart value `studioUrl`) | Web image | Base URL of the Studio service that the web nginx calls for the boot fragment (`GET /api/v1/appearance/boot-fragment`), included server-side into `index.html` so the first frame carries the published colours and studio name. Rendered at container start into `/tmp/iris-nginx/studio-upstream.conf` by the nginx image's envsubst hook (only this variable and `NGINX_LOCAL_RESOLVERS`). Calls time out after 1 s and fall back to an empty include. The web pod must be allowed to reach Studio on this URL. Set per environment with `--set studioUrl=...` |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | All services | Required for exported production traces; use an approved TLS OTLP endpoint |
| `FORWARDED_ALLOW_IPS` | Identity, Commerce | Helm `forwardedAllowIps`; IPs/CIDRs of the ingress allowed to set `X-Forwarded-For`. Must cover the ingress pod network in every cluster, or all clients share one address and the per-address attempt limit (30 failures per 15 minutes) blocks everyone at once |
| `IRIS_ATTEMPT_SALT` | Identity, Commerce | Optional secret salt for hashing client addresses in the failed-attempt tables; set a per-environment value through `secretEnv` |
| `LOG_LEVEL` | All services | Optional; valid Python logging level; JSON logs omit log arguments and exception text |
| `POSTGRES_PASSWORD` | Local Compose only | Local-only PostgreSQL initialization value; do not use in staging or production |

Internal service URLs (`*_INTERNAL_URL`) must be HTTPS origins. Charts serve HTTPS inside
the pod when `tls.secretName` names a Secret with `tls.crt`/`tls.key` (for example from
cert-manager), and trust a private CA through `caBundle.configMap` (key `ca.crt`).
Internal operations are served at the service root (`/internal/v1/...`), never under the
public `/api/v1` prefix, so the ingress must not route `/internal`.

Each Helm chart reads its database URL from the service-specific key in the named
`database.existingSecret`. Configure the OTLP endpoint through a non-secret Helm value.
Provider-specific credentials are intentionally absent until the provider decisions are
approved and documented.
The notifications event endpoint fails closed with `503` until all three workload OIDC
trust settings are configured. The accepted service token must identify `identity`,
`studio`, or `commerce`, have a lifetime of at most five minutes, and carry the
`notifications.events.accept` operation scope. Identity also calls
`/internal/v1/invitation-emails` with the `notifications.invitation_email.send` scope to
email professor invitation links, and `/internal/v1/account-emails` with the
`notifications.account_email.send` scope to send the email-change confirmation link and the
notice to the old address; Notifications accepts both scopes from Identity only.
Studio accepts
`studio.teachers.read` (list a professor's booked future classes) and
`studio.teachers.offboard` (cancel their unbooked future classes on revocation) from Identity
only. Commerce accepts `commerce.refund.read` (`GET /internal/v1/commerce/refunds/{refundId}`)
from Notifications only; the network policy in `infra/helm/policies` admits Notifications to
Commerce for it. Studio accepts `studio.language_settings.read`
(`GET /internal/v1/studio/language-settings`) from Notifications only, and the network policy
admits Notifications to Studio for it. These scopes are granted by the workload issuer, not
by the repository: the operator grants each client exactly the scopes listed here. Do
not use the user sign-in issuer unless it is explicitly approved for workload identities.

Studio and Commerce each run a second process, `python -m studio.worker` /
`python -m commerce.worker`, that expires overdue reservations, retries settlements and
refunds, and delivers outbox events. Run exactly the worker image built for the API.

### Scheduled jobs

| Job | Chart and values | Schedule | What it does |
|---|---|---|---|
| Identity account deletion (`python -m identity.jobs.account_deletion`) | `infra/helm/identity`, `accountDeletion.enabled` / `accountDeletion.schedule` | `*/5 * * * *` | Advances student account deletions: calls commerce, studio, and notifications `personal_data.erase` in order with backoff, then removes the profile. Needs the main deployment's `WORKLOAD_*` and `*_INTERNAL_URL`/`*_INTERNAL_AUDIENCE` settings |
| Commerce retention purge (`python -m commerce.jobs.retention_purge`) | `infra/helm/commerce`, `retentionPurge.enabled` / `retentionPurge.schedule` | `30 3 * * *` | Deletes payer snapshots whose `retain_until` has passed; logs only the count |
| Identity audit retention | `infra/helm/identity`, `auditRetention` | `17 3 * * *` | Existing job, listed for completeness |

Both CronJobs use `concurrencyPolicy: Forbid` and `backoffLimit: 2`. Studio never purges uploaded images automatically: unreferenced assets are kept.

### Personal-data operations

Identity is the only caller of these internal operations (workload token scope = operation
name, `/internal/v1/...`): `studio.personal_data.read` / `.erase`,
`commerce.personal_data.read` / `.erase`, and `notifications.personal_data.read` / `.erase`.
`read` feeds the data export (`GET /api/v1/me/data-export`); `erase` is called by the
account-deletion job. Identity reaches studio, commerce, and notifications through
`STUDIO_INTERNAL_URL`, `COMMERCE_INTERNAL_URL` (its `commerce_client`, with
`COMMERCE_INTERNAL_AUDIENCE`), and `NOTIFICATIONS_INTERNAL_URL`, plus their audiences. When a
URL is unset, the export fails with 503 and deletions keep retrying.

For local setup, see [Compose instructions](../../infra/compose/README.md). Before
deploying, provide and verify a secret for each service database, apply migrations through
the release/migration process, and confirm `/health/ready` succeeds before directing
traffic. Readiness fails closed when the database is missing or unavailable.

## Planning

The admin planning rework (locations, weekly class series, conflict warnings) adds **no
configuration, secrets, or environment variables**. Series dates are generated in the studio
time zone already stored in the studio settings, and the 2–52 class limit and the 12-hour
maximum class length are product rules, not settings. The new tables come with migration
`0008_planning_series_locations`, run by the existing migration job. The new public paths
(`/api/v1/class-series`, `/api/v1/locations`, `/api/v1/admin/locations`,
`/api/v1/admin/classes/conflicts`) reach Studio through the catch-all ingress rule below.

For a performance check of a busy week, `python -m studio.demo_seed --teacher-id <uuid>
--planning-week 100` adds 100 classes next week (development and test only).

## Public path ownership (ingress)

Every cluster's ingress must route these public `/api/v1` prefixes to their owning service
(the maintainers' test-cluster ingress is checked against this table).
`/internal` is never routed. Rules are matched most specific first:

| Priority | Match | Service |
|---|---|---|
| 1000 | `GET` exactly `/api/v1/teachers` (public teacher profiles) | Studio |
| 1000 | `/api/v1/me/teaching/…` (teacher's current class) | Studio |
| 1000 | `/api/v1/bookings/{id}/apply-pass` | Commerce |
| 500 | `/api/v1/me` and `/api/v1/me/…`, `/api/v1/auth`, `/api/v1/public/teachers`, `/api/v1/teacher-invitations`, `/api/v1/teachers`, `/api/v1/teacher-revocations`, `/api/v1/email-change`, `/api/v1/security`, `/api/v1/agreement`, `/api/v1/admin/agreement`, `/api/v1/admin/attention/identity` | Identity |
| 500 | `/api/v1/checkouts`, `/api/v1/payments`, `/api/v1/passes`, `/api/v1/pass-offers`, `/api/v1/admin/pass-offers`, `/api/v1/admin/pass-offer-status`, `/api/v1/vouchers`, `/api/v1/admin/voucher-status`, `/api/v1/provider-webhooks`, `/api/v1/admin/finance`, `/api/v1/admin/vat-setting`, `/api/v1/admin/refunds`, `/api/v1/admin/payments`, `/api/v1/admin/attention/commerce` | Commerce |
| 500 | `/api/v1/realtime-tickets`, `/api/v1/devices`, `/api/v1/notification-preferences`, `/api/v1/events` | Notifications |
| 100 | Every other `/api/v1/` path, including `/api/v1/admin/attention/studio`, `/api/v1/media`, `/api/v1/presentation`, and `/api/v1/class-levels` | Studio |
| 1 | Everything else | Web app |

Match `/api/v1/me` exactly or with a trailing slash: a bare prefix also captures
`/api/v1/media`, which belongs to studio.
