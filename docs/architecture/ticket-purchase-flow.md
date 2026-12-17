# Ticket Purchase Flow

> Status: approved direction; implementation details are proposed. This is the
> canonical end-to-end behavior that implementation and tests must follow.

## 1. Preconditions

Before an attendee can pay:

1. The attendee is authenticated with a CKB wallet (ADR-0004).
2. The attendee has a registered hosted LSP tenant (or registers during setup).
3. The attendee has a ready, funded Fiber channel with enough local balance.
4. The event is published and the ticket type has available inventory.
5. The merchant Fiber node has a ready receiving channel with enough inbound
   (`remoteBalance`) capacity and is routable.
6. The attendee has confirmed the recipient CKB address that will own the
   ticket. Because the ticket is non-transferable, this is irreversible.

If any precondition fails, checkout must show a specific, actionable state. It
must not create a payment expectation it cannot fulfill.

## 2. Sequence

```mermaid
sequenceDiagram
    actor A as Attendee
    participant W as Web app + wallet
    participant API as Reune API
    participant DB as PostgreSQL
    participant MW as Merchant worker
    participant M as Merchant Fiber node
    participant L as Hosted LSP
    participant F as Fiber network
    participant ISS as CKB issuer
    participant C as CKB testnet

    Note over A,W: Preconditions: auth, tenant, ready channel
    A->>W: Select ticket type
    W->>API: GET /events/:id (inventory)
    API-->>W: Event + ticket types + remaining

    A->>W: Confirm checkout (recipient address)
    W->>W: Sign checkout intent
    W->>API: POST /orders (intent + signature + Idempotency-Key)
    API->>DB: BEGIN; lock ticket_type; reserve; insert order
    DB-->>API: order RESERVED, reservation_expires_at
    API-->>W: order id, amount, recipient, expiry

    API->>MW: POST /internal/invoices (orderId, amount, expiry)
    MW->>M: Check inbound remoteBalance >= amount
    MW->>M: new_invoice(amount, Fibt, expiry)
    M-->>MW: invoice + payment_hash
    MW-->>API: invoice terms
    API->>DB: payment OPEN; order PAYMENT_PENDING
    API-->>W: invoice, payment_hash, amount, expiry

    A->>W: Approve payment (amount + max fee)
    W->>L: payInvoice(channelId, invoice, maxFee)
    L->>F: Route payment
    F->>M: Deliver TLC to merchant node
    M-->>MW: Invoice status Paid (event + poll)
    MW-->>API: status Paid
    API->>DB: Verify hash/amount/currency; order PAID; reserve--, sold++
    API->>DB: ticket PENDING_ISSUANCE + issuance job
    API-->>W: payment settled
    W->>API: GET /orders/:id (poll)
    API-->>W: TICKET_ISSUED + ticket

    Note over API,ISS: Issuance worker builds, signs, broadcasts
    API->>ISS: enqueue ISSUE_TICKET
    ISS->>C: send_transaction
    C-->>ISS: committed + live Cell
    ISS->>DB: ticket ISSUED, order TICKET_ISSUED
    W->>C: Verify ticket Cell ownership
    W-->>A: Display ticket + QR
```

The merchant worker creates the invoice on the merchant node. For a standalone
node Reune controls, the default is a **normal invoice**: the node generates and
holds the preimage and settles on TLC arrival. A **hold invoice** (worker-held
preimage, `settle_invoice`) is an option but must be chosen once per deployment,
not mixed per order.

## 3. API steps

| Step | Endpoint | Auth | Idempotency | Result |
|---|---|---|---|---|
| Login challenge | `POST /auth/challenge` | none | rate limit | nonce + message |
| Login verify | `POST /auth/verify` | wallet signature | nonce one-time | session |
| LSP config | `GET /fiber/config` | session | safe | `rpcUrl`, `wsUrl`, `nodePublicKey`, network |
| Register tenant | `POST /fiber/tenant` | session | per user | tenant token (proxied from LSP) |
| Funding terms | `GET /fiber/funding-terms` | session | safe | terms for wallet approval |
| Create order | `POST /orders` | session + signed intent | `Idempotency-Key` | order + reservation |
| Create invoice | `POST /orders/:id/invoice` | session | order status | invoice + payment hash |
| Order status | `GET /orders/:id` | session | safe | order, payment, ticket state |
| Ticket list | `GET /tickets` | session | safe | owned tickets |
| Ticket detail | `GET /tickets/:id` | session | safe | on-chain proof + QR |
| QR token | `POST /tickets/:id/qr` | session | short TTL | signed token |
| Check in | `POST /check-in` | organizer session | token one-time | redemption result |
| Organizer event | `POST /events` | organizer | `Idempotency-Key` | event |
| Ticket types | `POST /events/:id/ticket-types` | organizer | safe | ticket type |
| Stats | `GET /organizer/events/:id/stats` | organizer | safe | inventory, sales, check-ins |

