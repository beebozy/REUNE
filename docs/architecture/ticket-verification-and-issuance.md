# Ticket Verification, Issuance, and Funding

> Status: **verification layer implemented and tested** in
> `apps/api/src/ticket/`; database constraints and the issuance worker are
> **specified here but not yet implemented**. The ticket script is still not
> deployed. This document does not change ADR-0002 or ADR-0010.

This is the backend contract that complements
`docs/architecture/ckb-ticket-design.md` and
`docs/architecture/database-design.md`. Where this document is stricter, the
stricter rule is required for MVP correctness.

## 1. Assets: what the ticket can be paid with

### 1.1 Current decision

Native CKB on testnet (`Fibt`) is the default and currently the only enabled
payment asset; all amounts are integer shannons. ADR-0011 (approved 2026-12-17)
extends the payment asset scope to an operator-controlled allow-list of testnet
UDTs **without deploying or changing the ticket contract**: the ticket type
script, args, and 121-byte payload are identical regardless of payment asset,
because the payment asset is ledger data, not ticket data. UDTs remain disabled
behind `UDT_ENABLED=false` until V13 channel/invoice/settlement validation passes
and an asset is explicitly registered/enabled. RGB, RGB++, mainnet, and
real-value stablecoins remain out of scope.

Two different assets are easy to confuse:

| Concern | Asset | Notes |
|---|---|---|
| Ticket **payment** | CKB (`Fibt`) in the MVP | What the attendee pays over Fiber |
| Ticket **Cell capacity** | Always CKB | Occupied capacity is a CKB protocol cost, independent of the payment asset |

Even if a ticket were paid in a stablecoin later, the issuer still spends CKB to
create the ticket Cell. The 313 CKB minimum does not disappear.

### 1.2 What Fiber actually supports

Fiber supports native CKB and **UDT** assets. The LSP SDK models this with
`funding_udt_type_script` and `udtTypeScript`; a network/asset profile selects
one currency and an optional UDT type script. A channel is **asset-specific**:
a CKB-funded channel cannot route a UDT invoice, and a RUSD channel cannot pay a
CKB invoice. The merchant and LSP need inbound liquidity in the same asset as
the invoice.

"RGB" and "RGB++" are not the same thing:

- **RGB** is a Bitcoin-side protocol. It is not supported by this CKB/Fiber
  stack and is out of scope.
- **RGB++ assets on CKB** are represented as CKB assets (typically xUDT/UDT).
  They can be modeled as a UDT **if** the asset exists on the target network and
  the LSP/merchant Fiber nodes support that UDT type script.

So "support RUSD and other configured assets" is possible in principle, but it
is a product and liquidity feature, not a boolean config flag. It requires:

1. An asset registry (network, kind, currency code, UDT type script, decimals).
2. Per-asset pricing on ticket types, with integer units and no floating-point
   conversion.
3. An invoice currency equal to the selected asset.
4. Asset-specific merchant/LSP channels with enough inbound liquidity.
5. Per-asset payment verification and reconciliation.
6. A policy for stablecoin pricing (if the price is pegged to USD, an oracle or
   operator-set rate is new scope and new risk).

### 1.3 Approved expansion (gated) and implemented seams

Native CKB remains the default and currently the only enabled asset. ADR-0011
(approved 2026-12-17) allows an operator-controlled testnet UDT allow-list with
**no new ticket contract deployment/change**, but UDTs stay disabled until V13
passes and an asset is explicitly registered/enabled. The **seams** are already
in the schema so an asset can be added without rewriting the ledger:

- an `assets` registry (network, kind, symbol, decimals, UDT type script);
- `orders.asset_id` and `payments.asset_id`;
- a `ticket_type_prices(ticket_type_id, asset_id, unit_amount)` table in place of
  a single `price_shannons` column.

ADR-0011 (approved 2026-12-17) authorizes an operator-controlled allow-list of
testnet UDTs on top of native CKB with no new ticket contract deployment/change;
`docs/architecture/multi-asset-payments.md` is the canonical design and change
checklist. Native CKB remains the default. Do not claim support for any specific
UDT until a target testnet asset is selected and its channel, invoice,
settlement, and ticket-issuance path passes end-to-end (V13) on testnet.

## 2. What counts as an official Reune ticket

A Cell is an official Reune ticket **only if every check below passes**. The
implementation is `verifyOfficialTicket` in `apps/api/src/ticket/verify.ts`.

