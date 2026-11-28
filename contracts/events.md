# Real-Time Event and Notification Contract

**Status**: Design contract for Iris v1  
**Related REST contract**: [openapi.yaml](./openapi.yaml)

## Purpose and authority

REST APIs are the only interface for application reads and mutations. This contract
describes server-to-client hints that data changed. An event is not proof of a booking,
payment, cancellation, pass balance, or notification delivery. Clients fetch the
authoritative, currently authorized resource from REST.

The durable event record is written to the owning service's PostgreSQL outbox in the same
transaction as the domain change. An outbox worker retries authenticated delivery to the
notifications service. That service records/deduplicates by `eventId`, sends eligible
email/push notifications, and publishes live event hints over Redis Pub/Sub to all of its
WebSocket replicas. Pub/Sub is not durable; the outbox and REST resource state are.

## Authenticated event connection

- Create a short-lived, single-use ticket with `POST /api/v1/realtime-tickets`. An
  anonymous request receives a ticket for public-safe events only; a request with the normal
  OIDC bearer token receives a ticket scoped to that active user's permissions.
- Open a WebSocket connection to `wss://<api-host>/api/v1/events`.
- Send the ticket in the first application frame:

  ```json
  {"type":"authenticate","ticket":"<one-time-ticket>"}
  ```

- The server consumes the ticket once and binds the connection to its public-only or
  authenticated-user scope and current permissions. It does not accept arbitrary
  client-selected user IDs or channels. Close unauthenticated connections promptly;
  rate-limit ticket and connection creation.
- Tickets expire within 30 seconds, are single-use, and grant only event delivery. Redact
  them from logs and telemetry. Revalidate privileged access/session state during the
  connection and close it when the account is revoked or the privileged session expires.
- After authentication the server responds with `{"type":"ready","protocolVersion":1}`.
  The server may send `{"type":"ping"}`; clients respond `{"type":"pong"}`. Client frames
  other than authentication and pong are not application commands.

## Event envelope

```json
{
  "type": "event",
  "protocolVersion": 1,
  "eventId": "08ab3f2a-928f-4be2-939c-74d09ff2fe44",
  "eventType": "studio.class.updated",
  "aggregateType": "class",
  "aggregateId": "dce782dc-c24d-4d22-a90d-d01c0d32a20d",
  "aggregateVersion": 4,
  "occurredAt": "2026-10-05T14:30:00Z",
  "data": {
    "changeCategories": ["time", "location"]
  }
}
```

Fields `eventId`, `eventType`, `aggregateType`, `aggregateId`, `aggregateVersion`, and
`occurredAt` are required. `data` is optional, strictly allowlisted, and contains only
minimal non-sensitive hints. Events are at-least-once and may be delayed, duplicated, or
missed while disconnected. Ordering is guaranteed only for increasing versions of the same
aggregate; it is not global across aggregates.
The current Python allowlist permits `changeCategories` for `studio.class.updated` and
`studio.booking.class_changed`, `seriesId` for `studio.class.created` (feature 004: set only
when the class was created by a weekly series, an opaque public-safe hint so a client can
refetch a planning week once instead of once per class), and
`waitlistEntryId`/`changeCategory` for waitlist events. Booking, waitlist, payment, refund,
and pass events also carry opaque **routing fields** (`studentId`, `classId`, `paymentId`,
`passId`, `teacherId`) on the internal service-to-notifications envelope only. Notifications uses them
to select recipients and strips every routing field before a live frame reaches any client.
`studio.attendance.updated` and `studio.class.cancelled` route to the assigned teacher, and
`identity.teacher.access.revoked` carries the professor's `teacherId` so notifications can
send that professor their own access event and then close their open connections.
`commerce.refund.status.changed` also carries `amountMinor` (positive integer), `currency`
(ISO 4217) and `reason` (the refund reason code, for example `owner_partial` or
`student_cancellation`) so notifications can tell the student what was refunded (feature 002,
FR-066); consumers that ignore these fields keep working, and they remain change hints.
Other event types carry an empty `data` object until their safe fields are explicitly added
to this contract.

## Event types and authorized audiences

