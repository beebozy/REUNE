# Database Design

> Target: PostgreSQL. This schema is proposed; implementation may use an ORM but
> the constraints below are required for correctness.

## 1. Principles

- Money is stored as integer shannons (`bigint`), never floating point.
- Inventory is protected by row locks and database check constraints.
- Payment state and ticket issuance state are separate.
- Every externally retryable operation has an idempotency key or a unique
  constraint.
- On-chain identifiers are stored exactly (tx hash, outpoint, code hash, args).
- No plaintext private keys, tenant tokens, preimages, or PII in the database.
  Merchant SDK signer records may be stored encrypted with an external root key
  (§3.14).

## 2. ER diagram

```mermaid
erDiagram
    users ||--o{ orders : places
    users ||--o{ lsp_tenants : owns
    users ||--o{ idempotency_keys : uses
    events ||--o{ ticket_types : defines
    events ||--o{ orders : receives
    events ||--o{ check_ins : records
    ticket_types ||--o{ orders : selected
    ticket_types ||--o{ tickets : issues
    orders ||--|| payments : has
    orders ||--o{ tickets : yields
    tickets ||--o{ ticket_issuance_attempts : attempts
    tickets ||--o| check_ins : redeemed_by

    users {
        uuid id PK
        text primary_address
        bytea primary_lock_hash
        timestamptz created_at
    }
    events {
        uuid id PK
        uuid organizer_user_id FK
        text title
        text slug
        text status
        timestamptz starts_at
        timestamptz ends_at
    }
    ticket_types {
        uuid id PK
        uuid event_id FK
        text name
        bigint price_shannons
        int capacity
        int reserved
        int sold
        text status
    }
    orders {
        uuid id PK
        uuid user_id FK
        uuid event_id FK
        uuid ticket_type_id FK
        int quantity
        bigint total_shannons
        text status
        text payment_hash
        bytea recipient_lock_hash
        timestamptz reservation_expires_at
    }
    payments {
        uuid id PK
        uuid order_id FK
        text payment_hash
        text invoice
        bigint amount_shannons
        text status
        timestamptz settled_at
    }
    tickets {
        uuid id PK
        uuid order_id FK
        uuid event_id FK
        uuid ticket_type_id FK
        bytea ticket_uid
        text status
        bytea recipient_lock_hash
        bytea issuance_tx_hash
        bytea ckb_outpoint_tx_hash
        int ckb_outpoint_index
        timestamptz cancelled_at
    }
    check_ins {
        uuid id PK
        uuid ticket_id FK
        uuid event_id FK
        timestamptz checked_in_at
    }
    jobs {
        uuid id PK
        text type
        text status
        jsonb payload
        timestamptz run_at
    }
    merchant_sdk_records {
        text scope PK
        text key PK
        bytea value
        bigint version
    }
    merchant_sdk_locks {
        text name PK
        text owner
        bigint version
        timestamptz expires_at
    }
```

## 3. Tables

> **Implementation note (UDT disabled).** The committed initial migration is a
> greenfield subset that includes the multi-asset seams: `assets`,
> `ticket_type_prices`, `orders.asset_id` / `unit_price_units` / `total_units`,
> and `payments.asset_id` / `amount_units` with a composite FK enforcing that a
> payment uses its order's asset. Native CKB is the only seeded and enabled asset.
> Native CKB remains the default and only seeded/enabled asset; ADR-0011
> (approved 2026-12-17) permits an operator-controlled testnet UDT allow-list
> behind `UDT_ENABLED` without changing the ticket contract. `price_shannons` /
> `amount_shannons` describe the earlier logical model; the physical schema uses
> `*_units`/`asset_id`. Auth, check-in, job, and merchant SDK tables were added
> in subsequent migrations.

### 3.1 `users`

| Column | Type | Constraints |
|---|---|---|
| `id` | `uuid` | PK, default `gen_random_uuid()` |
| `primary_address` | `text` | not null, unique |
| `primary_lock_hash` | `bytea` | not null, unique, `octet_length = 32` |
| `display_name` | `text` | null; no PII required for MVP |
| `created_at` | `timestamptz` | not null, default `now()` |
| `updated_at` | `timestamptz` | not null, default `now()` |