## 4. Checkout intent

The order creation request carries a wallet signature over a canonical message:

```text
Reune checkout v1
event: <event_id>
ticket_type: <ticket_type_id>
quantity: 1
amount_shannons: <total>
recipient_lock_hash: <32-byte hex>
nonce: <random>
expires_at: <unix seconds>
```

The backend verifies:

- the session wallet matches the signing address;
- the signature is valid for the canonical message;
- `expires_at` is in the future and the nonce is unused;
- the recipient lock hash matches the authenticated wallet;
- the amount equals the server-computed price.

The intent is stored with the order. It gives non-repudiation of the recipient
address and prevents a client from changing the price. It does not replace
server-side inventory or payment verification.

## 5. State machines

### 5.1 Order

```mermaid
stateDiagram-v2
    [*] --> RESERVED
    RESERVED --> PAYMENT_PENDING: invoice created
    RESERVED --> EXPIRED: reservation deadline
    PAYMENT_PENDING --> PAID: invoice Paid verified
    PAYMENT_PENDING --> PAYMENT_FAILED: invoice failed/expired
    PAYMENT_PENDING --> EXPIRED: deadline and no settlement possible
    PAYMENT_PENDING --> CANCELLED: attendee/operator cancel
    PAID --> TICKET_ISSUED: ticket committed
    PAID --> ISSUANCE_FAILED: issuance exhausted retries
    PAID --> PAID_UNFULFILLED: late payment, no inventory
    ISSUANCE_FAILED --> TICKET_ISSUED: retry succeeds
    TICKET_ISSUED --> [*]
    PAID_UNFULFILLED --> [*]
    PAYMENT_FAILED --> [*]
    EXPIRED --> [*]
    CANCELLED --> [*]
```

Rules:

- `PAID` is terminal for money: never return to `PAYMENT_PENDING`.
- `ISSUANCE_FAILED` still means paid; it must remain recoverable and must never
  trigger a second charge.
- A late `Paid` after `EXPIRED` transitions to `PAID` (or `PAID_UNFULFILLED` if
  inventory is gone); it does not silently disappear.

### 5.2 Payment

```mermaid
stateDiagram-v2
    [*] --> OPEN
    OPEN --> RECEIVED: upstream TLC held (hold invoice only)
    OPEN --> EXPIRED: invoice expiry
    OPEN --> CANCELLED: cancelled while Open
    RECEIVED --> PAID: preimage settled
    RECEIVED --> EXPIRED: TLC/invoice deadline
    OPEN --> PAID: normal invoice settled on arrival
    PAID --> [*]
    EXPIRED --> [*]
    CANCELLED --> [*]
```

Only `PAID` authorizes issuance. `RECEIVED` means held, not settled.

### 5.3 Ticket

```mermaid
stateDiagram-v2
    [*] --> PENDING_ISSUANCE
    PENDING_ISSUANCE --> SUBMITTING: signed tx persisted
    SUBMITTING --> ISSUED: committed + live Cell verified
    SUBMITTING --> ISSUANCE_FAILED: rejected/invalid after retries
    ISSUANCE_FAILED --> SUBMITTING: rebuild/retry
    ISSUED --> CHECKED_IN: valid one-time redemption
    ISSUED --> CANCELLED: organizer/operator revoke
    ISSUANCE_FAILED --> CANCELLED: operator cancels
    CHECKED_IN --> [*]
    CANCELLED --> [*]
```

`ISSUED` requires a committed transaction and a live matching Cell. A tx hash
alone is not enough. Cancellation/check-in are authoritative off-chain; the
on-chain Cell is not spent (ADR-0010). A `CANCELLED` ticket is rejected at
check-in and its inventory slot is reusable.

## 6. Timing

| Timer | Value | Notes |
|---|---|---|
| Invoice expiry | 10–15 minutes | Passed to `new_invoice`; binding deadline |
| Reservation expiry | invoice expiry + 2 minutes | Do not release while settlement is possible |
| Payment event handling | immediate on merchant node event | Requires live merchant worker; poll as backstop |
| Payment polling | every 10–15 seconds | Backstop for missed events |
| Merchant offline tolerance | node/worker restart window | Reconcile terminal and in-flight invoices on restart |
| Issuance retry backoff | 2s, 10s, 30s, 1m, 5m | Cap attempts; then `ISSUANCE_FAILED` + alert |
| CKB confirmation | committed + 3–6 confirmations | Testnet; reconcile reorgs |
| QR token TTL | event end (static) | Static signed token approved; rotating is future hardening |