| # | Check | Failure code |
|---|---|---|
| 1 | Deployment network matches the request network | `UNKNOWN_NETWORK` |
| 2 | Deployment status is `active` or `retired` (not `candidate`, `rejected`, or `revoked`) | `DEPLOYMENT_NOT_ACTIVE` |
| 3 | Type code hash equals a known deployment | `UNKNOWN_CODE_HASH` |
| 4 | Type hash type equals the deployment | `UNKNOWN_HASH_TYPE` |
| 5 | Type args are exactly 96 bytes | `INVALID_TYPE_ARGS` |
| 6 | Type args equal the stored expected args | `TYPE_ARGS_MISMATCH` |
| 7 | Args issuer equals the deployment's pinned issuer | `UNKNOWN_ISSUER` |
| 8 | Args recipient equals the ledger recipient | `RECIPIENT_MISMATCH` |
| 9 | Output lock hash equals the ledger recipient | `RECIPIENT_MISMATCH` |
| 10 | Outpoint and mint tx hash equal the ledger record | `OUTPOINT_MISMATCH` |
| 11 | Data is exactly 121 bytes and version 1 | `INVALID_DATA` / `UNSUPPORTED_DATA_VERSION` |
| 12 | Event, ticket type, ticket UID, metadata hash match the ledger | `DATA_MISMATCH` |
| 13 | Issuance timestamp is plausible | `INVALID_ISSUED_AT` |
| 14 | Cell is live | `NOT_LIVE` |
| 15 | Transaction is committed | `NOT_COMMITTED` |
| 16 | Confirmation policy is met | `INSUFFICIENT_CONFIRMATIONS` |

**Unknown code hash or issuer is rejected at checks 3 and 7.** A Cell with a
valid-looking type script but an issuer hash that is not Reune's pinned issuer
must never be shown as an official ticket, even if the type script accepted the
mint. This is the application-level pinning the script cannot do: the script
only sees the attacker-controlled `issuer_lock_hash` in its args.

The database mirrors the allow-list:

```sql
CREATE TABLE ticket_script_deployments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  network text NOT NULL CHECK (network IN ('devnet','testnet')),
  label text NOT NULL,
  status text NOT NULL CHECK (status IN ('candidate','active','retired','rejected','revoked')),
  code_hash bytea NOT NULL CHECK (octet_length(code_hash) = 32),
  hash_type text NOT NULL CHECK (hash_type IN ('data','data1','data2','type')),
  dep_tx_hash bytea NOT NULL CHECK (octet_length(dep_tx_hash) = 32),
  dep_index int NOT NULL CHECK (dep_index >= 0),
  issuer_lock_hash bytea NOT NULL CHECK (octet_length(issuer_lock_hash) = 32),
  activated_at timestamptz,
  retired_at timestamptz,
  approved_by text,
  UNIQUE (network, code_hash, hash_type),
  CHECK (status <> 'active' OR activated_at IS NOT NULL)
);

CREATE UNIQUE INDEX one_active_ticket_deployment
  ON ticket_script_deployments (network)
  WHERE status = 'active';
```

`tickets.deployment_id` must reference the deployment used at issuance.

Deployment status policy:

- `candidate` — canary only; `verifyCanaryTicket` may inspect its output, but
  `verifyOfficialTicket` rejects it and it is never shown to users.
- `active` — new issuance and recognition allowed.
- `retired` — no new issuance, but existing ledger tickets remain recognized.
- `rejected` — failed canary; never recognized.
- `revoked` — security failure; no issuance and no recognition. Existing ledger
  tickets require an explicit migration/reissue decision.

Retired is deliberately still recognized so a planned migration does not
invalidate already sold tickets. `candidate`, `rejected`, and `revoked` are not
recognized. An unknown hash or issuer is never recognized.

## 3. How the 121-byte payload is validated

The script does not parse data. The backend does. Layout:

```text
version          u8          [0, 1)
event_id         [u8; 32]    [1, 33)
ticket_type_id   [u8; 16]    [33, 49)
ticket_uid       [u8; 32]    [49, 81)
issued_at        u64 LE      [81, 89)
metadata_hash    [u8; 32]    [89, 121)
```

Validation is ordered and fails closed:

1. **Exact length.** 121 bytes. Extra or missing bytes are rejected; do not
   accept a prefix.
2. **Version.** Must be `1`. Unknown versions are rejected, not guessed.
3. **Decode fixed offsets.** No variable-length fields, so there is no parser
   ambiguity.
4. **Bind to the ledger.** `event_id`, `ticket_type_id`, `ticket_uid`, and
   `metadata_hash` must equal the stored issuance record.
5. **Bind to args.** The 96-byte args must be exactly the stored expected args.
   The type ID, recipient lock hash, and issuer lock hash all come from there.
