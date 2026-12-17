# Component Architecture

> Status: approved direction. Stack: Vite + React, Fastify, Drizzle, PostgreSQL,
> modular monolith. Module boundaries are the important part and should survive
> implementation detail changes.

## 1. Shape

Reune is a modular monolith deployed as a small set of long-lived processes:

```text
reune/
├── apps/
│   ├── web/                 # browser UI
│   ├── api/                 # REST API + business state + job runner
│   ├── merchant/            # merchant worker: node RPC client + PG storage
│   └── issuer/              # CKB ticket issuance worker
├── packages/
│   ├── shared/              # types, zod schemas, error codes, money helpers
│   ├── ticket-script/       # Rust CKB type script + tests
│   ├── ckb/                 # CKB client: build, sign, verify, query
│   └── fiber/               # merchant node adapter contract + config
├── infra/                   # Docker Compose, reverse proxy, LSP + merchant node config
└── docs/
```

Why separate processes:

- The merchant worker holds the merchant node RPC credential and must be a
  single, persistent writer for invoice/settlement state. It must not run two
  copies against the same signing state (MuSig2 nonce reuse).
- The merchant Fiber node is its own process with a persistent data directory,
  node/channel keys, and inbound liquidity.
- The issuer owns a CKB hot key. Keeping it out of the internet-facing API
  reduces blast radius.
- The API remains the only business-state owner; workers have narrow,
  purpose-specific DB roles.

This is not microservices: there is one database, one deployment unit via Docker
Compose, and no network service discovery beyond loopback/internal HTTP.

## 2. API modules

| Module | Responsibility | Depends on |
|---|---|---|
| `auth` | Wallet challenge/verify, sessions, organizer allowlist checks | users, wallet verifier |
| `users` | User upsert by wallet address | db |
| `events` | Organizer event CRUD, publish, public listing | db |
| `ticket-types` | Ticket type CRUD, inventory rules | db |
| `orders` | Signed checkout intent, reservation, expiry | db, jobs |
| `payments` | Invoice orchestration, settlement verification, reconciliation | merchant client, db, jobs |
| `tickets` | Ownership queries, QR token generation, display data | db, ckb |
| `checkins` | Scanner authorization, QR validation, one-time redemption | db, tickets |
| `reporting` | Inventory, sales count, check-in count | db |
| `fiber-onboarding` | Public config, tenant registration proxy, funding terms proxy | LSP operator client, db |
| `merchant-client` | Typed internal HTTP client to the merchant worker | merchant worker |
| `ckb` | Verification queries; enqueue issuance | ckb RPC, db |
| `jobs` | Claim/execute/retry background jobs | db |
| `http` | Routes, validation, auth middleware, error mapping | all |
| `config` | Environment and secret parsing | env |

Business logic lives in services, not route handlers. Routes validate input and
delegate. Repositories own SQL; services own transactions.

## 3. Ports and adapters

### 3.1 Merchant Fiber port

```ts
interface MerchantFiberPort {
  health(): Promise<{ ok: boolean; channelReady: boolean; remoteBalance: bigint }>;
  createInvoice(input: {
    orderId: string;
    amountShannons: bigint;
    expirySeconds: number;
    description?: string;
  }): Promise<{
    invoice: string;
    paymentHash: string;
    expiresAt: string; // ISO
  }>;
  getInvoice(paymentHash: string): Promise<{
    status: 'Open' | 'Received' | 'Paid' | 'Expired' | 'Cancelled';
    amountShannons: bigint;
    currency: 'Fibt';
    settledAt?: string;
  }>;
  cancelInvoice(paymentHash: string): Promise<void>;
}
```

The implementation lives in `apps/merchant` and calls the **merchant Fiber node**
over its node RPC (private network). The API never imports the Fiber SDK or talks
to the node. The default invoice mode is a normal invoice (the node generates and
holds the preimage); a hold invoice is a per-deployment option, not per order.