A wallet login creates or returns a user. Re-login with a different wallet is a
different user in the MVP; do not silently merge identities.

### 3.2 `auth_challenges`

| Column | Type | Constraints |
|---|---|---|
| `id` | `uuid` | PK |
| `address` | `text` | not null |
| `nonce` | `text` | not null, unique |
| `message` | `text` | not null |
| `expires_at` | `timestamptz` | not null |
| `used_at` | `timestamptz` | null |
| `created_at` | `timestamptz` | not null |

Index: `(expires_at)`. A nonce can be consumed once. Expired challenges are
periodically deleted.

### 3.3 `organizer_wallets`

| Column | Type | Constraints |
|---|---|---|
| `id` | `uuid` | PK |
| `lock_hash` | `bytea` | not null, unique, `octet_length = 32` |
| `label` | `text` | not null |
| `active` | `boolean` | not null, default true |
| `created_by` | `uuid` | null, FK `users(id)` |
| `created_at` | `timestamptz` | not null |

Only active organizer wallets can create/publish events and scan tickets.
Seeding is an operator action.

### 3.4 `events`

| Column | Type | Constraints |
|---|---|---|
| `id` | `uuid` | PK |
| `organizer_user_id` | `uuid` | not null, FK `users(id)` |
| `title` | `text` | not null, length 1–200 |
| `slug` | `text` | not null, unique |
| `description` | `text` | not null, default `''` |
| `venue` | `text` | not null |
| `starts_at` | `timestamptz` | not null |
| `ends_at` | `timestamptz` | not null, `ends_at > starts_at` |
| `timezone` | `text` | not null, default `'UTC'` |
| `status` | `text` | not null, check in `('DRAFT','PUBLISHED','CANCELLED','ENDED')` |
| `cover_url` | `text` | null |
| `created_at` | `timestamptz` | not null |
| `updated_at` | `timestamptz` | not null |

Indexes: `(status, starts_at)`, `(organizer_user_id)`.

### 3.5 `ticket_types`

| Column | Type | Constraints |
|---|---|---|
| `id` | `uuid` | PK |
| `event_id` | `uuid` | not null, FK `events(id)` |
| `name` | `text` | not null |
| `description` | `text` | not null, default `''` |
| `price_shannons` | `bigint` | not null, `> 0` |
| `capacity` | `int` | not null, `>= 0` |
| `reserved` | `int` | not null, default 0, `>= 0` |
| `sold` | `int` | not null, default 0, `>= 0` |
| `sales_start_at` | `timestamptz` | null |
| `sales_end_at` | `timestamptz` | null |
| `status` | `text` | not null, check in `('ACTIVE','PAUSED','SOLD_OUT')` |
| `version` | `int` | not null, default 0 |
| `created_at` | `timestamptz` | not null |
| `updated_at` | `timestamptz` | not null |

Constraints:

- `unique (event_id, name)`
- `check (reserved + sold <= capacity)`

Remaining inventory is `capacity - reserved - sold`. Do not maintain a separate
`remaining` column; it invites drift.

### 3.6 `orders`

| Column | Type | Constraints |
|---|---|---|
| `id` | `uuid` | PK |
| `user_id` | `uuid` | not null, FK `users(id)` |
| `event_id` | `uuid` | not null, FK `events(id)` |
| `ticket_type_id` | `uuid` | not null, FK `ticket_types(id)` |
| `quantity` | `int` | not null, default 1, `= 1` for MVP |
| `unit_price_shannons` | `bigint` | not null, `> 0` |
| `total_shannons` | `bigint` | not null, `= quantity * unit_price_shannons` |
| `status` | `text` | not null, check in `('RESERVED','PAYMENT_PENDING','PAID','TICKET_ISSUED','ISSUANCE_FAILED','PAID_UNFULFILLED','PAYMENT_FAILED','EXPIRED','CANCELLED')` |
| `payment_hash` | `text` | null, unique |
| `invoice` | `text` | null |
| `invoice_expires_at` | `timestamptz` | null |
| `reservation_expires_at` | `timestamptz` | not null |
| `recipient_address` | `text` | not null |
| `recipient_lock_hash` | `bytea` | not null, `octet_length = 32` |
| `checkout_intent` | `jsonb` | not null |
| `checkout_signature` | `text` | not null |
| `checkout_nonce` | `text` | not null, unique |
| `idempotency_key` | `text` | not null |
| `created_at` | `timestamptz` | not null |
| `updated_at` | `timestamptz` | not null |
| `paid_at` | `timestamptz` | null |
| `closed_at` | `timestamptz` | null |

