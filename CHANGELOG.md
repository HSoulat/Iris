# Changelog

All notable changes to Iris are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.2] - 2026-11-28

### Changed

- The published documentation no longer refers to private material: the changelog and the
  docs drop internal feature and task numbers and the test-cluster notes, and the contributing
  guide now explains commit messages and versions itself.

## [0.2.1] - 2026-11-28

### Fixed

- The secret scan no longer reports the published development accounts: `.gitleaks.toml`
  allows the three files that document them. No code change. 0.2.1 is the first release
  published in this repository.

## [0.2.0] - 2026-11-22

### Added

- Schedule and visual refresh of the public pages: day strip, schedule filters, availability
  badges, home sections, pricing page, My pass, dark palette header and a student bookings
  list.
- Free orders complete without a payment provider, and offers and vouchers can be deleted
  and re-enabled.
- Profile screen, email change, public display name, map block in rich text with a map
  location picker and maps consent, and a geocoding proxy.
- Teachers get a "My class" header button and a current-class attendance view that opens 30
  minutes before the class starts, with presence and payment merged into one list.
- Phone menu that fits with header shortcuts and a personal menu sheet.
- Staff can hold the student role (migration 0008); booking a class the user teaches is
  refused.
- Web sign-in goes through the identity provider (OpenID Connect authorization code flow
  with PKCE), replacing the web test sign-in. Owners and professors are asked for a second
  factor, and a privileged action that needs a recent MFA check sends the user to
  reauthenticate.
- New problem code `auth.recent_mfa_required` (HTTP 403) for privileged actions that need a
  recent second factor.
- New settings: `IRIS_MFA_OPTIONAL` (development and test only; lets owners and professors
  skip the second factor), `OIDC_WEB_CLIENT_SECRET` (secret of the web OpenID Connect
  client), and `OIDC_INTERNAL_BASE_URL` (optional in-cluster base URL for the identity provider's
  discovery, token, and JWKS calls).

### Changed

- Students choose which pass to use, defaulting to the one that expires first.
- Voucher codes are encrypted at rest (`COMMERCE_VOUCHER_CODE_KEY` is delivered to
  commerce).
- Dependency updates: pnpm 10.34.5, vite 8.3.5, node-forge 1.4.3, OpenTelemetry 1.45.2, and
  other Renovate bumps, several of them security fixes.
- `IRIS_TEST_SIGNIN` is obsolete and has no effect. Settings warn when it is set.

### Removed

- **Breaking:** the test sign-in is removed. The routes
  `/auth/test-sign-in`, `/auth/test-sign-in/reverify`, and `/test-outbox` are gone. The
  fields `testSession`, `testAccount`, `actorTestAccount`, `subjectTestAccount`, and
  `isTestTransaction` are removed from API responses, and the CSV export loses its "Test"
  column. Data written by the test sign-in is not restored by the migrations. Shipped with a
  minor version bump while the project is `0.y.z`.

### Fixed

- The profile page no longer jumps while it loads: the footer now waits until the profile is
  shown.
- The "Directions" button in the footer now has a visible keyboard focus outline in the light
  theme.
- Base images: newer Python 3.12 slim digest, and the images apply the Debian (linux-pam
  CVE-2025-6020) and Alpine security updates their pinned bases lack.
- The development demo seed (`python -m studio.demo_seed`) creates the two-week schedule on a
  fresh database again; it had stopped after the attendance classes.

## [0.1.2] - 2026-11-05

### Changed

- Dependency updates now come from Renovate instead of Dependabot. Renovate targets
  `develop` and covers GitHub Actions, Docker, uv, pnpm, and the CI tool pins, and it opens
  security PRs from Dependabot alerts and OSV (`ci`).

## [0.1.1] - 2026-11-04

### Changed

- Dependabot, the dependency and secret scans, and the weekly security report now target
  `develop`, the Gitflow integration branch, and `SECURITY.md` describes the new flow
  (`ci`).

[0.1.1]: https://github.com/HSoulat/Iris/releases/tag/v0.1.1
[0.1.2]: https://github.com/HSoulat/Iris/releases/tag/v0.1.2
[0.2.0]: https://github.com/HSoulat/Iris/releases/tag/v0.2.0
