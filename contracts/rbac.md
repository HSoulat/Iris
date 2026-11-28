# Iris Role-Based Access Control

**Scope**: v1 single studio, owner, second professor, and students  
**Enforcement**: Every API service; client-side route guards are UX only and are never
authorization controls.

## Roles

| Role | Assignment |
|---|---|
| `anonymous` | No authenticated Iris account; public content and schedule only |
| `student` | Authenticated user; self-owned bookings, passes, payments, and device preferences |
| `professor` | Owner-invited, accepted, active teacher; self-authored content and assigned classes |
| `owner` | Studio owner; all studio administration, security oversight, and owner-only offers |
| `service:<name>` | Workload identity for a named service; only explicit service-to-service operations |

Owner and professor accounts also hold the `student` role (feature 010, T105), so staff can
buy a card and book through the student paths. Identity grants it when a teacher invitation is
accepted and when an owner account is created, and migration `0008_staff_student_role`
backfilled existing staff. Revoking a professor ends only `professor`; the account keeps
`student` (it is disabled, but the history stays). The agreement gate (428) skips any account
holding a privileged role, and the one-active-professor limit counts `professor` only.

Access is denied by default. Decisions are based on identity, active studio role, resource
ownership/assignment, requested action, and workflow state. Identifiers are not capabilities:
knowing another user's or class's UUID never grants access. Every negative case is enforced
and tested at the API boundary.

The v1 studio has one owner role and at most one active additional professor role. Invitation
acceptance must not exceed this limit; a replacement invitation becomes eligible only after
the prior professor's access is revoked and booked future classes have been resolved.

## Permission matrix

| Resource/action | Anonymous | Student | Professor | Owner |
|---|---:|---:|---:|---:|
| Read published studio details, pages, news, public schedule | Allow | Allow | Allow | Allow |
| Create/manage own account profile and notification devices/preferences | Deny | Own only | Own only | Own only |
| Create booking, read/cancel booking, view pass/payment | Deny | Own only | Deny | Owner support access only where explicitly authorized |
| Read class attendee name, email, booking/payment status | Deny | Deny | Assigned classes only | All studio classes |
| Schedule or change a class | Deny | Deny | Own/assigned classes | All studio classes |
| Confirm changes affecting existing bookings | Deny | Deny | Own/assigned classes | All studio classes |
| Record attendance | Deny | Deny | Own/assigned classes | All studio classes |
| Create/edit/publish own page or news item | Deny | Deny | Own content only | All studio content |
| Oversee/unpublish another teacher's content | Deny | Deny | Deny | Allow |
| Manage studio identity/settings, including the website appearance (feature 005) | Deny | Deny | Deny | Allow |
| Read the published website appearance (`/appearance`, `/appearance.css`, `/appearance/icon`, published brand assets) | Allow | Allow | Allow | Allow |
| Read pass/voucher offer status | Public published offers only | Public published offers only | Status only | All offers |
| Create/update/archive pass or voucher offers | Deny | Deny | Deny | Allow |
| Issue/accept/revoke professor invitations | Deny | Deny | Deny | Allow |
| List teacher accounts (name, email, role, access status) | Deny | Deny | Deny | Allow |
| Start professor MFA reset after identity verification | Deny | Deny | Deny | Allow |
| Start/complete professor offboarding | Deny | Deny | Deny | Allow |
| Read security audit history | Deny | Deny | Deny | Allow |
| Read locations (`GET /locations`: active ones, plus inactive ones used by an upcoming class) | Deny | Deny | Allow | Allow |
| Manage locations (list all, add, rename, deactivate, reactivate, reorder) | Deny | Deny | Deny | Allow, with multi-factor sign-in in the last 15 minutes (`MANAGE_STUDIO`) |
| Series operations (preview, create, propose and confirm "this and following" changes or cancellations) | Deny | Deny | Every class in scope must be assigned to them | All studio classes |
| View and edit own profile (feature 011) | Deny | Own only | Own only, recent MFA | Own only, recent MFA |
| Set public display name (feature 011) | Deny | Deny | Own only | Own only |
| Change own email (feature 011, `CHANGE_OWN_EMAIL`) | Deny | Own only, sign-in within 15 minutes | Own only, recent MFA | Own only, recent MFA |
| Read a student's phone, address and birth date (feature 011; studio relation check plus `identity.contacts.read`, studio only) | Deny | Deny | Students booked, waitlisted or attended in their classes | All students, through rosters |
| Search addresses for the map block (feature 011) | Deny | Deny | Own pages (`MANAGE_OWN_CONTENT`) | All pages |
| Add, change or remove a map block (feature 011) | Deny | Deny | Own pages | All pages |

