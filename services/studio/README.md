# Studio service

Owns studio settings, pages, news, classes, bookings, the FIFO waitlist, attendance, and
class cancellation.

- **Public API**: `/studio`, `/pages`, `/news`, `/classes`.
- **Student API**: `/classes/{id}/bookings`, `/bookings`, `/bookings/{id}[/cancel]`,
  `/waitlist`, `/waitlist/{id}`.
- **Teacher API**: `/classes` (create), `/classes/{id}` (update/archive), change-proposal
  confirmation, `/classes/{id}/roster`, `/classes/{id}/attendance`, `/classes/{id}/cancel`,
  `/classes/{id}/cancellation`, `/admin/classes|pages|news|studio`.
- **Internal** (commerce): booking `confirm`, `expire`, `settlement-quote`; (identity)
  `teachers/{id}/unresolved-classes`.
- **Worker**: `python -m studio.worker` expires reservations, promotes waiters, delivers
  settlement requests and outbox events, and completes class cancellations.
- **Invariants**: every capacity change locks the class row; confirmed plus unexpired
  pending bookings never exceed capacity; waiters are promoted before new direct bookings.
