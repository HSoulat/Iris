# Iris cross-platform client

This Expo Router application is the shared entry point for Iris web, iOS, and Android
experiences. Public routes must remain usable without an account; student booking and teacher
administration routes must obtain authoritative state from the REST APIs.

## Development

Install the workspace dependencies from the repository root, then run:

```sh
export EXPO_PUBLIC_API_BASE_URL=http://localhost:8000
pnpm --filter @iris/client start:web
pnpm --filter @iris/client start
```

The API base URL is the service origin; the client appends `/api/v1`. Configure it for
each development, staging, and production build. It is public client configuration and
must never contain credentials or provider secrets. Run the web acceptance suite with
`pnpm --filter @iris/client test:e2e:web` after installing Playwright's Chromium browser
using `pnpm exec playwright install chromium`.

Use native development builds rather than Expo Go when validating OAuth redirects,
OS-backed secure storage, or push notifications. Never place provider secrets in
`EXPO_PUBLIC_` variables.

## Web build and deployment

`apps/client/Dockerfile` exports the web app (`expo export --platform web`, single-page
output) and serves it with unprivileged nginx (`nginx.conf`, `security-headers.conf`). The
web bundle calls the API on its own origin unless `EXPO_PUBLIC_API_BASE_URL` is set at build
time, so the same image works behind any ingress host. Deploy with `infra/helm/web`; route
`/api/v1` paths to the services and everything else to the web Service.

Run the browser suites against a deployment with
`PLAYWRIGHT_BASE_URL=https://<host> npx playwright test`; without it, Playwright starts the
Expo dev server and uses mocked API responses. The production-CSP checks fail under the dev
server, so CI sets `PLAYWRIGHT_WEB_SERVER_COMMAND` to serve the built web image on port 8081
instead (`.github/workflows/ci.yml`).

## Design system and tokens

Colours, fonts, and radii are tokens declared in the `@theme` block and the light/dark
variants of `global.css`; components in `src/ui/` (shadcn-style `@rn-primitives` wrappers) use
token classes only. `tests/unit/tokens-contrast.test.ts` recomputes WCAG contrast for every
token pair in both themes, and `tests/unit/no-raw-colours.test.ts` fails on any hex, `rgb()`,
or `hsl()` literal under `src/` and `app/` (the studio colour picker's data is the one listed
exception). Add a token rather than a literal.

## Languages (i18n)

All user-facing text goes through i18next (`src/i18n/`). Every key exists in both `fr.json`
and `en.json`; `tests/unit/i18n.test.ts` enforces parity. French is the default and the
language is never detected. Format dates and money with the helpers in `src/i18n/format.ts`.

## Appearance

Light, Dark, or Automatic (device setting), stored on the device as `iris.appearance`
(`src/preferences/appearance.ts`); switching restyles in place via `Uniwind.setTheme`. On web,
`public/theme-boot.js` (the first script in `public/index.html`, an external file because the
CSP forbids inline scripts) applies the stored theme and language before first paint;
`tests/unit/theme-boot.test.ts` pins its behaviour.

## Admin area

The menu is defined once in `src/features/admin/menu.ts` (sections, icons, routes, and which
roles see each); the sidebar, the phone menu, the section guard, and tests read it. Routes are
`app/(admin)/admin/<section>` (`schedule`, `rosters`, `bookings`, `content`, `appearance`, `profile`,
`offers`, `finance`, `team`, `security`, `settings`, `account`; the index is the overview).
The server's RBAC stays authoritative; hiding a section only avoids offering what it refuses.

Shared pieces in `src/features/admin/`:

- `form.tsx`: validation on blur and submit, unsaved-changes warning, session drafts.
- `confirm-destructive.tsx`: alert dialog naming the consequences of a destructive action.
- `paged-list.tsx`: server-side search and filters, cursor pages of 50, "Load more".
- `page.tsx`: page, card, and labelled field with error, on tokens only.
- `bilingual.tsx`: French (required) and English (optional) fields side by side, "No English" badge.
- `access-ended.tsx`: screen shown when a professor's access ended or the session expired.