Constraints/indexes:

- `unique (user_id, idempotency_key)`
- partial unique index on `(user_id, event_id)` where status is active
  (`RESERVED`, `PAYMENT_PENDING`, `PAID`, `ISSUANCE_FAILED`,
  `PAID_UNFULFILLED`)
- `(status, reservation_expires_at)` for the expiry job
- `(payment_hash)` for reconciliation
- `(event_id, status)` for reporting
- amount consistency check

### 3.7 `payments`

| Column | Type | Constraints |
|---|---|---|
| `id` | `uuid` | PK |
| `order_id` | `uuid` | not null, unique, FK `orders(id)` |
| `provider` | `text` | not null, default `'fiber'` |
| `payment_hash` | `text` | not null, unique |
| `invoice` | `text` | not null |
| `amount_shannons` | `bigint` | not null, `> 0` |
| `currency` | `text` | not null, default `'Fibt'` |
| `status` | `text` | not null, check in `('OPEN','RECEIVED','PAID','EXPIRED','CANCELLED')` |
| `fee_shannons` | `bigint` | null |
| `failure_reason` | `text` | null |
| `raw_status` | `text` | null |
| `settled_at` | `timestamptz` | null |
| `created_at` | `timestamptz` | not null |
| `updated_at` | `timestamptz` | not null |

One payment per order in the MVP. A retry creates a new order, not a second
payment on the same order. `(status, updated_at)` supports reconciliation.

### 3.8 `tickets`

| Column | Type | Constraints |
|---|---|---|
| `id` | `uuid` | PK |
| `order_id` | `uuid` | not null, FK `orders(id)` |
| `event_id` | `uuid` | not null, FK `events(id)` |
| `ticket_type_id` | `uuid` | not null, FK `ticket_types(id)` |
| `serial` | `int` | not null, default 1 |
| `ticket_uid` | `bytea` | not null, unique, `octet_length = 32` |
| `status` | `text` | not null, check in `('PENDING_ISSUANCE','SUBMITTING','ISSUED','ISSUANCE_FAILED','CHECKED_IN','CANCELLED')` |
| `recipient_address` | `text` | not null |
| `recipient_lock_hash` | `bytea` | not null, `octet_length = 32` |
| `type_code_hash` | `bytea` | null, `octet_length = 32` |
| `type_hash_type` | `text` | null |
| `type_args` | `bytea` | null |
| `issuance_tx_hash` | `bytea` | null, unique, `octet_length = 32` |
| `ckb_outpoint_tx_hash` | `bytea` | null, `octet_length = 32` |
| `ckb_outpoint_index` | `int` | null, `>= 0` |
| `issued_at` | `timestamptz` | null |
| `checked_in_at` | `timestamptz` | null |
| `cancelled_at` | `timestamptz` | null |
| `cancellation_reason` | `text` | null |
| `replaced_by_ticket_id` | `uuid` | null, FK `tickets(id)` |
| `created_at` | `timestamptz` | not null |
| `updated_at` | `timestamptz` | not null |

Constraints/indexes:

- `unique (order_id, serial)`
- `unique (issuance_tx_hash)` (nullable unique is allowed in PostgreSQL)
- `(recipient_lock_hash)` for ownership queries
- `(status, created_at)` for issuance retries
- `(event_id)` for reporting
- `check (status <> 'CANCELLED' OR cancelled_at IS NOT NULL)`

Cancellation/check-in are authoritative off-chain; the on-chain Cell is not
spent (ADR-0010). A `CANCELLED` ticket is invalid for admission and its inventory
slot is reusable. `CHECKED_IN` cannot be cancelled without an explicit operator
procedure.

### 3.9 `ticket_issuance_attempts`

