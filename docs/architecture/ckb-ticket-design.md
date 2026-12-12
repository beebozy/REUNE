# CKB Ticket Design

> Status: proposed. The ownership model is approved; the type-script rules and
> lifecycle are proposed and must be implemented and tested on devnet/testnet.
> Do not deploy the script until the acceptance tests pass.

## 1. Goals

- Issue exactly one ticket Cell per paid order after verified settlement.
- Bind the ticket to the attendee's connected CKB lock script.
- Make the ticket **non-transferable by script rule**.
- Restrict minting to Reune's issuer, so third parties cannot mint valid-looking
  tickets.
- Allow anyone to verify that a ticket exists and is owned by the claimed lock.
- Provide a defined **cancellation/revocation** and **consumption/check-in**
  lifecycle that does not silently lose inventory.
- Keep attendee PII off-chain.
- Wait for chain commitment before reporting a ticket as issued.

Non-goals: resale, transfers, auctions, on-chain check-in per scan, multi-chain
tickets, and automated refunds.

## 2. CKB facts used

- A Cell has `capacity`, `lock`, optional `type`, and `data`.
- A lock script authorizes spending. A type script constrains state transitions
  and runs when the type script appears in the transaction's inputs or outputs.
- **Every input's lock script must authorize the spend. A type script cannot
  bypass a lock or grant spending authority.**
- Ownership by a lock script alone does not prevent the owner from signing a
  transfer. Non-transferability therefore requires a type script.
- CKB's Type ID pattern derives a globally unique ID from the first `CellInput`
  and the output index: `blake2b` with the `ckb-default-hash` personalization
  over the serialized first input and the output index as a 64-bit little-endian
  integer. The standard Type ID script also enforces at most one input and one
  output Type ID cell.
- A type script that only enforces uniqueness and ownership does not prevent an
  attacker from minting another Cell with the same type script and arbitrary
  args/data. **Minting must be issuer-gated.**
- CKB script groups include all Cells sharing the type script's code hash and
  hash type, so a "reject any group input" rule sees a spend attempt even if the
  output would use different args.

## 3. The lock constraint (important correction)

A ticket locked **only** to the attendee's JoyID/CCC lock **cannot be spent by
Reune**. Reune cannot cancel, revoke, burn, or consume it without the attendee's
signature, because the lock script is the sole spending authority. Any earlier
statement that an issuer-gated type script alone could revoke an attendee-locked
ticket was incorrect.

Consequences:

- **Direct attendee ownership** and **issuer-side on-chain cancellation** are in
  tension. Choose one mechanism:
  - **A. Direct attendee lock + off-chain/registry lifecycle** (recommended for
    the MVP). The ticket Cell is immutable and non-spendable; cancellation,
    revocation, and check-in are authoritative off-chain, optionally committed
    to an issuer-owned registry Cell. On-chain capacity is not reclaimed.
  - **B. Dual-authority ticket lock + type script** (future). A custom lock bound
    to the attendee and issuer allows either to spend; the type script enforces
    the lifecycle. This is the only way to reclaim capacity or change state
    on-chain, and it is significantly more work (it must verify the attendee's
    JoyID/secp256r1 signature and the issuer's signature).
  - **C. Issuer-held ticket with attendee binding in data.** Rejected: the
    attendee does not truly own the Cell.

ADR-0010 records this decision. The MVP uses **A**; **B** requires separate
approval.

## 4. Ticket Cell

### 4.1 Type script args

```text
args (96 bytes):
  [0..32)   type_id              // canonical Type ID of this Cell
  [32..64)  recipient_lock_hash  // blake2b-256 hash of the attendee lock script
  [64..96)  issuer_lock_hash     // blake2b-256 hash of Reune's issuer lock script
```

- `type_id` makes the ticket a unique singleton.
- `recipient_lock_hash` binds the ticket to the attendee and lets an observer
  check the output lock.
- `issuer_lock_hash` lets the type script require an issuer-authorized input at
  mint, closing the "anyone can mint" hole.

The ticket **lock** is the attendee's connected lock script (the same hash as
`recipient_lock_hash`). The type script pins it at mint.

### 4.2 Data

Fixed, versioned, Molecule-encoded struct:

```text
version:        u8
event_id:       [u8; 32]   // hash of the off-chain event UUID
ticket_type_id: [u8; 16]   // hash/truncation of the off-chain ticket-type UUID
ticket_uid:     [u8; 32]   // random unique ticket identity
issued_at:      u64        // Unix seconds
metadata_hash:  [u8; 32]   // hash of off-chain metadata (name, date, venue)
```