> **Approved multi-asset extension, activation gated (ADR-0011, 2026-12-17).**
> This port accepts/returns asset identity and `amountUnits`, and `getInvoice`
> returns `udtTypeScript`. The worker must reject an invoice whose asset differs
> from the order, and merchant inbound-liquidity selection must become
> asset/channel-scoped before UDT activation. No new ticket contract deployment
> or change is required; UDTs remain disabled (`UDT_ENABLED=false`) until V13
> passes and an asset is registered/enabled. See
> `docs/architecture/multi-asset-payments.md` §7.1.

The merchant worker also implements the community SDK `Storage` contract on
PostgreSQL (`merchant_sdk_records`, `merchant_sdk_locks`) so invoice/session
state survives restarts. The SDK root key lives in an encrypted secret, never in
the database.

### 3.2 CKB issuance port

```ts
interface CkbIssuancePort {
  issue(input: {
    ticketId: string;
    recipientLockScript: CkbScript;
    eventIdHash: Uint8Array;
    ticketTypeIdHash: Uint8Array;
    ticketUid: Uint8Array;
    metadataHash: Uint8Array;
  }): Promise<{ txHash: string; outpoint: { txHash: string; index: number } }>;
  getTransaction(txHash: string): Promise<{
    status: 'pending' | 'proposed' | 'committed' | 'rejected' | 'unknown';
    blockNumber?: string;
  }>;
  getLiveCell(outpoint: { txHash: string; index: number }): Promise<CkbCell | null>;
}
```

The implementation lives in `apps/issuer` and/or `packages/ckb`. The API only
enqueues issuance jobs and reads results; it does not hold the issuer key.

### 3.3 Wallet authentication port

```ts
interface WalletAuthPort {
  verifyMessage(input: {
    address: string;
    message: string;
    signature: string;
  }): Promise<boolean>;
}
```

Use CCC's signature verification for the supported lock scripts. Reject
unsupported or ambiguous signatures.

### 3.4 Repositories and transactions

Each aggregate has a repository with methods that accept a transaction handle.
Services compose repositories inside `db.transaction(...)`. Do not hide
transaction boundaries inside repositories in a way that makes a multi-step
operation non-atomic.

## 4. Merchant worker internal API