| Column | Type | Constraints |
|---|---|---|
| `id` | `uuid` | PK |
| `ticket_id` | `uuid` | not null, FK `tickets(id)` |
| `attempt_no` | `int` | not null, `>= 1` |
| `status` | `text` | not null, check in `('BUILT','SIGNED','SUBMITTED','COMMITTED','FAILED')` |
| `tx_hash` | `bytea` | null, `octet_length = 32` |
| `expected_type_args` | `bytea` | null |
| `raw_signed_tx` | `text` | null (encrypted at rest if required) |
| `error` | `text` | null |
| `created_at` | `timestamptz` | not null |
| `updated_at` | `timestamptz` | not null |

`unique (ticket_id, attempt_no)`. Only one non-terminal attempt per ticket is
allowed; enforce with a partial unique index or a lease on the ticket row.

### 3.10 `check_ins`

| Column | Type | Constraints |
|---|---|---|
| `id` | `uuid` | PK |
| `ticket_id` | `uuid` | not null, unique, FK `tickets(id)` |
| `event_id` | `uuid` | not null, FK `events(id)` |
| `organizer_user_id` | `uuid` | not null, FK `users(id)` |
| `checked_in_at` | `timestamptz` | not null, default `now()` |
| `method` | `text` | not null, default `'qr'` |
| `qr_token_id` | `text` | null |
| `created_at` | `timestamptz` | not null |

The unique `ticket_id` is the double-redemption guard. Index
`(event_id, checked_in_at)` for counts.

### 3.11 `lsp_tenants`

| Column | Type | Constraints |
|---|---|---|
| `id` | `uuid` | PK |
| `user_id` | `uuid` | not null, unique, FK `users(id)` |
| `tenant_id` | `text` | not null, unique |
| `root_signer_pubkey` | `text` | not null |
| `invoice_pubkey` | `text` | null |
| `status` | `text` | not null, check in `('REGISTERED','ACTIVE','REVOKED')` |
| `created_at` | `timestamptz` | not null |
| `updated_at` | `timestamptz` | not null |

Do not store tenant access tokens in this table. The token is held by the attendee
client only. Optionally store token expiry metadata for observability.

### 3.12 `idempotency_keys`

| Column | Type | Constraints |
|---|---|---|
| `id` | `uuid` | PK |
| `user_id` | `uuid` | not null, FK `users(id)` |
| `scope` | `text` | not null |
| `key` | `text` | not null |
| `request_hash` | `text` | not null |
| `status_code` | `int` | null |
| `response_json` | `jsonb` | null |
| `created_at` | `timestamptz` | not null |
| `expires_at` | `timestamptz` | not null |

`unique (user_id, scope, key)`. A repeated key with a different request hash is
`409 Conflict`. Cleanup after expiry.

### 3.13 `jobs`

| Column | Type | Constraints |
|---|---|---|
| `id` | `uuid` | PK |
| `type` | `text` | not null, check in known job types |
| `status` | `text` | not null, check in `('PENDING','RUNNING','SUCCEEDED','FAILED','DEAD')` |
| `payload` | `jsonb` | not null |
| `run_at` | `timestamptz` | not null |
| `attempts` | `int` | not null, default 0 |
| `max_attempts` | `int` | not null |
| `locked_by` | `text` | null |
| `locked_at` | `timestamptz` | null |
| `last_error` | `text` | null |
| `created_at` | `timestamptz` | not null |
| `updated_at` | `timestamptz` | not null |

Index: `(status, run_at)`. Claim with
`SELECT ... FOR UPDATE SKIP LOCKED LIMIT 1`. Job types:
`EXPIRE_RESERVATION`, `RECONCILE_PAYMENT`, `ISSUE_TICKET`,
`CONFIRM_TICKET`, `REFRESH_TENANT_TOKEN`, `ALERT`.

### 3.14 `merchant_sdk_records`

Durable backing store for the community SDK `Storage` contract
(`get`, `list`, `commit`, `getRootKey`, `withLock`, `onLock`, `lockVersion`).
This stores invoice/session/opening records so the merchant worker survives
restarts. The exact record shape is SDK-defined; treat the value as opaque
(JSON or ciphertext).