No name, email, phone, or other PII. The wallet address is in the lock script,
which is public anyway. `metadata_hash` proves the displayed event/ticket
metadata matches the issuance record without putting text on-chain.

The Cell data is **immutable**. Do not encode a mutable status here; the Cell is
the issuance proof. Lifecycle state lives off-chain (and optionally in a
registry Cell).

### 4.3 Capacity

Roughly:

```text
8 (capacity)
+ lock script (code hash 32 + hash type 1 + args)
+ type script (code hash 32 + hash type 1 + args 96)
+ data (~121 bytes)
+ safety margin
```

Allocate a fixed ticket capacity (for example 400–500 CKB on testnet) from the
issuer wallet. The exact value is computed and tested at build time. Because the
ticket is non-spendable in the MVP, this capacity stays locked; cancellation
does **not** reclaim it on-chain (see §6). Size the demo inventory accordingly.

## 5. Type script rules (MVP, option A)

The script enforces issuance authority and non-transferability. It does **not**
verify payment and does **not** implement on-chain lifecycle (option A).

```text
validate(args, inputs, outputs):
  require args.len == 96
  type_id, recipient_hash, issuer_hash = split(args)

  group_inputs  = cells in inputs  whose type has this code hash/hash type
  group_outputs = cells in outputs whose type has this code hash/hash type

  if group_inputs is not empty:
      // Any attempt to spend an existing ticket is a transfer/burn/consume.
      // Option A rejects all of them; lifecycle is off-chain/registry.
      return ERROR_NOT_TRANSFERABLE

  // Mint path
  require group_outputs.len == 1
  output = group_outputs[0]

  // Canonical Type ID over the first CellInput and the output index.
  computed_id = blake2b_ckb_default(first_input_serialized || output_index_u64_le)
  require type_id == computed_id

  // The ticket must be locked to the committed recipient.
  require output.lock_hash == recipient_hash

  // Only the issuer can authorize a mint.
  require exists input in inputs where input.lock_hash == issuer_hash

  return OK
```

Implementation rules:

- Use a standard secp256k1/OmniLock issuer lock with a real signature
  requirement. An anyone-can-pay issuer lock would defeat the mint gate.
- Reject malformed args, duplicate group outputs, and any group input.
- Keep the script small; avoid parsing data unless needed. Data is verified
  off-chain against the backend record.
- The script is immutable for the MVP. If a bug is found, deploy a new code hash
  and migrate; do not pretend old tickets are the new asset.

### 5.1 Why reject all spends in the MVP

- It guarantees non-transferability with the smallest, most testable script.
- It avoids claiming an on-chain cancellation that the attendee's lock cannot
  authorize.
- Cancellation/consumption still have a defined mechanism (§6), just not by
  spending the ticket Cell.

## 6. Lifecycle: cancellation, revocation, consumption

The backend is authoritative for operational state. The ticket Cell proves
issuance and ownership; it is not mutated for ordinary check-in.

### 6.1 Off-chain state (authoritative)

Ticket status:

```text
PENDING_ISSUANCE -> SUBMITTING -> ISSUED
ISSUED -> CHECKED_IN        // valid one-time redemption
ISSUED -> CANCELLED         // organizer/operator cancellation or revocation
SUBMITTING -> ISSUANCE_FAILED -> SUBMITTING (retry)
ISSUANCE_FAILED -> CANCELLED
```

Rules:

- `CHECKED_IN` is recorded atomically in PostgreSQL with a unique `ticket_id`.
- `CANCELLED` marks the ticket invalid for admission and releases/reuses the
  inventory slot. The on-chain Cell is **not** spent; it remains a revoked
  artifact.
- Cancellation and re-issuance are auditable: who cancelled, why, when, and the
  replacement ticket (if any).
- A cancelled ticket cannot be checked in; the scanner rejects it.
- A consumed/checked-in ticket cannot be re-issued unless the operator explicitly
  cancels it first (documented procedure).

**Inventory recovery:** cancel the ticket, transition the order to `CANCELLED`
(or `PAID_UNFULFILLED` if money was taken), release/reuse the inventory slot, and
issue a new ticket to the new attendee if applicable. This satisfies "a ticket
must not permanently lock inventory" at the product level. The old CKB Cell's
capacity remains locked; that is a documented testnet limitation, not inventory.

### 6.2 Optional issuer registry (hardening)

