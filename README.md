# Iris

[![CI](https://github.com/HSoulat/Iris/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/HSoulat/Iris/actions/workflows/ci.yml)
[![OpenSSF Scorecard](https://github.com/HSoulat/Iris/actions/workflows/scorecard.yml/badge.svg?branch=main)](https://github.com/HSoulat/Iris/actions/workflows/scorecard.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)

Iris is a yoga studio app. Students browse the schedule, book classes, pay or use passes, and
get notifications; teachers and the studio owner plan classes, track attendance, and manage
the studio's website, news, and offers.

It is one Expo client (web and Android; iOS is on standby) over four FastAPI services, each
shipped as a Docker image and deployed to Kubernetes with Helm.

## About this repository

This repository is a read-only export of each Iris release. Development happens in a private
repository, and every release tag is published here as a single commit. Pull requests are
welcome and are reviewed here, but they are not merged on this repository: a maintainer
re-applies accepted changes in the private repository and credits you as a co-author in the
release that ships them. Your change therefore appears here with the next release, not
when the pull request is accepted.

To report a bug or suggest a change, open an issue. For a new feature, open an issue before
you write code. Report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).

## Architecture

| Service | Owns |
|---|---|
| `identity` | users, roles, sessions, invitations, offboarding, security audit |
| `studio` | studio settings and website appearance, pages, news, classes, bookings, waitlist, attendance |
| `commerce` | checkouts, payments, refunds, pass offers, student passes, vouchers |
| `notifications` | inbox, email/push deliveries, device registrations, preferences, realtime |

- Each service owns its PostgreSQL database and Alembic migrations. Services never read each
  other's tables.
- Cross-service calls use versioned REST: `/api/v1` (public) and `/internal/v1` (internal,
  with short-lived workload tokens).
- Events are change hints only, written through a transactional outbox.
- Users sign in with OIDC (Keycloak). Each service enforces a shared deny-by-default policy
  on the resources it owns.

Read [docs/architecture/overview.md](docs/architecture/overview.md) before changing service
boundaries, auth, booking, or events.

## Repository layout

```text
apps/client/            Expo SDK 57 + expo-router, React Native 0.86, react-native-web,
                        Uniwind/Tailwind 4, i18next (fr + en)
packages/api-client/    @iris/api-client, the typed TS client used by the app
packages/*-python/      shared Python libraries: security (authz policy), events (outbox),
                        observability (logging, metrics, tracing)
services/<name>/        identity | studio | commerce | notifications (FastAPI, SQLAlchemy, Alembic)
infra/helm/             one chart per service, plus web, keycloak, postgres, and network policies
infra/environments/     per-environment values (development, staging, production)
infra/compose/          local PostgreSQL and Redis
scripts/                contract, deployment, and configuration checks
docs/                   architecture and operations docs
```

## Getting started

Requirements: Node ≥ 20.19 with pnpm 10, Python 3.12 with [uv](https://docs.astral.sh/uv/),
and Docker.

```sh
# JS dependencies
pnpm install --frozen-lockfile

# Local PostgreSQL and Redis (throwaway password, development only)
export POSTGRES_PASSWORD='local-development-only'
docker compose -f infra/compose/compose.yaml up -d postgres redis

# A service (repeat per service; configuration comes from the environment, see .env.example)
uv run --project services/studio uvicorn studio.main:app --reload --port 8000

# The web client
export EXPO_PUBLIC_API_BASE_URL=http://localhost:8000
pnpm --filter @iris/client start:web
```

Copy [.env.example](.env.example) for the variable names. Keep credentials out of the file
and inject them from a local secret store. Every variable is described in
[docs/operations/configuration.md](docs/operations/configuration.md). For the
development accounts and signing in, see
[docs/development/getting-started.md](docs/development/getting-started.md).

## Checks

Run from the repository root:

```sh
pnpm lint                  # eslint + ruff
pnpm typecheck             # client tsc
pnpm test                  # Python services (SQLite), client Jest, api-client
pnpm contracts:check       # OpenAPI contract validation
pnpm format                # prettier

uv run --project services/studio pytest services/studio/tests   # one service
pnpm --filter @iris/client test:e2e:web                          # Playwright (web)

scripts/validate-deployment.sh charts        # helm lint/template for every chart and env
python3 scripts/check-mfa-optional-config.py  # optional MFA must stay off in staging/prod
```

CI ([ci.yml](.github/workflows/ci.yml)) runs on pull requests that touch more than docs:
lint, typecheck, tests, contract validation, dependency audits, a secret scan, a workflow lint
(actionlint, zizmor), the image builds, every Helm chart, and Playwright (desktop Chromium, both
themes) plus Lighthouse against the web image. PRs into `main` also scan the images with Trivy
and run the PostgreSQL list-performance tests. A weekly OpenSSF Scorecard run
([scorecard.yml](.github/workflows/scorecard.yml)) tracks the repository's supply-chain posture.

## Deployment

Each service has an image and a chart under `infra/helm/<service>`. Studio and Commerce also
run a worker from the same image. Migrations run before new pods take traffic. Secrets come
from the cluster's secret manager, never from this repository.

- [Deployment](docs/operations/deployment.md): release checks and order
- [Configuration](docs/operations/configuration.md): environment variables per service
- [Identity provider](docs/operations/identity-provider.md): Keycloak setup

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) first: it explains how contributions are reviewed and
credited, and the Contributor License Agreement you accept by opening a pull request.

Every behavior change comes with tests, dependencies are pinned, security is deny-by-default,
and docs are updated along with the behavior. Keep the client, services, and
[contracts](contracts/openapi.yaml) in sync. Error responses carry a stable `code`, and all
user-facing text is translated into French and English.

Branches, commit messages, and versions follow Gitflow, Conventional Commits, and Semantic
Versioning, as described in [CONTRIBUTING.md](CONTRIBUTING.md#commits-and-versions).

## Security

Report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md). Accepted risks
are tracked privately.

## License

Copyright © 2026 Horten Soulat.

Iris is free software under the [GNU Affero General Public License v3.0 only](LICENSE)
(`AGPL-3.0-only`). You may use, modify, and redistribute it under those terms. If you run a
modified version for users over a network, you must offer them its complete source code
under the same license.

Commercial licenses without the AGPL-3.0 obligations are available on request; see
[CONTRIBUTING.md](CONTRIBUTING.md#commercial-licensing).
