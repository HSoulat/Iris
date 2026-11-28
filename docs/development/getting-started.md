# Getting started


> **Development only.** The accounts and credentials below are published on purpose and work
> only in the development and test Keycloak realms, which hold synthetic data. Their addresses
> use the `.test` domain, which cannot reach real people. The seed command refuses to run in any
> other environment. Never use them,
> or create accounts like them, in staging or production.

This guide gets you from a clean checkout to a signed-in Iris web or Android session with
four ready-made accounts.

## Prerequisites

- Node >= 20.19 with pnpm 10, Python 3.12 with [uv](https://docs.astral.sh/uv/), and Docker
  (see the [README](../../README.md#getting-started)).
- A Keycloak with the `iris-development` realm imported
  ([identity-provider.md](../operations/identity-provider.md)), including the `iris-web` and
  `iris-identity-admin` clients.
- Optional: an authenticator app (any TOTP app) for the second factor.

## Route A: local services (compose)

1. Start PostgreSQL and Redis as described in
   [infra/compose/README.md](../../infra/compose/README.md).
2. Run the services and the web client as in the README, with identity configured for your
   Keycloak (`OIDC_*` settings in [configuration.md](../operations/configuration.md)).
3. Seed the accounts (see [Seeding](#seeding)).

## Route B: a Kubernetes cluster

On a development or test cluster, install the charts in `infra/helm/` with development
values, deploy the services with web sign-in through the Keycloak chart, set the staff second
factor to optional, and seed the studio and the four accounts as in [Seeding](#seeding).

Identity needs two client secrets: `OIDC_WEB_CLIENT_SECRET` and `KEYCLOAK_ADMIN_CLIENT_SECRET`.
Read the `iris-web` secret in the Keycloak admin console (Clients, `iris-web`, Credentials)
and the `iris-identity-admin` secret the same way. Sign in to the console with the
`keycloak-bootstrap-admin` Secret in the `keycloak` namespace.

Keycloak imports the chart's realm only when the realm does not exist yet. A realm created
with an older version of the chart lacks the skip option's label (it shows
`allow-access-authenticator-display-name`): in the admin console, under Realm settings,
Localization, turn on internationalization with English and French, then add the two
`allow-access-authenticator-*` texts per language from `infra/helm/keycloak/files/realm.json`.

## Seeding

Run it once per environment:

```sh
IRIS_ENV=development \
IDENTITY_DATABASE_URL=<database url> \
KEYCLOAK_ADMIN_BASE_URL=<keycloak base url> \
KEYCLOAK_ADMIN_REALM=iris-development \
KEYCLOAK_SEED_ADMIN_USERNAME=<realm admin> \
KEYCLOAK_SEED_ADMIN_PASSWORD=<its password> \
  python -m identity.seed dev-accounts --studio-id <studio uuid>
```

`IRIS_ENV` must be `development` or `test`, and the realm name must not contain `staging` or
`production`. Seeding is idempotent: running it again restores passwords, second-factor
secrets, and recovery codes. If the first sign-in right after seeding fails once, retry.

## Accounts

| Email | Password | Role | Second factor |
|---|---|---|---|
| `owner@dev.iris.test` | `Iris-Owner-Dev-2026!` | owner | yes |
| `professor@dev.iris.test` | `Iris-Professor-Dev-2026!` | professor | yes |
| `student1@dev.iris.test` | `Iris-Student1-Dev-2026!` | student | no |
| `student2@dev.iris.test` | `Iris-Student2-Dev-2026!` | student | no |

Owner and professor accounts require a second factor; students sign in with the password only.

## Second factor

Staff accounts ask for a one-time code after the password.

- **Skip it:** choose "Try another way", then skip. This works in development because the
  staff second factor is optional there.
- **Use an authenticator app:** add the account with the Base32 secret below, or open the
  `otpauth://` URI (SHA1, 6 digits, 30 seconds), then enter the current code.
- **Use a recovery code:** enter one of the codes below. Each works once; re-seeding restores
  them.

### owner@dev.iris.test

- Base32 secret: `JFZGS42EMV3E653OMVZE65DQGI3A`
- URI: `otpauth://totp/Iris%20%28development%29%3Aowner%40dev.iris.test?secret=JFZGS42EMV3E653OMVZE65DQGI3A&issuer=Iris%20%28development%29&algorithm=SHA1&digits=6&period=30`

Recovery codes:

- `K7QM-2XWD-9PLA`
- `R4TZ-8NCV-3HJE`
- `B6YF-5GSU-7KMD`
- `W3XA-9QPL-2RNT`
- `H8CJ-4VZE-6SYB`
- `M2DK-7FTG-5WQA`
- `P9LN-3BXH-8CRU`
- `E5VS-6JYM-4ZKD`
- `T7GA-2WFQ-9NPC`
- `Y4HB-8MXL-3VRJ`
- `A6ZU-5KDE-7TSG`
- `N3FC-9PQW-2LYH`

### professor@dev.iris.test

- Base32 secret: `JFZGS42EMV3FA4TPMZSXG43POJHXI4BSGY`
- URI: `otpauth://totp/Iris%20%28development%29%3Aprofessor%40dev.iris.test?secret=JFZGS42EMV3FA4TPMZSXG43POJHXI4BSGY&issuer=Iris%20%28development%29&algorithm=SHA1&digits=6&period=30`

Recovery codes:

- `C8RW-3MHZ-6KQD`
- `J5NX-9TLA-2VYF`
- `S2PE-7BGU-4DCM`
- `F9KQ-6YWH-3XRN`
- `V4DL-2ZAJ-8SPT`
- `G7UB-5NCE-9MWK`
- `Q3XY-8HFR-6LDA`
- `Z6TM-4JKV-2BGS`
- `D8AP-7QNC-5YUE`
- `L2WH-9XSF-3RTB`
- `U5JG-6CMD-8KZQ`
- `X9EV-3PYL-7NAH`

## Signing in

- **Web:** open the web app, choose "Sign in", and enter an email and password on the Keycloak
  page. Then skip or complete the second factor.
- **Android:** run a development build with the `EXPO_PUBLIC_OIDC_*` settings from
  [identity-provider.md](../operations/identity-provider.md). The app opens the same Keycloak
  page in the system browser and returns to the app after sign-in.

<!-- backport rehearsal -->
