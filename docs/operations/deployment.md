# Deploying Iris

Each service ships as one image and one Helm chart under `infra/helm/<service>`. Studio and
Commerce charts also run a worker Deployment from the same image; Identity runs a daily
audit-retention CronJob and an account-deletion CronJob every 5 minutes. Network policies live in `infra/helm/policies`.

## Before a release

1. Record any newly integrated provider in the maintainers' provider decision log. Production must not run the
   sandbox payment adapter; it refuses to start when `IRIS_ENV=production`.
2. Run the checks:

   ```sh
   scripts/validate-deployment.sh charts   # lint/render every chart x environment
   scripts/validate-deployment.sh images   # reproducible, non-root builds (needs Docker;
                                           # or build twice in your registry and compare
                                           # the digests)
   uv run --project services/identity python scripts/validate-contracts.py
   ```

3. Confirm the namespace Secrets exist in the secret manager (never in this repository):
   each service's `database.existingSecret` (`database-url` key) and, through `secretEnv`,
   `WORKLOAD_CLIENT_SECRET`, `SANDBOX_PAYMENT_WEBHOOK_SECRET` (non-production only), and
   `NOTIFICATIONS_TOKEN_ENCRYPTION_KEY` (a Fernet key), plus the `voucher-code-key` key of
   commerce's `commerce-secrets` (`COMMERCE_VOUCHER_CODE_KEY`, `openssl rand -base64 32`; back
   it up with the database credentials, because losing it makes stored voucher codes
   unreadable). Run `alembic upgrade head` for commerce with the same value in its environment.
   See
   [configuration](configuration.md) for every variable.
4. Build the web image (`apps/client/Dockerfile`) with
   `--build-arg EXPO_PUBLIC_IRIS_SOURCE_REVISION=vX.Y.Z`, the release tag, so the source link
   in the footer and About view opens the public source at that tag. Left unset, the link opens
   the default branch of the source repository.

## Release order

Migrations are forward-only per service and must run before the new pods take traffic.

1. Apply each service's migrations with the release image:
   `alembic upgrade head` (one job per service, using that service's database credential).
2. Install or upgrade the charts with the environment overlay:

   ```sh
   helm upgrade --install iris-identity infra/helm/identity \
     -f infra/environments/production.yaml -f <non-secret site values> --wait
   ```

   Order: identity → studio → commerce → notifications → policies. Readiness
   (`/health/ready`) fails closed until the database answers, so traffic shifts only to
   healthy pods.
3. Smoke-check: public `GET /api/v1/studio` and `/api/v1/classes`; an authenticated
   `GET /api/v1/me`; one WebSocket ticket and `ready` frame.

The API and worker pods carry `app.kubernetes.io/component: api|worker` labels. Deployment
selectors are immutable, so a cluster that already ran a pre-worker version of these charts
needs a one-time `helm uninstall` + reinstall of studio and commerce (data is unaffected).

## Rollback

1. `helm history <release>` to find the last good revision.
2. `scripts/validate-deployment.sh rollback <release>` (or `helm rollback <release> <rev> --wait`).
3. Database migrations are not rolled back automatically. Every migration in this release
   adds tables or columns only, so the previous image runs against the newer schema. If a
   future migration is not backward compatible, its pull request must say so and include
   a tested `alembic downgrade` step.

## Incident playbook

| Symptom | First check | Action |
|---|---|---|
| All authenticated requests return 503 | Identity health; `IDENTITY_INTERNAL_URL`; workload token endpoint | Restore Identity. Services fail closed by design; do not bypass the status check |
| Bookings stay `pending_payment` after payment | Commerce worker logs; `commerce_payments.settlement_status='pending'` | Restore Studio connectivity; the worker retries with the same idempotency keys |
| Refunds stuck `pending`/`failed` | `commerce_refunds.last_error_code`, provider status | Fix the provider issue; pending refunds retry with their stable keys. Failed ones are visible in the student's checkout read |
| Class cancellation `failed` | `studio_settlement_requests` with `status='failed'` | Investigate the 409 in Commerce, then reset the request to `pending` to retry (same key) |
| Live updates missing | Notifications processor logs, Redis reachability | Clients recover via REST on reconnect; restart notifications if the processor stalled |
| Outbox backlog grows | `*_outbox_events` with `delivered_at IS NULL` | Check notifications `/internal/v1/events` and workload tokens; dead-lettered rows need an operator replay |
| A professor must lose access now | Owner UI or `POST /teacher-revocations/{id}/start` | Sign-in and sessions are revoked immediately; resolve classes before completing |

Never log or paste request bodies from webhooks, tokens, voucher codes, or device tokens when
investigating.