| Event type | Eligible live audience | Client action |
|---|---|---|
| `studio.page.published`, `studio.page.updated`, `studio.page.unpublished` | Public clients for public-safe metadata; authenticated admins for their authorized edits | Refetch page/list from REST |
| `studio.news.published`, `studio.news.updated`, `studio.news.unpublished` | Public clients for public-safe metadata; authorized authors/owner for drafts | Refetch feed/item from REST |
| `studio.class.created`, `studio.class.updated`, `studio.class.cancelled` | Public clients for public schedule; owner, assigned professor, and affected booked students for private changes | Refetch class/booking through REST |
| `studio.booking.pending`, `studio.booking.confirmed`, `studio.booking.cancelled`, `studio.booking.expired` | Booking student; owner and assigned professor receive only roster-change hints | Refetch own booking or authorized roster |
| `studio.booking.class_changed` | The booked student only (live hint plus push); emitted once per active booking when a confirmed time, location, capacity, or teacher change is applied | Refetch own booking and class |
| `studio.waitlist.joined`, `studio.waitlist.offer.created`, `studio.waitlist.offer.expired`, `studio.waitlist.withdrawn` | The student associated with that waitlist entry only | Refetch `GET /waitlist`; use the linked pending booking ID for checkout or pass application |
| `studio.attendance.updated` | Owner and assigned professor | Refetch authorized attendance |
| `commerce.pass.balance.updated` | Pass owner; owner only for permitted support/administration | Refetch pass balance |
| `commerce.payment.confirmed`, `commerce.payment.failed` | Paying student | Refetch checkout and booking |
| `commerce.refund.status.changed` | Affected student; owner for support | Refetch payment/refund status |
| `identity.teacher.invitation.updated`, `identity.teacher.access.revoked` | Owner; affected professor receives only their own access-status event | Refetch invitation/status; revoked sessions close |
| `identity.security.audit.created` | Owner only | Refetch audit page through owner-only REST API |

### Class series operations (feature 004)

There are no series event types. Series operations emit the existing per-class events, one per
class in scope, through the same studio outbox (at least once, ordered per class):

| Operation | Events emitted (per class in scope) |
|---|---|
| Create a series of N classes | N × `studio.class.created`, each with `data.seriesId` |
| Confirm a "this and following" change | Per changed class: `studio.class.updated` (`changeCategories`), plus `studio.booking.class_changed` per active booking when time, location, capacity, or teacher changed |
| Confirm a "this and following" cancellation | Per class: the existing class-cancellation events (`studio.class.cancelled`, booking cancellations, waitlist expiries, settlement requests) |
| Rename or deactivate a location | None: the class's location does not change, only its display name |

The notifications service determines audience from trusted service event metadata and
authoritative user/role associations. Anonymous tickets receive only public-safe schedule
and published-content hints. It does not trust audience identifiers supplied by a public
client. Do not emit student names/emails, payment-provider payloads, access tokens,
invitation tokens, recovery codes, or payment details in event frames.
Waitlist offer events contain only the opaque waitlist-entry ID and change category. The
student retrieves current queue/offer state and any offered booking ID through authenticated
REST; other students, public clients, and teachers receive no waitlist-position or offer
details.

## Delivery, recovery, and latency

- The v1 acceptance objective is to make saved schedule, booking, attendance, and publication
  changes visible to connected authorized clients within five seconds (spec SC-024).
- Clients deduplicate by `eventId` and track the last observed version per aggregate.
- On reconnect, version gap, app resume, or missed heartbeat, the client refetches the
  relevant REST resource or list. No replay guarantee is implied by WebSocket delivery.
- The notifications service retries outbox delivery with bounded exponential backoff and
  dead-letter visibility/alerting after the configured retry policy. Operations must be
  replayable after correcting a failure without duplicating side effects.
- Persisted outbox retry state starts at two seconds, doubles the delay up to a fifteen-minute
  cap, and dead-letters after twelve failed attempts. It stores only a bounded error code
  (never response bodies or exception text); replay is an explicit operator action that
  resets the attempt state.
- APNs/FCM push is submitted independently from booking/payment transactions and is
  best-effort. Payloads contain a notification category and opaque resource reference, not
  sensitive details. A successful provider acceptance is not represented as device delivery.
- Cancelling a booked class starts asynchronous idempotent refunds for paid bookings and
  restores consumed pass sessions regardless of the student cancellation cutoff. The
  cancellation-status REST endpoint reports progress and unresolved failures.
- If a verified payment arrives after its booking reservation has expired, Studio rejects
  confirmation and Commerce keeps the booking expired while initiating one full refund to
  the original payment method. Commerce uses a stable payment-scoped idempotency key,
  retries failures without creating another refund, and publishes
  `commerce.refund.status.changed`; the student retrieves current refund reason/status from
  the authenticated checkout read. A client event or provider redirect never confirms the
  booking.
- If pass consumption succeeds but Studio rejects confirmation because the reservation
  expired, Commerce appends exactly one idempotent restore ledger entry and leaves the
  booking expired. The pass-balance event prompts the student to refetch their pass and
  booking state through REST.
- Email booking/cancellation notifications to the assigned professor remain mandatory.
  They direct the professor to the authenticated roster and exclude student email addresses
  and payment information.
- For web, foreground clients use the event connection; v1 mobile push is native iOS and
  Android. Web push is not assumed until separately selected and consented.

## Failure behavior

- If notifications are unavailable, the REST mutation returns its actual committed domain
  result; it is not rolled back solely because email, push, or live fan-out failed.
- A service must not return a success-shaped response before a required booking/payment
  transition has reached its defined committed state.
- Outbox backlogs and failed delivery are observable through metrics, structured
  redacted logs, health/readiness policy, and alerts. Sensitive payloads are not logged.
- Redis restart/fan-out loss does not lose committed domain changes; clients recover from
  authoritative REST state, and the outbox worker resumes durable delivery.