Base: `http://127.0.0.1:<port>` with a shared secret header or mTLS. Never exposed
publicly.

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/health` | Process, RPC, signer, channel readiness, remote balance |
| `POST` | `/invoices` | Create an idempotent invoice for `orderId` |
| `GET` | `/invoices/:paymentHash` | Query authoritative invoice status |
| `POST` | `/invoices/:paymentHash/cancel` | Cancel an `Open` invoice |
| `POST` | `/reconcile` | Re-read non-terminal invoices after restart |

Rules:

- `POST /invoices` is idempotent by `orderId`: a repeat returns the original
  invoice/payment hash.
- The worker checks `remoteBalance >= amount` before calling `new_invoice`.
- Default mode is a normal invoice: the node generates the preimage and settles on
  arrival; the worker does not hold it.
- If hold-invoice mode is configured, the worker generates and stores the
  preimage before calling `new_invoice` and never returns it.
- The worker returns only invoice terms; it never returns the preimage.
- The worker exposes a heartbeat and a structured health payload.

## 5. Web app

### 5.1 Pages

| Route | Purpose |
|---|---|
| `/` | Published event listing |
| `/events/[slug]` | Event details, ticket types, remaining inventory |
| `/checkout/[orderId]` | Channel setup, invoice, payment status, issuance status |
| `/tickets` | Attendee ticket wallet |
| `/tickets/[id]` | Ticket detail, on-chain proof, QR |
| `/organizer` | Organizer event list and basic stats |
| `/organizer/events/new` | Create event and ticket types |
| `/organizer/events/[id]` | Event inventory, sales, check-ins |
| `/scan` | Organizer scanner |

### 5.2 Client modules

| Module | Responsibility |
|---|---|
| `wallet` | JoyID via CCC connection, address, sign message, sign funding tx |
| `fiber` | LSP SDK instance, tenant registration, channel open, pay invoice |
| `api` | Typed fetch client, auth token/cookie, error mapping |
| `checkout` | State machine for setup → pay → verifying → issued |
| `tickets` | Ownership verification, QR display |
| `scanner` | Camera/QR decode, submit token, show result |
| `ui` | Design system, empty/error/loading states |

The Fiber SDK must be loaded client-side only (no SSR). Vite is an SPA, so there
is no server-render boundary to work around.

### 5.3 Browser Fiber client

- The browser holds the tenant root signer and channel keys (`BrowserStorage`,
  password-locked). The LSP never sees them.
- Channel funding is a CKB transaction. The `FundingWallet` adapter uses CCC to
  sign only the wallet inputs and preserves the frozen transaction bytes.
- JoyID redirect signing is supported prior art: persist the pending funding
  request, redirect to JoyID, rebuild witnesses on return, and re-enter
  `openChannel` with the same storage.
- If the channel is not ready, checkout shows an explicit setup step; it never
  pretends payment can proceed.

## 6. Stack (approved)

| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript | Shared types with the Fiber SDK and web UI |
| Web | Vite + React + TypeScript + Tailwind | SPA, no SSR constraints around wallet/Fiber SDK |
| API | Fastify + TypeScript + zod | Small, fast, schema validation, easy background jobs |
| DB | PostgreSQL + Drizzle ORM | Transactions, constraints, migrations |
| Queue | PostgreSQL `jobs` table | No extra infrastructure; sufficient for MVP |
| Fiber | Community `fiber-lsp-sdk@0.1.1` behind an adapter, gated by validation | Browser/Node support; fastest path if it passes |
| CKB client | CCC (`@ckb-ccc/ccc`) | Address/lock handling, cell queries, signing |
| CKB script | Rust `no_std` + `ckb-std`; `ckb-testtool` | Standard CKB script path |
| Tests | Vitest, Playwright, Postgres test container | Unit/integration/E2E |
| Deploy | Docker Compose on one VPS + TLS reverse proxy | Stateful LSP + merchant node, WebSocket, Postgres, inbound P2P |

**Validation gate (ADR-0007):** the community SDK is unofficial. Use it only if
the Phase 0 spikes prove registration, channel funding signing, persistence,
restart recovery, and payment. If it fails, report the specific gap before
proposing a Rust/WASM alternative. Do not silently switch to an embedded wallet.


## 7. Background jobs

| Job | Trigger | Behavior |
|---|---|---|
| `EXPIRE_RESERVATION` | order create | Cancel open invoice if possible; release inventory only when settlement is impossible |
| `RECONCILE_PAYMENT` | payment pending | Poll merchant invoice; map terminal states; idempotent |
| `ISSUE_TICKET` | order paid | Build/sign/broadcast/persist; one lease per ticket |
| `CONFIRM_TICKET` | submitted | Poll CKB; verify live Cell; handle reorg |
| `REFRESH_TENANT_TOKEN` | near expiry | Re-register with a fresh proof; update client state |
| `ALERT` | any terminal failure | Emit structured alert; do not silently drop |

Jobs are claimed with `FOR UPDATE SKIP LOCKED`, have bounded retries, and record
`last_error`. A job that exhausts retries becomes `DEAD` and alerts.

## 8. Configuration and secrets

```text
DATABASE_URL
SESSION_SECRET
PUBLIC_WEB_ORIGIN
FIBER_LSP_RPC_URL
FIBER_LSP_WS_URL
FIBER_LSP_NODE_PUBLIC_KEY
FIBER_LSP_NETWORK=testnet
FIBER_OPERATOR_RPC_URL
FIBER_OPERATOR_TOKEN
MERCHANT_INTERNAL_URL
MERCHANT_INTERNAL_SECRET
MERCHANT_NODE_RPC_URL
MERCHANT_NODE_RPC_CREDENTIAL
MERCHANT_SDK_ROOT_KEY
CKB_RPC_URL
CKB_ISSUER_PRIVATE_KEY
CKB_TICKET_CODE_HASH
CKB_TICKET_HASH_TYPE
CKB_TICKET_DEP_OUTPOINT
CKB_ISSUER_LOCK_HASH
QR_SIGNING_SECRET
```

Rules:

- Validate env at startup; fail closed on missing secrets.
- Never log secrets, tokens, preimages, signatures, or private keys.
- The web build receives only public values (LSP RPC/WS URL, node public key,
  network config, ticket code hash).
- Separate DB roles: API (business tables), merchant (business + SDK storage
  tables), issuer (ticket/attempt tables only). Enforce with grants where
  practical.
- The merchant node's own keys live in its data directory/secret store, not in
  the API or the database. `MERCHANT_SDK_ROOT_KEY` is an external secret used to
  encrypt SDK signer records stored in PostgreSQL.

## 9. Error model

```json
{
  "error": {
    "code": "SOLD_OUT",
    "message": "This ticket type is no longer available.",
    "details": {}
  }
}
```

Stable codes: `AUTH_REQUIRED`, `FORBIDDEN`, `INVALID_INPUT`, `SOLD_OUT`,
`ORDER_NOT_FOUND`, `ORDER_STATE_INVALID`, `FIBER_NOT_READY`,
`INSUFFICIENT_INBOUND_LIQUIDITY`, `INVOICE_CREATE_FAILED`,
`PAYMENT_NOT_SETTLED`, `PAYMENT_FAILED`, `ISSUANCE_PENDING`,
`ISSUANCE_FAILED`, `TICKET_NOT_OWNED`, `TICKET_ALREADY_CHECKED_IN`,
`QR_INVALID`, `RATE_LIMITED`, `INTERNAL`.

Map codes to HTTP 4xx/5xx. Do not leak stack traces or internal RPC errors.

## 10. Observability

Logs (structured, request id):

- HTTP method/path/status/latency; user id hashed.
- Order id, payment hash, ticket id on state transitions.
- Merchant/LSP/CKB errors with a safe error code, not secrets.

Metrics/health:

- API latency and error rate.
- Job queue depth, oldest pending, dead jobs.
- Merchant worker: node RPC connected, storage lock held, channel ready, remote balance; merchant node signer healthy.
- LSP: operator status, tenant count, pending deliveries.
- Issuer: wallet balance, pending tickets, confirmation latency.
- Payments: open/inflight/paid/failed counts.

Alerts:

- Payment `Paid` but no ticket issued after 60 seconds.
- Merchant worker offline or signer unavailable.
- Remote balance below the next ticket price.
- Issuer balance below the cost of remaining inventory.
- Dead job or repeated reconciliation failure.
- LSP operator/tenant auth failures.

## 11. Testing strategy

| Layer | Tests |
|---|---|
| Unit | State transitions, pricing, checkout intent verification, QR token, amount mapping |
| DB integration | Concurrent reservation, oversell prevention, idempotency, expiry race, paid/expiry race |
| Merchant adapter contract | Mock invoice statuses; timeout; restart; duplicate create |
| Merchant storage | PostgreSQL `Storage`: atomic `commit`, version conflict, lock expiry, restart recovery, single writer |
| LSP integration | Two-tenant canary: register, JoyID-funded channel ready, invoice, pay |
| Merchant node | Inbound liquidity canary; invoice create; route from `T`; settlement; restart |
| CKB script | `ckb-testtool`: valid mint, non-issuer mint, transfer, wrong recipient, duplicate, malformed args, lifecycle per ADR-0010 |
| CKB integration | Devnet issuance, commitment, ownership query, reorg simulation |
| E2E | Full purchase with a funded test wallet; ticket display; one-time check-in; failure paths |

No feature is "done" without the relevant tests and a manual run of the demo
path. A successful compile is not acceptance.