The owner receives only the support visibility necessary for defined administration.
Sensitive student/payment data is not exposed to professors beyond the roster fields
specified above. Offer visibility for a professor does not permit changing offers, voucher
codes, or redemption limits.

### Website appearance (feature 005)

The "Manage studio identity/settings" row covers the website appearance: reading the
Appearance editor, draft assets, and palette preview, and saving, uploading, discarding,
restoring, and publishing. No new `Action` is needed: writes reuse `Action.MANAGE_STUDIO`,
which requires a multi-factor sign-in in the last 15 minutes. Publishing is recorded in the
security log as `appearance.published` before it commits (fail closed).

| Operation | Anonymous | Student | Professor | Owner |
|---|---|---|---|---|
| Read the published appearance (`/appearance`, `/appearance.css`, `/appearance/icon`, published assets) | Allow | Allow | Allow | Allow |
| Read the appearance editor, draft assets, or palette preview | Deny (401) | Deny (403) | Deny (403) | Allow |
| Change, publish, or restore the appearance | Deny (401) | Deny (403) | Deny (403) | Allow, with multi-factor sign-in in the last 15 minutes (`MANAGE_STUDIO`) |

Tests: `services/studio/tests/security/test_appearance_authorization.py`. Source:
[005 audit-additions](../../005-studio-theme-customization/contracts/audit-additions.md).

### Admin usability fixes (feature 007)

The 007 permission matrix, the internal route `GET /internal/v1/studio/language-settings`
(notifications workload only, scope `studio.language_settings.read`), and the new security
audit event types are in
[007 rbac-internal-audit.md](../../007-admin-usability-fixes/contracts/rbac-internal-audit.md).
In short, on top of the rows above:

| Operation | Anonymous | Student | Professor | Owner |
|---|---|---|---|---|
| Roster and attendance (`getClassRoster`, `recordAttendance`) | Deny (401) | Deny (403) | Classes assigned at the time of the request; attendance from 30 minutes before the class start to the window end (012 FR-010) (7 days after the class end); `not_marked` and later changes are owner only | All classes; every request after the professor window is audited |
| My current class (`getMyCurrentClass`, 012) | Deny (401) | Deny (403) | Allow, own classes only, recent MFA | Deny (403) without the professor role |
| List vouchers (`listVouchers`) | Deny (401) | Deny (403) | Read-only | Allow |
| Create/update vouchers | Deny (401) | Deny (403) | Deny (403) | Allow |
| Delete a location (`deleteLocation`), change `secondaryLanguageEnabled` (`updateStudio`), change header/footer/colours or the home main title | Deny (401) | Deny (403) | Deny (403) | Allow, with multi-factor sign-in in the last 15 minutes (`MANAGE_STUDIO`) |
| Pages, news, teacher bios | Deny (401) | Deny (403) | Own items whose author access has not ended | Any item |
| `listUnusedMedia`, `deleteMedia` | Deny (401) | Deny (403) | Deny (403) | Allow |
| `getAppearanceBootFragment` | Allow | Allow | Allow | Allow |

### Admin planning (feature 004)

