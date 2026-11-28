# Iris architecture overview

Iris is one Expo client (web, iOS, Android) over four FastAPI services. Each service owns
its PostgreSQL database and migrations; services never read each other's tables. All reads
and writes are versioned REST (`/api/v1`, contract in
[openapi.yaml](../../contracts/openapi.yaml)); events are change
hints only ([events.md](../../contracts/events.md)).

| Service | Owns | Background process |
|---|---|---|
| identity | users, role assignments, sessions, invitations, offboarding, security audit | daily audit-retention CronJob, account-deletion CronJob (every 5 min) |
| studio | studio settings, website appearance (palette, menu, home sections, logo, icon), pages, news, classes, bookings, waitlist, attendance, class cancellation | worker: reservation expiry, settlement dispatch, cancellation progress, outbox |
| commerce | payments/checkouts, refunds, pass offers, student passes and ledger, vouchers | worker: Studio settlement, refund retries, pending pass applications, outbox |
| notifications | inbox, deliveries, device registrations, preferences, realtime tickets | in-process inbox processor and live fan-out |

## Authentication and authorization

1. A request carries an OIDC bearer token (native) or the `__Host-iris_session` cookie plus
   `X-CSRF-Token` (web).
2. The receiving service verifies the bearer signature locally, then calls Identity's
   `POST /internal/v1/authorization/status` with the subject (or one-way digests of the
   cookie and CSRF token). Identity answers with the user ID, active roles, and MFA time.
   Owner/professor roles are returned only for a session inside the 15-minute privileged
   idle window. If Identity cannot answer, the request fails with 503.
3. The owning service applies the shared deny-by-default policy
   (`packages/security-python/src/iris_security/authorization.py`) to the loaded resource:
   student self-ownership, professor assignment/authorship, owner studio scope, recent MFA.