6. **Bind to ownership.** The output lock hash must equal the args recipient and
   the ledger recipient.
7. **Bind to the mint.** The outpoint and mint transaction hash must equal the
   ledger record.
8. **Bind to metadata.** `metadata_hash` is
   `blake2b-256("ckb-default-hash", canonical_json_bytes)` over canonical
   metadata (RFC 8785 JCS: sorted keys, UTF-8, no insignificant whitespace).
   `metadataHashFromCanonicalJson` in `payload.ts` is the reference helper. The
   issuance record stores the canonical metadata or its hash; recompute and
   compare before display.
9. **Bind to chain state.** The Cell must be live, the transaction committed,
   and the confirmation policy met.
10. **Optional hardening.** Fetch the mint transaction and confirm it consumed
    an input locked to the pinned issuer. This is a read-only check and does not
    change the Cell.

The timestamp check is a sanity bound, not an event-time rule: `issued_at` must
be greater than zero and not more than the allowed clock skew into the future.

No name, email, phone, or other PII is part of the payload. `metadata_hash`
commits to off-chain display metadata without putting it on-chain.

## 4. One ticket per paid order

The guarantee has three layers: database constraints, idempotent transitions,
and a chain backstop. The backend spine is not implemented yet; these are the
required invariants for it.

### 4.1 Constraints

```sql
-- MVP: one ticket per order.
ALTER TABLE orders
  ADD CONSTRAINT orders_mvp_quantity_one CHECK (quantity = 1);

-- At most one payment per order.
ALTER TABLE payments
  ADD CONSTRAINT payments_one_per_order UNIQUE (order_id);

-- At most one ticket row per order.
CREATE UNIQUE INDEX tickets_one_per_order ON tickets (order_id);
ALTER TABLE tickets
  ADD CONSTRAINT tickets_mvp_serial_one CHECK (serial = 1);

-- One ticket per ticket UID.
ALTER TABLE tickets
  ADD CONSTRAINT tickets_ticket_uid_key UNIQUE (ticket_uid);

-- One issuance transaction cannot produce two tickets.
ALTER TABLE tickets
  ADD CONSTRAINT tickets_issuance_tx_hash_key UNIQUE (issuance_tx_hash);

-- At most one non-terminal issuance attempt per ticket.
CREATE UNIQUE INDEX ticket_issuance_one_active_attempt
  ON ticket_issuance_attempts (ticket_id)
  WHERE status IN ('BUILT', 'SIGNED', 'SUBMITTED');
```

`UNIQUE (issuance_tx_hash)` on a nullable column is allowed in PostgreSQL:
multiple `NULL`s do not conflict, but two non-null equal hashes do.

`unique(order_id, serial)` from the current design permits a second ticket with
`serial = 2`. For the MVP's "one ticket per paid order", use `unique(order_id)`
and `serial = 1`. If multi-ticket orders are approved later, replace it with
`unique(order_id, serial)` and add `quantity = serial` consistency.

### 4.2 Idempotent paid → ticket transition

The merchant-side `Paid` event is the trigger, not a browser callback. The
transition runs in one transaction:

```sql
BEGIN;

SELECT * FROM orders WHERE id = $1 FOR UPDATE;
SELECT * FROM payments WHERE order_id = $1 FOR UPDATE;

-- Verify payment_hash, amount, and merchant-side terminal state first.

UPDATE orders
SET status = 'PAID', paid_at = now()
WHERE id = $1 AND status IN ('RESERVED', 'PAYMENT_PENDING')
RETURNING id;

-- If the UPDATE returned no row, the order was already processed. Do not
-- insert a second ticket and do not enqueue a second issuance.

INSERT INTO tickets (
  order_id, event_id, ticket_type_id, deployment_id, serial, ticket_uid,
  status, recipient_address, recipient_lock_hash
) VALUES (
  $1, $2, $3, $4, 1, $5,
  'PENDING_ISSUANCE', $6, $7
)
ON CONFLICT (order_id) DO NOTHING
RETURNING id;

-- Only if a ticket row was inserted:
INSERT INTO jobs (type, status, payload, run_at, max_attempts)
VALUES ('ISSUE_TICKET', 'PENDING', jsonb_build_object('ticket_id', $8), now(), 5);

COMMIT;
```

Why this is safe under duplicate callbacks:

- `orders` row lock serializes concurrent `Paid` handlers.
- The status predicate makes the transition happen at most once.
- `payments` uniqueness prevents two payments for one order.
- `tickets_one_per_order` is the final guard if application logic is wrong.
- `ON CONFLICT DO NOTHING` turns a retry into a read, not a second ticket.