| Column | Type | Constraints |
|---|---|---|
| `scope` | `text` | not null, part of PK |
| `key` | `text` | not null, part of PK |
| `value` | `bytea` | not null (opaque SDK record; encrypted if it contains signer state) |
| `version` | `bigint` | not null, default 0, `>= 0` |
| `updated_at` | `timestamptz` | not null |

Constraints:

- `primary key (scope, key)`
- `(scope)` for scoped listing

`commit` must apply a batch of puts/removes **in one transaction** under a
`SELECT ... FOR UPDATE` on the affected rows, checking the caller's expected
`version` (compare-and-set). A stale version is a conflict, not a silent
overwrite. `list` reads only the requested scope.

**Key handling:** the SDK `getRootKey` value is **not** stored in this table. It
comes from an encrypted secret (`MERCHANT_SDK_ROOT_KEY`). Records that contain
tenant signer material are encrypted with that root key before storage, so the
database never holds plaintext private keys (see §1).

### 3.15 `merchant_sdk_locks`

Cross-process lock table for the SDK `withLock`/`onLock` contract. One row per
named lock.

| Column | Type | Constraints |
|---|---|---|
| `name` | `text` | PK |
| `owner` | `text` | not null |
| `version` | `bigint` | not null, default 0 |
| `acquired_at` | `timestamptz` | not null |
| `expires_at` | `timestamptz` | not null |

Acquire with `INSERT ... ON CONFLICT (name) DO UPDATE ...` guarded by
`expires_at < now()` or matching `owner`. `onLock` reports loss when `owner` or
`version` changes. Locks must expire so a crashed worker does not wedge the
merchant forever. Only one merchant worker may hold the signer lock at a time;
this is a safety requirement, not just throughput (MuSig2 nonce reuse).

## 4. State transitions and transaction boundaries

### 4.1 Reserve order

```text
BEGIN
  SELECT * FROM ticket_types WHERE id = :id FOR UPDATE
  check status = ACTIVE and now within sales window
  check capacity - reserved - sold >= 1
  UPDATE ticket_types SET reserved = reserved + 1, version = version + 1
  INSERT orders (... status = 'RESERVED' ...)
  INSERT idempotency record
COMMIT
```

If any check fails, roll back and return `409` (sold out / not on sale). Never
reserve inventory outside a transaction.

### 4.2 Create invoice

```text
BEGIN
  SELECT * FROM orders WHERE id = :id AND user_id = :uid FOR UPDATE
  require status = 'RESERVED'
  require no existing payment for order
COMMIT
```

Call the merchant worker **outside** the database transaction; then persist the
invoice/payment and transition to `PAYMENT_PENDING` in a second transaction.
If the worker call succeeds but the DB write fails, the next request must recover
the invoice by `order_id` idempotently rather than create a second invoice.

### 4.3 Mark paid

```text
BEGIN
  SELECT * FROM orders WHERE id = :id FOR UPDATE
  SELECT * FROM payments WHERE order_id = :id FOR UPDATE
  require payment.payment_hash = :hash
  require payment.amount = order.total_shannons
  if order.status in ('RESERVED','PAYMENT_PENDING'):
      UPDATE orders SET status = 'PAID', paid_at = now()
      UPDATE payments SET status = 'PAID', settled_at = now()
      UPDATE ticket_types SET reserved = reserved - 1, sold = sold + 1
      INSERT tickets (status = 'PENDING_ISSUANCE')
      INSERT job ISSUE_TICKET
  elsif order.status = 'EXPIRED':
      // late payment policy; make a new paid transition decision
      ...
  end
COMMIT
```

The `payments` uniqueness and order row lock make duplicate `Paid` events safe.

### 4.4 Release reservation

```text
BEGIN
  SELECT * FROM orders WHERE id = :id FOR UPDATE
  SELECT * FROM payments WHERE order_id = :id
  require order.status in active states
  require payment is not RECEIVED/PAID and invoice is not payable
  UPDATE ticket_types SET reserved = reserved - 1
  UPDATE orders SET status = 'EXPIRED', closed_at = now()
COMMIT
```

If the invoice is still `Open`, cancel it through the merchant worker after the
commit, or enqueue a cancel job. If cancellation fails, do not release inventory
until the invoice is terminal or the TLC deadline passes.