To make cancellation/consumption publicly verifiable without spending the
ticket, Reune may maintain an issuer-owned **ticket registry** Cell:

- One registry Cell per event (or a sharded set), locked to the issuer.
- Data: a versioned map/accumulator of `ticket_uid -> state` (ISSUED / CONSUMED /
  CANCELLED) or a revocation list.
- Registry type script: only the issuer may update it; transitions are
  append-only/versioned; readers can verify the latest state.
- The app checks the registry (or the DB, which is authoritative) before
  honoring a ticket.

This is optional for the MVP. It does not reclaim ticket capacity. It is the
smallest way to get on-chain-verifiable lifecycle without a dual-authority lock.

### 6.3 Future option B: dual-authority lock

If on-chain cancellation/consumption or capacity reclamation is required:

- Ticket lock args: `attendee_lock_hash` + `issuer_lock_hash`.
- Ticket lock script allows a spend if the attendee **or** the issuer
  authorizes.
- Ticket type script enforces:
  - no transfer: output ticket must keep the same `type_id` and recipient;
  - cancel/revoke: no ticket output, issuer input present (burn);
  - consume: one output per input, same `type_id`/recipient, a status transition,
    issuer input present;
  - duplicate outputs rejected.
- Cost: implement and audit signature verification for the attendee's JoyID
  (secp256r1) and the issuer (secp256k1); more script surface and risk. Requires
  approval and is out of scope for the MVP.

## 7. Issuance flow

```mermaid
sequenceDiagram
    participant API as Reune API
    participant ISS as CKB issuer worker
    participant RPC as CKB testnet RPC
    participant DB as PostgreSQL

    API->>DB: Ticket PENDING_ISSUANCE + issuance job
    ISS->>DB: Claim job (one lease per ticket)
    ISS->>ISS: Build tx: issuer inputs, ticket output, change
    ISS->>ISS: Set type args (type_id, recipient, issuer)
    ISS->>ISS: Sign with issuer key
    ISS->>DB: Persist signed raw tx + expected type args (SIGNED)
    ISS->>RPC: send_transaction
    RPC-->>ISS: tx hash
    ISS->>DB: Attempt SUBMITTED + tx hash
    loop until terminal
        ISS->>RPC: get_transaction(tx hash)
        RPC-->>ISS: pending / proposed / committed / rejected
    end
    alt committed and matching live Cell
        ISS->>DB: Ticket ISSUED + outpoint; Order TICKET_ISSUED
    else rejected or inputs spent
        ISS->>DB: Attempt FAILED; rebuild only if the old tx is invalid
    end
```

### 7.1 Transaction construction

- Inputs: issuer wallet Cells with enough capacity for the ticket + fee + change.
- Outputs: exactly one ticket output at a known index, plus change.
- Ticket output: lock = attendee lock script; type = ticket type script; data =
  the versioned struct; capacity = fixed ticket capacity.
- Cell deps: ticket type script deployment + issuer lock deps.
- Witnesses: issuer signature(s) only. The attendee does not sign issuance.
- Compute `type_id` from the first `CellInput` and the chosen output index. If
  the transaction is rebuilt with different inputs/index, the args change; store
  the expected args with the attempt.

### 7.2 Idempotency and duplicate prevention

1. One issuance worker/lease per ticket (`SELECT ... FOR UPDATE SKIP LOCKED` or an
   advisory lock).
2. Persist the signed raw transaction and expected type args **before**
   broadcasting.
3. While the old transaction is still valid, rebroadcast the same bytes; do not
   rebuild.
4. Rebuild only after the old transaction is definitively invalid and no Cell
   with the expected type args exists on-chain.
5. Before marking issued, query for the expected type args/outpoint and verify
   the Cell is live and locked to the recipient.
6. Keep a unique constraint on `issuance_tx_hash` and one ticket identity per
   order.

A chain scan for the expected type args is the final backstop. If a duplicate is
detected, stop issuance, alert, and require operator review.

### 7.3 Confirmation

Do not treat `send_transaction` as issuance. Require:

- transaction status `committed`;
- a live Cell at the expected outpoint with the expected type code hash/args,
  lock hash, and data;
- optionally N additional confirmations (e.g., 3–6) before the UI calls the
  ticket final.

If a reorg removes the Cell, mark the ticket `ISSUANCE_FAILED`, do not issue a
second ticket until reconciliation proves the first is invalid, and retry.

## 8. Ownership verification

For attendee display and scanner checks:

1. Fetch Cells by the attendee's lock script + ticket type code hash.
2. For each candidate, verify:
   - type code hash and hash type match the deployed ticket script;
   - args match the stored ticket identity (type ID, recipient, issuer);
   - the issuer lock hash in args equals the pinned Reune issuer lock hash, not
     just any issuer hash supplied by the minter;
   - output lock hash equals the attendee's lock hash;
   - data decodes and matches the stored identifiers and `metadata_hash`;
   - the outpoint matches the issuance record;
   - the Cell is live.
3. Optionally fetch the mint transaction and verify it consumed an issuer input.
4. Link the ticket to the mint transaction in the UI.

The backend is still the source of truth for order/payment/check-in state. A
valid-looking Cell that is not in Reune's issuance ledger is not a Reune ticket.

## 9. Check-in relationship

- QR payload: `ticket_uid`, `event_id`, `order_id`, `expires_at`, `nonce`, and a
  server-side signature (HMAC or Ed25519). No PII.
- Scanner posts the token over an organizer session. The API verifies signature,
  event, expiry, ticket status `ISSUED`, and one-time redemption.
- Check-in is recorded once with a unique constraint on `ticket_id`; the second
  scan is rejected.
- The API may re-check the Cell's liveness/outpoint (read-only) but does not write
  to CKB per scan.
- A cancelled/revoked ticket is rejected even if the Cell still exists.
- Static QR is approved for the MVP; rotating tokens are future hardening
  (ADR-0008).

## 10. Privacy

- On-chain: event hash, ticket-type hash, ticket UID, timestamp, metadata hash,
  recipient lock hash, issuer lock hash. No PII.
- Off-chain: wallet address, order, payment hash, ticket record, check-in time.
- Logs must not contain wallet signatures, preimages, private keys, or tokens.

## 11. Deployment

1. Implement the type script in Rust `no_std` with `ckb-std`.
2. Unit-test args parsing, mint authorization, Type ID derivation, recipient
   binding, and spend rejection.
3. Integration-test on a local devnet: valid mint succeeds; non-issuer mint
   fails; transfer fails; wrong recipient fails; duplicate/malformed args fail.
4. If the optional registry is built, test its issuer-only update and read path.
5. Deploy to testnet; record code hash, hash type, dep group/outpoint, and the
   issuer lock hash.
6. Freeze the deployment. Store the manifest in the repo (not a secret).
7. Verify with a canary ticket before the demo.

**Needs validation:** exact CKB script tooling and deployment path (OffCKB,
`ckb-cli`, or a template), and the exact capacity/fee values.

## 12. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Type script bug allows transfer | Non-transferability broken | Unit/integration tests, devnet canary, small script, review |
| Issuer gate omitted | Anyone can mint fake tickets | Require issuer input; test non-issuer mint fails |
| Type ID derivation wrong | Invalid/duplicate identities | Follow canonical formula; test against CKB behavior |
| Rebuild after ambiguous submit | Double issuance | Persist signed tx before broadcast; rebroadcast; chain backstop |
| Reorg after `committed` | Ticket disappears | Confirmation window + reconciliation + retry |
| Capacity exhaustion | Issuance fails | Fund issuer wallet; monitor; fixed budget |
| Non-spendable capacity locked | Testnet capacity not reclaimed | Accept for MVP; document; option B for reclamation |
| No on-chain cancellation | Cannot burn attendee Cell | Off-chain/registry lifecycle (option A); option B future |
| Attendee address change | Ticket bound to old address | Confirm address + wallet-signed checkout intent |
| On-chain metadata leaks | Privacy | Hash metadata; no PII |

## 13. Acceptance tests

- Valid mint: issuer input, one output, correct Type ID, correct recipient,
  correct data → accepted.
- Non-issuer mint: no issuer input → rejected.
- Transfer: input with ticket type → rejected.
- Wrong recipient: output lock hash ≠ args recipient → rejected.
- Malformed args: wrong length / wrong Type ID → rejected.
- Duplicate output: two ticket outputs → rejected.
- Issuance retry: same signed tx rebroadcast → one Cell.
- Rebuild after invalidation: no duplicate Cell.
- Reorg simulation: ticket marked failed and reconciled, not silently accepted.
- Ownership query: only the recipient's live Cell is shown; forged/foreign Cells
  are not treated as Reune tickets.
- Cancellation: a `CANCELLED` ticket is rejected at check-in and its inventory
  slot is reusable; the Cell is not spent.
- Consumption: the first check-in succeeds; the second is rejected; a cancelled
  ticket cannot be checked in.