Order creation uses the same pattern. `idempotency_keys` has
`unique (user_id, scope, key)`; a repeated key with the same `request_hash`
returns the original response, and a different payload returns `409 Conflict`.
The reservation transaction writes the idempotency row in the same transaction
as the order, so it cannot succeed without the order (or vice versa).

### 4.3 Issuance retries

1. Claim one ticket with `FOR UPDATE SKIP LOCKED`.
2. Insert a `BUILT` attempt; move the ticket to `SUBMITTING`.
3. Build and sign outside the database transaction.
4. Persist the signed raw transaction and expected type args **before**
   broadcasting.
5. Broadcast; persist the tx hash.
6. On retry, rebroadcast the same bytes while the transaction is still valid.
   Do not build a second transaction.
7. Rebuild only after the old transaction is definitively invalid and no Cell
   with the expected outpoint/type args exists.
8. Before `ISSUED`, run `verifyOfficialTicket` against the live Cell.
9. If a second Cell with the same `ticket_uid` appears at a different outpoint,
   stop, alert, and require operator review. Only the ledger outpoint is
   official, but the duplicate indicates a bug or an attack.

The signed transaction contains no private key. It is operational data; encrypt
it at rest if policy requires it.

## 5. Funding requirements

The wallets are separate and must not be conflated.

| Wallet | What it funds | What it must hold | Not the same as |
|---|---|---|---|
| Attendee JoyID wallet | Fiber channel local balance + routing fees | CKB on-chain for funding; CKB in-channel to pay | Issuer; ticket capacity does not come from here |
| Issuer wallet | Ticket Cell capacity + issuance tx fees | CKB, server-side signing key, encrypted | Merchant Fiber node wallet |
| Merchant Fiber node | Receiving channel liquidity | Inbound (`remoteBalance`) in the payment asset; CKB for channel operations | Issuer wallet; received balance is not spendable issuance capacity |
| Hosted LSP | Connectivity and channel infrastructure | Node operating funds; no user keys | Custodial wallet; does not hold attendee or issuer keys |

### 5.1 Issuer

At 313 CKB per ticket for the observed JoyID lock, a batch of `N` tickets needs
approximately:

```text
N × 313 CKB
+ issuance transaction fees
+ change/output reserve
+ safety buffer
```

For 100 tickets that is 31,300 CKB plus fees and a buffer. Capacity is **not
reclaimed** after cancellation or check-in under ADR-0010 option A. Budget the
issuer wallet as a consumable cost, not a recyclable balance.

The issuer key must be a real signature-requiring lock, held server-side, and
never sent to the browser, the merchant node, or the LSP.

### 5.2 Attendee

The attendee needs:

- enough **local balance in the Fiber channel** to pay the ticket price and
  routing fees;
- enough **on-chain CKB** to open/fund that channel and pay on-chain fees.

Receiving the ticket Cell does **not** require attendee capacity; the issuer
funds it. The 120,000 CKB observed in the JoyID wallet is not automatically
spendable over Fiber: it must be moved into a channel, and channel reserves may
reduce what is usable. Do not show "available to pay" from the on-chain balance
alone.

### 5.3 Merchant and LSP

The merchant needs inbound liquidity equal to expected sales in the invoice
asset. Payments received in a channel are not immediately available to the
issuer wallet. If the business wants sales proceeds to fund issuance, that
requires an explicit channel close/settlement and sweep process, with a liquidity
plan; do not assume it happens automatically.

The LSP is infrastructure. It must not be treated as a custodial wallet and must
not be assumed to hold attendee or issuer private keys.

## 6. Open decisions

1. **Metadata hash canonicalization.** This document uses CKB blake2b-256 over
   RFC 8785 canonical JSON. Approve it formally or choose another scheme before
   issuance records are created.
2. **One ticket per order vs. quantity.** The MVP is one. A future quantity > 1
   changes the ticket uniqueness constraint and the issuance fan-out.
3. **Issuer pinning.** Application-level pinning is implemented. Compiling the
   issuer hash into the script would make it on-chain-enforced but requires a
   design change and a new deployment.
4. **Asset expansion.** ADR-0011 (approved 2026-12-17, gated by V13) and
   `docs/architecture/multi-asset-payments.md` define the operator-controlled
   testnet UDT allow-list, asset registry, asset-scoped channels, pricing, and
   phased rollout without changing/deploying a new ticket contract. Native CKB
   remains the default; no UDT is enabled until V13 passes and the asset is
   explicitly registered/enabled with `UDT_ENABLED=true`.
5. **Confirmation depth.** The canary uses 3 confirmations; the production
   policy is a separate operational decision.