### 4.5 Issue ticket

```text
BEGIN
  SELECT * FROM tickets WHERE id = :id FOR UPDATE
  require status in ('PENDING_ISSUANCE','ISSUANCE_FAILED')
  require order.status = 'PAID'
  INSERT issuance attempt (BUILT)
  UPDATE tickets SET status = 'SUBMITTING'
COMMIT
```

Build/sign/broadcast happen outside the transaction. Persist the signed raw tx
before broadcast. On commit, transition to `ISSUED` and order `TICKET_ISSUED`.

### 4.6 Check in

```text
BEGIN
  SELECT * FROM tickets WHERE id = :id FOR UPDATE
  require status = 'ISSUED'
  INSERT check_ins (ticket_id = :id, ...)  -- unique guard
  UPDATE tickets SET status = 'CHECKED_IN', checked_in_at = now()
COMMIT
```

The unique constraint is the final guard against concurrent scans.

### 4.7 Cancel or revoke ticket

```text
BEGIN
  SELECT * FROM tickets WHERE id = :id FOR UPDATE
  require status IN ('ISSUED','ISSUANCE_FAILED')
  UPDATE tickets
    SET status = 'CANCELLED', cancelled_at = now(),
        cancellation_reason = :reason, replaced_by_ticket_id = :replacement
  UPDATE ticket_types SET sold = sold - 1   -- release the inventory slot
  -- if a replacement was issued, insert the new ticket and reserve/sell again
COMMIT
```

Cancellation is off-chain authoritative; the on-chain Cell is not spent
(ADR-0010). A `CHECKED_IN` ticket cannot be cancelled by this path. Record who
cancelled and why. The inventory release must be idempotent: re-cancelling a
`CANCELLED` ticket must not decrement `sold` twice.

## 5. Reporting queries

```sql
-- Inventory per ticket type
SELECT capacity, reserved, sold, capacity - reserved - sold AS remaining
FROM ticket_types WHERE event_id = $1;

-- Paid orders (sales)
SELECT count(*) FROM orders
WHERE event_id = $1 AND status IN ('PAID','TICKET_ISSUED','ISSUANCE_FAILED');

-- Issued tickets
SELECT count(*) FROM tickets
WHERE event_id = $1 AND status IN ('ISSUED','CHECKED_IN');

-- Check-ins
SELECT count(*) FROM check_ins WHERE event_id = $1;
```

Define "sales count" in the UI as paid orders and show issued tickets separately;
do not conflate them.

## 6. Migrations and operations

- Use ordered, forward-only SQL migrations; every schema change is reviewable.
- No destructive migration without explicit approval and a backup.
- Test migrations on a disposable database with representative data.
- Use `timestamptz` everywhere; store UTC.
- Use `gen_random_uuid()` (pgcrypto or built-in) for IDs.
- Back up the database; the order/payment/ticket ledger is the accounting source.
- Never store raw signed CKB transactions unencrypted if they contain sensitive
  data; they do not contain private keys, but treat them as operational data.
- Retention: keep ledger data for the demo and judging period; purge expired auth
  challenges and idempotency keys. No PII to purge in the MVP.

## 7. Open schema decisions

1. ORM/migration tool: Drizzle (approved stack); migrations are ordered and
   forward-only.
2. Whether to support quantity > 1 (proposed: no for MVP).
3. Merchant invoice mode: normal invoice (node-held preimage) vs. hold invoice
   (worker-held preimage). Default is normal for the standalone node; the
   preimage is not stored in the business DB either way.
4. Whether to add a dedicated outbox table instead of the generic `jobs` table
   (proposed: `jobs` is sufficient for the MVP).
5. Exact SDK `Storage` record encoding and whether all records are encrypted or
   only signer-bearing records; must match the SDK contract during V7.
6. Multi-asset support (approved in principle, ADR-0011, gated by V13): the
   greenfield schema already includes the `assets` registry,
   `ticket_type_prices`, and `asset_id`/`*_units` columns with native CKB seeded
   and `UDT_ENABLED=false`. `docs/architecture/multi-asset-payments.md` is the
   canonical design/checklist; no new ticket contract or ticket-table payload
   change is required for UDT support.