No new `Action` is needed. Locations use `Action.MANAGE_STUDIO` through `authorize`, like the
studio settings, so they need the owner and a multi-factor sign-in in the last 15 minutes;
reading the list for the scheduling form uses the teacher's class actions. Series operations
reuse `MANAGE_ASSIGNED_CLASS` / `MANAGE_ALL_CLASSES` **for every class in scope**: if any
class is assigned to another teacher, a professor gets 403 `series.scope_not_allowed` and
nothing changes. A professor can only create a series for themselves
(`class.teacher_not_allowed`) and cannot confirm a proposal covering classes that are not
theirs, even one made by the owner.

**Conflict disclosure**: conflict warnings (`POST /admin/classes/conflicts`, series previews
and proposals) give the owner every conflicting class. A professor sees their own classes in
full; for another teacher's class at the same location they get only the reason, the times,
and the location name, never its ID, title, or teacher (FR-006, SC-004). The Planning list
returns only a professor's own classes, and asking for another teacher returns an empty page,
not 403, so no other teacher's existence leaks.

Tests: `services/studio/tests/security/test_resource_authorization.py` (locations, conflict
disclosure, planning list, series scope, expired multi-factor sign-in). Source:
[004 research §5–§7](../../004-admin-planning-rework/research.md).

## Required policy checks

1. **Authentication**: all non-public operations require a valid token for the Iris API
   audience. Validate issuer, signature, expiry, and applicable authentication context.
   Owner/professor administrative access requires authenticator-app MFA, with single-use
   recovery codes and the specified verified recovery procedures. In development and test,
   when `IRIS_MFA_OPTIONAL` is effective, the recent-MFA rule is satisfied without a second
   factor (FR-018a). Never in staging or production (FR-018b).
2. **Current access status**: check that the user and relevant role are active at each
   privileged API boundary. Start of professor revocation disables sign-in immediately;
   revoked credentials/role assignments cannot continue to authorize API requests using an
   unexpired client token. Fail closed if the authoritative access check is unavailable.
3. **Session policy**: privileged actions require re-authentication after 15 minutes of
   inactivity. The server is authoritative for idle timeout; client timers alone are not
   sufficient. Revoke outstanding sessions/tokens through the selected identity provider
   and reject an inactive or revoked application role.
4. **Resource scope**: enforce student self-ownership, professor class assignment/content
   authorship, and owner studio scope inside the service that owns the resource. Avoid
   trusting client-supplied user/role IDs. Filter collection queries before returning data.
5. **State transitions**: enforce invitation expiry/single use, class booking/capacity,
   change confirmation, cancellation/refund cutoff, pass-balance, voucher limit, and
   revocation/offboarding workflow server-side. Authorization does not bypass domain
   invariants.
6. **Service identity**: internal service endpoints accept short-lived workload
   credentials only over TLS; constrain each identity to named operations. Public JWTs
   cannot call internal event delivery. Payment webhooks use provider signature verification
   and replay/idempotency checks, not user bearer tokens.
7. **Audit**: record invitation, role/permission, MFA reset, revocation, and
   security-related sign-in outcomes with actor, subject where known, time, and request
   correlation. Never record credentials, secrets, recovery codes, device tokens, or
   payment details. Only the owner can query audit events; retain no more than 12 months.
8. **Real-time channels**: bind event tickets to public-only or currently authorized user
   scope. Revoke/close connections on role revocation or privileged-session expiry. Treat
   events as hints and apply the same REST authorization to every subsequent resource read.

## Minimum authorization test matrix

- Anonymous user cannot call any authenticated endpoint or read draft/private content.
- Student A cannot read, modify, cancel, or infer Student B's booking, pass, payment,
  device token, preferences, or personal profile by changing an identifier.
- Professor A cannot read a class roster, attendance, private class, or content owned by
  Professor B; Professor A cannot manage pass/voucher offers or read audit events.
- Owner can perform studio-wide administration and read audit history, but cannot bypass
  booking/payment invariants, invitation rules, or provider verification.
- Expired, replayed, wrong-email, or revoked teacher invitation cannot grant access.
- A revoked professor cannot use a previously issued token, active WebSocket connection,
  or direct API request to regain access.
- A service identity cannot call another service's internal operation unless expressly
  allowed by the service-operation policy.
