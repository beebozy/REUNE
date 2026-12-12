# ADR-0003: CKB Ticket Ownership and Non-Transferability

- Status: **Approved** (issue directly to attendee; non-transferable);
  **Proposed** (type-script rules and lifecycle; see ADR-0010)
- Date: 2026-12-09
- Updated: 2026-12-09 (lock constraint + lifecycle)

## Context

Reune must issue a verifiable ticket after payment. A normal CKB lock script
proves ownership but does not stop the owner from signing a transfer. A type
script is required. Existing references such as `ckb-pop`'s DOB badge enforce
Type ID uniqueness but allow transfer/burn and do not restrict who can mint, so
they are insufficient.

A ticket locked only to the attendee's lock cannot be spent by Reune: the lock
script is the sole spending authority and a type script cannot bypass it.
Direct attendee ownership and issuer-side on-chain cancellation are therefore in
tension (see ADR-0010).

## Decision

Issue one ticket Cell directly to the attendee's connected lock script. Enforce
with a custom type script:

- args: `type_id` (32) + `recipient_lock_hash` (32) + `issuer_lock_hash` (32);
- mint only when there is no group input, exactly one group output, the Type ID
  matches the canonical derivation, the output lock equals the recipient hash,
  and at least one input is locked to the issuer;
- reject any transaction that spends an existing ticket (non-transferable);
- store only event/ticket identifiers, hashes, and timestamps in Cell data.

The backend verifies payment before building the mint transaction. The script
does not verify payment; it enforces issuance authority and non-transferability.

**Lifecycle (MVP):** cancellation/revocation and check-in/consumption are
authoritative off-chain and optionally committed to an issuer-owned registry
Cell. The ticket Cell is not spent. On-chain capacity is not reclaimed. A future
dual-authority lock (ADR-0010) is required for on-chain cancellation.

## Alternatives considered

1. **Lock-only ticket.** Transferable; rejected.
2. **Type ID uniqueness only (DOB-style).** Anyone can mint and transfer;
   rejected.
3. **Custodial database ticket.** Not verifiable on CKB; rejected.
4. **Transferable NFT with marketplace rules.** Out of scope.
5. **Issuer-revocable/burnable ticket with an attendee lock.** Impossible in
   general: the attendee's lock cannot be bypassed. Would need a dual-authority
   lock (ADR-0010, future).

## Consequences

- The recipient address is irreversible; checkout must confirm it and bind it
  with a wallet signature.
- The ticket capacity is locked in the MVP; cancellation does not reclaim it.
- Cancellation/consumption is off-chain/registry; auditability depends on the
  backend and (optionally) the registry.
- Address-bound non-transferability cannot prevent selling the controlling key;
  do not claim absolute soulbound guarantees.
- A script bug is high impact; devnet tests and a canary are mandatory.