The invoice expiry is the primary payment deadline. The reservation expiry is
only a cleanup trigger; it must check the invoice state before releasing
inventory.

## 7. Idempotency matrix

| Operation | Key | Behavior on repeat |
|---|---|---|
| Create order | `(user_id, scope, Idempotency-Key)` | Return original response; reject different payload |
| Reserve inventory | order transaction | Row lock; counters change once |
| Create invoice | `order_id` / payment hash | Return existing invoice; never create a second |
| Mark paid | `payment_hash` | Transition once; unique constraint |
| Issue ticket | `ticket_id` + attempt lease | One active attempt; rebroadcast signed bytes |
| Check in | `ticket_id` unique | Second redemption rejected |
| Cancel ticket | `ticket_id` state check | Idempotent; cannot cancel `CHECKED_IN` |
| Tenant registration | user + root pubkey | Reuse binding; refresh token |

## 8. Failure matrix

| Scenario | Order | Payment | Ticket | User-visible outcome |
|---|---|---|---|---|
| Wallet not connected | none | none | none | Login prompt |
| No ready channel | none | none | none | Setup payments step |
| Insufficient local balance | none | none | none | Add funds / lower price |
| Inventory just sold out | `EXPIRED`/rejected | none | none | Sold out; no charge |
| Merchant inbound liquidity low | rejected | none | none | "Payments unavailable"; no reservation held |
| Invoice creation fails | `PAYMENT_FAILED`/retry | none | none | Retry or release |
| User abandons payment | `EXPIRED` | `EXPIRED`/`CANCELLED` | none | Reservation released |
| Payment fails | `PAYMENT_FAILED` | `FAILED`/`EXPIRED` | none | Try again |
| Payment in flight at deadline | extend | `RECEIVED` | none | "Confirming payment" |
| Payment paid, issuance fails | `PAID`/`ISSUANCE_FAILED` | `PAID` | `ISSUANCE_FAILED` | "Ticket is being issued"; retry; no recharge |
| Duplicate pay click | same order | one invoice | one ticket | Existing order state |
| Merchant worker down | `PAYMENT_PENDING` | node may buffer | none | "Payment pending"; reconcile on restart |
| Merchant node down | `PAYMENT_PENDING` | fails/refunds | none | "Payments unavailable"; alert |
| LSP tenant token expired | unchanged | unchanged | unchanged | Re-register; resume |
| CKB reorg after issuance | `TICKET_ISSUED` pending | `PAID` | reconcile | "Verifying ticket" |
| QR reused | unchanged | unchanged | `CHECKED_IN` | "Already checked in" |
| QR forged/expired | unchanged | unchanged | unchanged | "Invalid ticket" |
| Ticket cancelled | unchanged | `PAID` | `CANCELLED` | "Ticket cancelled"; inventory reusable |

## 9. Late payment and refund policy (approved)

- The invoice is cancelled at the payment deadline only if it is still `Open`.
- If `Received`, wait for settlement or TLC failure; do not release inventory.
- If `Paid` after the order was marked expired, mark the order paid and attempt
  issuance. If inventory is available, issue. If not, mark `PAID_UNFULFILLED`
  and alert for manual resolution.
- Never charge the attendee again automatically.
- No automatic refund. Manual testnet refunds are an operator procedure.

## 10. Merchant restart recovery

- The merchant worker reconnects to the merchant node and re-reads all
  non-terminal invoices by payment hash.
- A `Paid` invoice that was not recorded is treated as paid once hash, amount,
  and currency are verified; issuance proceeds idempotently.
- A hold invoice in `Received` is settled after checking node/channel state.
- The worker uses PostgreSQL-backed SDK storage so invoice/session state
  survives restarts; only one worker writes to a given signer state.

> **Approved multi-asset extension, activation gated (ADR-0011, 2026-12-17).**
> Recovery also re-checks the invoice's `udt_type_script` against the order's
> asset, and a paid UDT invoice is never fulfilled by a CKB payment or a
> different UDT. No new ticket contract deployment/change is required; UDTs stay
> disabled (`UDT_ENABLED=false`, CKB default) until V13 passes and an asset is
> registered/enabled. See `docs/architecture/multi-asset-payments.md`.

## 11. Demo fallback

To protect the judged demo:

- Pre-provision one attendee tenant with a funded ready channel and a known
  wallet, in addition to the normal onboarding flow.
- Pre-provision the merchant node with enough inbound balance for the demo sales.
- Keep a canary ticket and a canary invoice test in the runbook.
- If the merchant worker or node fails during the demo, do not fake a paid
  ticket. Show the recoverable state and retry; the architecture is designed for
  that.
- A pre-provisioned demo wallet is not a replacement for the wallet-based
  product flow; it is an operational safety net.
