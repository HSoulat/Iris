# Environment layout

Create separate Kubernetes namespaces and cloud projects/accounts for `development`,
`test`, `staging`, and `production`. Do not share databases, OIDC clients/audiences,
payment sandboxes, signing keys, notification credentials, or secret-manager permissions
between environments.

Each environment owns:

- One PostgreSQL database per microservice, with a distinct least-privilege database user.
- Its own Redis instance for development/test and any later environment that enables
  ephemeral messaging; durable business state stays in the owning service's PostgreSQL
  database.
- Environment-specific OIDC issuer/client configuration and audience.
- An approved OTLP trace endpoint and metrics scrape policy.
- Namespace-scoped secret injection and service-specific database Secrets.

The Helm charts expect an existing Secret named by
`database.existingSecret` (default names are service-specific), with key `database-url`.
Commerce also reads `COMMERCE_VOUCHER_CODE_KEY` from key `voucher-code-key` of
`voucherCode.existingSecret` (default `commerce-secrets`; `openssl rand -base64 32`).
Provision that Secret through an external secret manager; do not add Secret manifests
containing values to this directory. Override the default names for each namespace as
needed. Apply each service's Alembic migrations before enabling its readiness-gated
Deployment.

Seed commands are guarded by `IRIS_ENV` and accept only `development` or `test`. Never
set either value in staging or production workloads. See
[runtime configuration](../../docs/operations/configuration.md) for required variables
and secret handling.
