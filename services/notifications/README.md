# Notifications service

Accepts domain events from the other services, sends live hints over WebSocket, and plans
push and email deliveries.

- **API**: `/realtime-tickets` (30 s single-use), WebSocket `/api/v1/events`, `/devices`,
  `/notification-preferences`.
- **Internal**: `/internal/v1/events` (identity, studio, commerce), deduplicated by event ID.
- **Processing**: an in-process loop (about 1 s) turns inbox events into live frames and
  idempotent delivery rows; `REDIS_URL` fans frames out across replicas.
- **Privacy**: routing IDs never reach clients; professor booking email links to the roster
  and contains no student or payment details; push tokens are encrypted at rest.
- **Provider-gated**: email and push adapters are unset until their decisions are recorded,
  so deliveries are stored as `suppressed`.
