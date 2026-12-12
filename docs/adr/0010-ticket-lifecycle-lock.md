# ADR-0010: Ticket Lifecycle Under an Attendee-Controlled Lock

- Status: **Approved direction** (option A); option B requires separate approval
- Date: 2026-12-09

## Context

Reune issues a non-transferable ticket Cell directly to the attendee's connected
CKB lock (ADR-0003). The product also needs cancellation/revocation and a
consumption/check-in lifecycle, and a ticket must not permanently lock inventory
without a recovery mechanism.

A CKB Cell can be spent only when its **lock script** authorizes the spend. A
type script constrains state transitions but cannot bypass or grant lock
authority. Therefore a ticket locked only to the attendee's JoyID/CCC lock
**cannot be cancelled, revoked, consumed, or burned by Reune** without the
attendee's signature. Any earlier claim that an issuer-gated type script could
revoke an attendee-locked Cell was incorrect.

## Decision

Adopt **option A** for the MVP:

- The ticket Cell is locked to the attendee and is **non-spendable by script
  rule** (the type script rejects every spend of an existing ticket).
- The backend is authoritative for ticket status:
  `PENDING_ISSUANCE -> SUBMITTING -> ISSUED`,
  `ISSUED -> CHECKED_IN`, `ISSUED -> CANCELLED`,
  `ISSUANCE_FAILED -> CANCELLED` (and retry).
- Check-in and cancellation are recorded atomically in PostgreSQL; a cancelled
  ticket is rejected at admission and its **inventory slot is reused**.
- The on-chain Cell remains an immutable issuance proof. Cancellation does not
  spend it and does not reclaim its capacity.
- An issuer-owned registry Cell may optionally commit lifecycle state
  (ISSUED/CONSUMED/CANCELLED) to make it publicly verifiable. It is optional for
  the MVP and does not reclaim capacity.

**Option B (future, not approved):** a dual-authority ticket lock that accepts
either the attendee's signature (JoyID/secp256r1) or the issuer's
(secp256k1), paired with a type script that enforces the lifecycle transitions.
This is the only way to cancel/consume on-chain or reclaim capacity. It is
significantly more script surface and must be separately designed, audited, and
approved.

**Option C (rejected):** issuer-held ticket with the attendee bound in data. The
attendee would not actually own the Cell.

## Alternatives considered

1. **Option A — attendee lock + off-chain/registry lifecycle (chosen).** Simple,
   testable, preserves direct ownership. Cancellation is off-chain; capacity is
   not reclaimed.
2. **Option B — dual-authority lock + lifecycle type script.** On-chain
   cancellation/consumption and capacity reclamation, at high implementation and
   audit cost. Not approved for the MVP.
3. **Option C — issuer-held ticket.** Rejected: not true ownership.
4. **No lifecycle at all.** Rejected: would let a ticket permanently lock
   inventory without recovery.

## Consequences

- "Non-transferable" is enforced on-chain; "cancelled" and "checked in" are
  enforced by the backend (and optionally a registry). Do not claim on-chain
  revocation.
- A cancelled ticket's CKB capacity stays locked on testnet. This is a documented
  limitation, not an inventory lock: the inventory slot is reusable.
- Product-level recovery (cancel -> release slot -> optionally reissue) is the
  inventory safety mechanism.
- Option B remains available if on-chain lifecycle or capacity reclamation
  becomes a requirement.
- Acceptance tests must cover: transfer rejected, non-issuer mint rejected,
  first check-in accepted, second rejected, cancelled ticket rejected, inventory
  released exactly once.
