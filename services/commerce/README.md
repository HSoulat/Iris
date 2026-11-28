# Commerce service

Owns checkouts/payments, refunds, pass offers, student passes and their immutable ledger,
and vouchers.

- **Student API**: `/checkouts`, `/checkouts/{id}`, `/payments/{id}`, `/passes`,
  `/passes/{id}/refund`, `/bookings/{id}/apply-pass`, `/vouchers/validate`,
  `/pass-offers` (public list).
- **Owner/teacher API**: `/pass-offers` (create/update), `/admin/pass-offers`, `/vouchers`,
  `/admin/pass-offer-status`, `/admin/voucher-status` (status only for professors).
- **Vouchers (feature 007)**: `GET /vouchers` returns each voucher with its full `code`,
  `displayStatus` (deactivated, not_yet_valid, expired, used_up, active; first match wins),
  `redemptionCount`, and `remainingRedemptions`. It accepts `q` (code search, at most 64
  characters, `%`, `_` and `\` literal), `status`, and `displayStatus`; professors get the same
  read-only list. Vouchers created before 007 are retired and not listed. Create and update
  answer with coded problems carrying `field`: 409 `voucher_code_taken`, 422
  `voucher_percentage_too_high`, `voucher_dates_invalid`, `voucher_currency_mismatch`. The
  counter `commerce_voucher_changes_total{action,outcome}` counts creations and
  deactivations; codes are never logged.
- **Free orders (feature 010 T120)**: a voucher discount is capped at the price and a final
  total of 0 is accepted. `POST /checkouts` for such an order (or a 0 EUR pass) skips the payment
  provider: the payment is stored with provider `free`, confirmed at once through the same
  steps as a verified payment (pass issued, redemption redeemed, outbox events, Studio
  confirmation with the `payment` kind), and answers 202 with status `confirmed` and a null
  `providerRedirectUrl`. It needs neither a configured provider nor the test-account sandbox
  rule. Replays of the checkout key return the same payment.
- **Webhooks**: `/provider-webhooks/{provider}`; signature and timestamp verified, provider
  event IDs deduplicated.
- **Internal** (studio): `/internal/v1/commerce/booking-settlements`.
- **Worker**: `python -m commerce.worker` retries Studio settlement, refunds, and pending
  pass applications, and delivers outbox events.
- **Payments**: `PAYMENT_PROVIDER=sandbox` until a provider is approved; balances are always
  derived from ledger entries; every money or session movement has a stable idempotency key.

## Voucher code encryption

Voucher codes are stored encrypted (`code_ciphertext`, AES-256-GCM) with an HMAC-SHA256 lookup
digest (`code_digest`); see `src/commerce/voucher_crypto.py`. Both derive from one secret,
`COMMERCE_VOUCHER_CODE_KEY`: base64 of at least 32 random bytes, no default
(`openssl rand -base64 32`). The service refuses to start without it, and
`alembic upgrade head` needs it when voucher rows exist. Substring search in the admin list
decrypts in the service. Losing or changing the key makes stored codes unreadable and voucher
search fail; rotation is not implemented yet (the key id in the ciphertext is the hook). Back
it up with the database credentials. In Helm it comes from the `voucher-code-key` key of
`commerce-secrets` (`voucherCode` values).
