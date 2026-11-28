# Security Policy

Iris is a yoga studio app: an Expo client (web, Android; iOS on standby) over four FastAPI
services (identity, studio, commerce, notifications), each shipped as a Docker image and
deployed with a Helm chart to Kubernetes. This file says how to report a vulnerability, how
the system is secured, and where the latest scan results stand.

## Supported versions

Iris has not had a release yet. Only `main` gets security fixes.

| Version | Supported |
|---|---|
| `main` | Yes |
| Anything else (branches, test image tags) | No |

## Reporting a vulnerability

Please don't open a public issue. Report privately through GitHub:
**Security → Report a vulnerability** on
[HSoulat/Iris](https://github.com/HSoulat/Iris/security/advisories/new).

Include the affected component (service, client, chart), steps to reproduce, and the impact
you expect. We aim to:

- acknowledge the report within 3 working days,
- give a first assessment (accepted or declined, with a severity) within 10 working days,
- keep you updated at least every 2 weeks until the fix ships, and credit you in the advisory
  unless you'd rather we didn't.

If we decline a report, we explain why. If we accept a finding without fixing it, it gets an
entry in our private register of accepted risks.

The optional staff second factor (`IRIS_MFA_OPTIONAL`, `realm.staffSecondFactor: optional`) is a
development-only setting. If staff can sign in without a second factor in staging or
production, that **is** a vulnerability, so please report it.

## Security design

Details live in the [architecture overview](docs/architecture/overview.md) and the
[RBAC contract](contracts/rbac.md).

- **Authentication**: OIDC bearer tokens (native apps) or the `__Host-iris_session` cookie
  plus an `X-CSRF-Token` header (web). Services verify bearer signatures locally and then
  ask Identity for the subject's active roles and MFA time. If Identity can't answer, the
  request fails with `503` (fail closed).
- **Authorization**: deny by default, least privilege, enforced by the service that owns the
  resource, with the shared policy in
  [`iris_security/authorization.py`](packages/security-python/src/iris_security/authorization.py)
  (student self-ownership, professor assignment, owner studio scope). Owner and professor
  roles need recent MFA and are only granted inside a 15-minute privileged idle window.
- **Service-to-service calls**: `/internal/v1` routes, served over TLS outside the public
  ingress prefix. They take short-lived OAuth client-credentials workload tokens scoped to
  a single operation, and each route lists its allowed callers.
- **Network**: a default-deny ingress `NetworkPolicy`, with allow rules only for the ingress
  controller and the documented internal callers
  ([policies chart](infra/helm/policies/templates/network-policy.yaml)). Workers expose no
  ports.
- **Containers**: non-root users (UID 10001 for services, 101 for web), read-only root
  filesystem, `allowPrivilegeEscalation: false`, and all capabilities dropped.
- **Secrets**: never in source or images. They come from Kubernetes Secrets per environment
  ([configuration](docs/operations/configuration.md)). Stripe uses a restricted key, and
  live keys are refused outside production.
- **Data and logs**: each service owns its own database. Events carry change hints only,
  through a transactional outbox. Logs are structured and never contain credentials or
  unneeded personal data. Identity keeps a security audit log.
- **Optional-MFA guard**: services refuse to start, and charts refuse to render
  (`iris.mfaOptionalGuard`), with `IRIS_MFA_OPTIONAL` set outside `development`/`test`.
  [`scripts/check-mfa-optional-config.py`](scripts/check-mfa-optional-config.py) blocks it in
  CI for the staging and production overlays, and fails if a committed env file still sets
  `IRIS_TEST_SIGNIN`.

## Automated checks

| Check | Tool | Where | When |
|---|---|---|---|
| Python runtime dependencies | pip-audit 2.10.1 | `ci.yml` → `dependency-and-secret-scans.yml` | Every PR |
| Python static analysis | bandit 1.9.4 (`-ll`) | `ci.yml` → `dependency-and-secret-scans.yml` | Every PR |
| JS production dependencies | `pnpm audit --prod --audit-level high` | `ci.yml` → `dependency-and-secret-scans.yml` | Every PR |
| Committed secrets (full history) | gitleaks v8.24.3 | `ci.yml` → `dependency-and-secret-scans.yml` | Every PR |
| Container images (fixable HIGH/CRITICAL, OS and library) | Trivy 0.70.0 (trivy-action v0.36.0, pinned by commit) | `ci.yml` → `images` | PRs into `main` (release and hotfix); weekly report for `develop` |
| Workflow files (injection, permissions, unpinned actions) | actionlint 1.7.12, zizmor 1.31.1 | `ci.yml` → `dependency-and-secret-scans.yml` | Every PR |
| Repository supply-chain posture | OpenSSF Scorecard (job summary; not published) | `scorecard.yml` | Weekly, branch-protection changes |
| Optional MFA blocked in staging/prod | `check-mfa-optional-config.py`, `helm template` | `ci.yml` | Every PR |
| Weekly report: all of the above plus Trivy on the `web` image, written to [Latest scan results](#latest-scan-results) through a PR | Private workflow | Private repository | Weekly (Monday 05:00 UTC) and on demand |

The weekly report scans the `develop` branch and opens or updates a pull request from the
`automation/security-report` branch into `develop` (Gitflow: the refreshed section reaches
`main` with the next release). It needs the repository setting **Settings → Actions → General → "Allow GitHub
Actions to create and approve pull requests"**; without it the PR step fails.

A finding may be suppressed (`--ignore-vuln`, `# nosec`, `pnpm.auditConfig.ignoreGhsas`,
`.gitleaksignore`) only if it has a matching entry in
the private register of accepted risks, with an owner and a review date.

Renovate (through the Mend Renovate GitHub App) opens update PRs against `develop`
for GitHub Actions, Docker images, uv and pnpm dependencies, and the tool pins in workflows, grouped
weekly, with a Dependency Dashboard issue. It also opens security PRs from Dependabot alerts and
OSV advisories.

**Known gaps (2026-10-19)**:

- **CI isn't running.** Every `CI` and `Code checks` run on GitHub, on `main` and on PRs,
  has ended in `startup_failure` since at least 2026-10-17 (CI run 8). No job starts, so
  none of the checks in the table above have run on GitHub. Until that's fixed, the only
  scan results are the local ones below.

## Latest scan results

<!-- security-report:start -->

_Generated by the weekly security report on 2026-11-02 for commit `3f3b9cd`. Don't edit this section by hand._

### Container images: Trivy

Scanned with the CI settings (`--ignore-unfixed --pkg-types os,library --severity CRITICAL,HIGH`), built from the commit above. Every finding listed has a fix available.

| Image | Fixable HIGH | Fixable CRITICAL | Result |
|---|---|---|---|
| `iris/commerce` | 0 | 0 | Clean |
| `iris/identity` | 0 | 0 | Clean |
| `iris/notifications` | 0 | 0 | Clean |
| `iris/studio` | 0 | 0 | Clean |
| `iris/web` | 2 | 1 | **Fails** |

**`iris/web`**: 3 findings.

| Package | Installed | Fixed in | CVEs |
|---|---|---|---|
| brotli-libs | 1.2.0-r1 | 1.2.1-r0 | **CVE-2026-111497 (CRITICAL)** |
| curl | 8.22.0-r0 | 8.23.0-r0 | CVE-2026-92392 |
| libcurl | 8.22.0-r0 | 8.23.0-r0 | CVE-2026-92392 |

### Dependencies and source

| Check | Result |
|---|---|
| pip-audit (runtime): `packages/security-python` | No known vulnerabilities |
| pip-audit (runtime): `services/commerce` | No known vulnerabilities |
| pip-audit (runtime): `services/identity` | No known vulnerabilities |
| pip-audit (runtime): `services/notifications` | No known vulnerabilities |
| pip-audit (runtime): `services/studio` | No known vulnerabilities |
| bandit (`-ll`): `packages/security-python` | No medium or high findings |
| bandit (`-ll`): `services/commerce` | No medium or high findings |
| bandit (`-ll`): `services/identity` | No medium or high findings |
| bandit (`-ll`): `services/notifications` | No medium or high findings |
| bandit (`-ll`): `services/studio` | No medium or high findings |
| `pnpm audit --prod` (high and critical) | **7 high or critical advisories** |
| gitleaks (full history) | No secrets found |

<!-- security-report:end -->

Accepted risks are tracked privately.
