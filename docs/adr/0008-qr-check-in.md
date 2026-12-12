# ADR-0008: QR Check-In Token Model

- Status: **Approved** (static signed token); rotating token is future hardening
- Date: 2026-12-09
- Updated: 2026-12-09 (static token approved for MVP)

## Context

Check-in must admit a valid ticket once and reject forgery, replay, and
cross-event use. Check-in should not require an on-chain transaction per scan.
A static QR is simple but can be screenshotted and shared; a rotating QR reduces
sharing but needs the attendee to be online and adds UI complexity.

## Decision

Use a **server-signed static token** for the MVP:

- payload: `ticket_uid`, `event_id`, `order_id`, `expires_at`, `nonce`; no PII;
- signature: HMAC-SHA-256 or Ed25519 with a server secret/key;
- scanner posts the token to the API over an organizer session;
- backend verifies signature, event, expiry, ticket state `ISSUED`, and
  one-time redemption (unique `ticket_id`);
- optionally re-check the ticket Cell's liveness/outpoint (read-only);
- a cancelled or already checked-in ticket is rejected.

Rotating tokens are future hardening, not part of the MVP.

## Alternatives considered

1. **Static token with no expiry.** Simplest, but a leaked screenshot is valid
   forever. Rejected.
2. **Rotating TOTP-like token.** Stronger against sharing, but requires an online
   attendee and more UI; keep as hardening.
3. **On-chain redemption transaction per scan.** Strong non-repudiation but slow,
   costly, and contrary to the MVP guidance; rejected.
4. **Raw ticket ID in the QR.** No signature; trivially forgeable; rejected.

## Consequences

- The static token's expiry bounds the screenshot window; the one-time
  redemption bounds duplication.
- The scanner must be authenticated as an organizer; a valid QR alone is not
  enough.
- The backend must store check-ins with a unique `ticket_id` to make replay safe.
- A rotating token needs a refresh endpoint, clock tolerance, and offline
  fallback; do not half-implement it.
- If a ticket is checked in, the ticket Cell remains non-spendable and unchanged;
  admission state is off-chain.