Web sign-in is the Keycloak authorization-code flow run by Identity (see
[identity-provider.md](../operations/identity-provider.md#web-sign-in-flow)); staff
need a second factor (`amr` `otp` or `recovery`) unless `IRIS_MFA_OPTIONAL` is set in
development/test.

Offboarding a teacher (Identity calls Studio's `cancel-unbooked-classes`, scope
`studio.teachers.offboard`) cancels their unbooked future classes and, in the same
transaction, sets `author_access_ended_at` on every page and news post they authored. Those items stay published and the owner can edit them; the former author is
refused on them even if the professor role is granted again.

Owner and professor accounts also hold the `student` role: Identity grants
it on invitation acceptance and on owner creation, and migration
`0008_staff_student_role` backfilled existing staff. Revoking a professor removes only the
`professor` role.

Internal operations are served at each service's root (`/internal/v1/...`) over TLS,
outside the public `/api/v1` prefix that the ingress exposes. Internal calls use
short-lived OAuth client-credentials workload tokens scoped to one
operation (for example `studio.bookings.confirm`). Each internal route lists its permitted
callers.

## Profile, email change and address search

Identity owns the personal profile: name, phone, postal address, birth date, and
the optional public display name. `GET /api/v1/me/profile` returns it with an `ETag`, and
`PATCH /api/v1/me/profile` requires `If-Match` and answers `412` on a stale version, so two
tabs cannot overwrite each other. Sign-in no longer overwrites these fields.

An email change is verified by Identity, not by Keycloak. The signed-in person (recent
sign-in required) requests it, and Identity stores only the hash of a 24-hour token. It sends
the link through Notifications with `POST /internal/v1/account-emails` (operation
`notifications.account_email.send`, caller Identity), a synchronous call because secret links
never travel in outbox events. The public confirmation endpoint checks the token, then updates
the user through the Keycloak admin adapter (`identity/keycloak_admin.py`, the
`iris-identity-admin` service account) and tells the old address.

Studio never stores contact details. When a teacher or the owner opens a student's contact
sheet from a roster, Studio checks the teaching relation and then calls Identity's
`POST /internal/v1/users/contacts` (operation `identity.contacts.read`, studio workload only).

Page editors search an address for the map block through Studio's
`GET /api/v1/admin/geocode`, a proxy to Nominatim (`GEOCODER_*` settings). Visitors never
trigger it and the web CSP keeps `connect-src 'self'`. Each replica enforces a minimum interval
between outbound calls (`GEOCODER_MIN_INTERVAL_SECONDS`, answering `429` otherwise) and caches
results in memory for 24 hours. Without a configured geocoder it answers `503`.

## Booking and payment flow

```text
Student ──POST /classes/{id}/bookings──▶ Studio (class row lock)
   201 confirmed (free) | 201 pending_payment (10 min) | 202 waitlist entry
Student ──POST /checkouts──▶ Commerce ──settlement-quote──▶ Studio (owner/state/price)
Provider ──webhook──▶ Commerce (verify, dedupe, commit) ──confirm──▶ Studio
   Studio 200 → booking confirmed
   Studio 409 (expired) → one refund, key late-success:<payment>, booking stays expired
Student ──POST /bookings/{id}/apply-pass──▶ Commerce: consume → confirm → (409 → restore once)
```

Cancellations write a durable `SettlementRequest` in Studio's transaction; the Studio worker
delivers it to `POST /internal/v1/commerce/booking-settlements` with a stable idempotency
key. Student cancellations compensate only at least 24 hours before class; teacher-initiated
class cancellations always compensate.

Freed places go to the earliest waiting student first (FIFO by `created_at`, `id`), under
the same class lock, before any new direct booking.

## Attendance and "My class"

Presence and payment share one list, the roster at `/admin/rosters/[classId]`; the old
`/attendance` route redirects to it. Studio owns the rules. Attendance opens 30 minutes before
the class start (`ATTENDANCE_LEAD` and `attendance_opens_at` in `studio/domain/attendance.py`)
and, for a professor, stays open until 7 days after the class ends. Before that the roster is
read-only and a save is refused with the unchanged problem code `attendance_not_started`. The
roster exposes `class.attendanceOpensAt` so the client can say when it opens.

Professors get a "My class" header button. It calls `GET /api/v1/me/teaching/current-class`
(`getMyCurrentClass`, `studio/api/teaching.py`), which picks the professor's class by outcome
(in progress, starting soon, just ended, next, none; `studio/domain/class_pick.py`) and
answers where to go. Studio counts lookups in `iris_studio_my_class_picks_total{outcome}` (the
pick outcomes plus `refused` for a non-professor), with no class or user labels.
The operation is `getMyCurrentClass` in [openapi.yaml](../../contracts/openapi.yaml).

## Events and notifications

Domain changes write an outbox row in the same transaction. Workers deliver the rows to
Notifications, which deduplicates by event ID, plans deliveries from trusted routing fields
(`studentId`, `teacherId`, ...), strips those fields, and pushes hints to authorized
WebSocket connections (Redis Pub/Sub across replicas). Email and push go through provider
ports; until a provider is chosen, deliveries are recorded as `suppressed`. Clients refetch
over REST after every hint and every reconnect.

## Content and media

Page, news, teacher-bio, introduction, and footer text is stored as sanitised HTML. One
allowlist in `services/studio/src/studio/domain/rich_text.py` serves every call site: `p br h2
h3 strong em ul ol li a[href] img[data-media-id alt]`, plus `blockquote` for content stored
in older versions. A save is strict: a link that is not `https:`, `mailto:`, `tel:`, or site-relative is
refused with 422 `link_scheme_not_allowed`. Display of older stored content is lenient (such
links are dropped). Images are always `MediaAsset` rows (`/admin/media`, served at
`/media/{id}/{width}`); a save that references an unknown or, for a professor, foreign image is
refused with `media_not_allowed`. The editor edits a Markdown subset and converts to and from
this HTML in `apps/client/src/features/rich-text/`.

Each save rewrites that item's rows in `studio_media_references` (same transaction), so "in
use" is one indexed query (`services/studio/src/studio/domain/media.py`,
`replace_media_references`, `usage_count`). Images are never deleted automatically and account
deletion leaves them alone. Only the owner, with a recent MFA sign-in (`MANAGE_ALL_CONTENT`),
can list unused images (`GET /admin/media/unused`) and delete one
(`DELETE /admin/media/{id}`): it answers 409 `media_in_use` while any reference exists, and
writes `media.deleted` to the security log
(`services/studio/src/studio/api/media.py`).

## Languages

The owner turns English on or off in studio settings (`Studio.secondary_language_enabled`,
default on; recent MFA; takes effect on save and writes `studio.languages_changed`). Clients
learn it from the published appearance and the boot fragment (see Appearance) and load it once
per page load. Notifications does not read Studio's tables: it calls Studio's
`GET /internal/v1/studio/language-settings` (workload token, operation
`studio.language_settings.read`, caller `notifications`;
`services/studio/src/studio/api/language_settings.py`) through
`services/notifications/src/notifications/studio_client.py`. The answer is cached for 60
seconds; while English is off, or when the call fails with no fresh cached answer, deliveries
use French, with a warning log and the `studio_settings_unavailable` counter.

## Appearance

The owner's website appearance lives in studio as one draft, one published, and
one previous row. Publishing is audit-first: studio writes `appearance.published` to
Identity's security log before it commits, and refuses with `503` if Identity is unavailable.
On web, the published colours apply before first paint (through the boot fragment below, which
replaced the render-blocking `/api/v1/appearance.css` link); the stylesheet and
`/api/v1/appearance` are served with `Cache-Control:
no-cache` and the published version as ETag, so the next page load after a publish shows it.
Android fetches `/api/v1/appearance` before the first render and applies the tokens through
Uniwind, falling back to the last copy stored on the device, then to the bundled Iris tokens.
The menu is resolved against published pages on every read, so no event is needed.

The web shell no longer links `appearance.css` in `index.html`. The web
nginx (`apps/client/nginx.conf`, location `@shell`, `ssi on`) includes the Studio boot
fragment through `<!--# include virtual="/__iris_boot" -->` in `apps/client/public/index.html`.
`/__iris_boot` is an `internal` location that proxies to Studio's
`GET /api/v1/appearance/boot-fragment` with 1 s timeouts; on any failure the empty stub is used
and the app falls back after 3 s. The fragment is an inline `<style>` with the published colours
plus a `<script type="application/json" id="iris-boot">` block (studio name, secondary language
flag, version) that `public/theme-boot.js` reads before first paint (it also sets the tab title to the studio name); JSON blocks are not
executed, so the CSP is unchanged. The Studio URL is rendered into `/tmp/iris-nginx` at
container start from the web chart's `studioUrl` value (default: the in-namespace
`iris-studio` service).
`appearance.css` stays for older clients.

## Provider status

Identity/MFA, payment, email, and push providers are not chosen yet. Commerce runs a sandbox payment adapter
outside production; owner-initiated MFA reset returns 503 until an identity adapter exists.

See also: [configuration](../operations/configuration.md),
[deployment and incidents](../operations/deployment.md), and the
[RBAC contract](../../contracts/rbac.md).
