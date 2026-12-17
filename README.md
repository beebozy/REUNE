# Reune

**Discover events. Pay over Fiber. Own your ticket on CKB.**

Reune is a community-first event ticketing platform built for the **Fiber Product Hackathon**. Organizers create and publish events, sell tickets, and manage door check-in. Attendees discover events, pay through the **Fiber Network**, and receive a verifiable, non-transferable digital ticket backed by a **CKB Cell**.

> **Status:** testnet MVP. Reune runs on CKB testnet and Fiber testnet (`Fibt`) with a Reune-operated Hosted LSP and a dedicated Reune merchant Fiber node. It is not mainnet-ready.

---

## Table of contents

- [Why Reune](#why-reune)
- [How Reune works](#how-reune-works)
- [Architecture](#architecture)
- [Hosted LSP vs. merchant Fiber node](#hosted-lsp-vs-merchant-fiber-node)
- [Features](#features)
- [For Hackathon Judges](#for-hackathon-judges)
- [Technology stack](#technology-stack)
- [Repository structure](#repository-structure)
- [Getting started](#getting-started)
- [Environment variables](#environment-variables)
- [API overview](#api-overview)
- [Running the full infrastructure yourself](#running-the-full-infrastructure-yourself)
- [Testing and verification](#testing-and-verification)
- [Security considerations](#security-considerations)
- [Known limitations](#known-limitations)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [License](#license)
- [Open items requiring team input](#open-items-requiring-team-input)

---

## Why Reune

Event ticketing is often fragmented and hard to trust:

| Problem | How Reune addresses it |
|---|---|
| **Ticket fraud** | Tickets are verified against the Reune ledger, the merchant-reported payment, and the on-chain CKB ticket Cell. Check-in requires a server-signed admission token rather than a bare ticket ID. |
| **Duplicate tickets / duplicate entry** | One paid order produces one ticket Cell. Check-in is a single-use server transition: the first valid redemption marks the ticket `CHECKED_IN`; every later attempt is rejected. |
| **Manual verification** | Attendees show a signed QR pass; the scanner verifies it through the API and receives an authoritative admit/reject result. The ticket page also shows live on-chain verification from CKB. |
| **Payment reliability** | Tickets are issued only after the **merchant Fiber node** confirms the invoice is `Paid`. Invoice creation, settlement transitions, reservation expiry, reconciliation, and issuance retries are idempotent and separated into explicit states. |
| **Crypto friction** | Attendees do not run a Fiber node. Reune operates a Hosted LSP so attendees use a normal browser + JoyID wallet, while the merchant receives payments on a separate dedicated Fiber node. |

### What is Fiber and CKB, in plain language?

- **CKB** is the Nervos blockchain. It stores data in **Cells**. Reune puts each issued ticket in a CKB Cell owned by the attendee's wallet.
- **Fiber** is a payment network built for CKB. Payments move through **payment channels** off-chain (fast and low-fee) instead of broadcasting a CKB transaction for every purchase. Channel balances settle back on CKB when channels are cooperatively closed.
- **JoyID** is the browser wallet/signer used by attendees and organizers on CKB testnet.
- **Hosted LSP** is infrastructure Reune runs so an attendee can get a Fiber payment channel without operating a Fiber node. It runs a public trampoline node plus isolated tenant runtimes.
- **Merchant Fiber node** is a separate Fiber node owned by Reune that receives ticket payments and is the authoritative source for “was this invoice actually paid?”
- **Ticket Cell** is the on-chain CKB object representing the ticket. Reune's ticket type script makes tickets non-transferable and mintable only by Reune's issuer.

---

## How Reune works

### 1. Discovery and checkout

1. An organizer creates an event with ticket types, prices (in CKB), and inventory; publishing makes it visible through the public events API and discovery UI.
2. An attendee selects a paid ticket, connects a CKB testnet wallet (JoyID through CCC), and signs a canonical checkout intent binding the event, ticket type, asset, quantity, recipient address, nonce, and expiry.
3. The Reune API verifies the signature, computes the price server-side, locks the ticket type row, and atomically reserves inventory in PostgreSQL, creating an order in `RESERVED`.
4. The API asks the merchant worker to create a merchant invoice for the order. The worker checks that the merchant Fiber node has enough inbound liquidity, calls `new_invoice` on the merchant node, and returns validated invoice terms (`Fibt` invoice address, payment hash, amount, expiry).

### 2. Fiber payment

1. The browser's browser-held Fiber signer/tenant pays the invoice from the attendee's hosted tenant channel through the API's tenant-RPC proxy.
2. Fiber routes the payment from the attendee tenant through the Hosted LSP's public trampoline node and the Fiber network to Reune's dedicated merchant Fiber node.
3. The merchant node settles the invoice. The browser's payment result is advisory; Reune does **not** issue a ticket from a browser claim, `Inflight`, or `Received` status.

### 3. Authoritative settlement verification

1. The API and merchant worker query the merchant node for the invoice status by payment hash.
2. Only a merchant-node status of **`Paid`** authorizes fulfillment, after matching the payment hash, amount, currency (`Fibt`), and asset/UDT snapshot against the order.
3. In one database transaction, Reune marks the payment and order `PAID`, converts reserved inventory to sold, creates a ticket record (`PENDING_ISSUANCE`), and enqueues an `ISSUE_TICKET` job.
4. Background jobs handle reservation expiry and payment reconciliation polling. There is no production webhook: status is refreshed by polling and reconciliation, with idempotency guarding duplicate updates.

### 4. CKB ticket issuance and ownership

1. The isolated **issuer worker** claims `ISSUE_TICKET` jobs. It is the only process allowed to hold the CKB issuer key.
2. It builds a CKB transaction with one ticket output locked to the attendee's JoyID lock script and typed by Reune's deployed ticket script. The ticket type script enforces:
   - issuer-gated minting (an input must be locked to Reune's issuer lock hash),
   - exactly one ticket output per mint,
   - canonical Type ID,
   - recipient lock hash binding,
   - **no spending of an existing ticket Cell** — tickets are non-transferable.
3. The transaction is signed and persisted before broadcast so a retry resumes the same transaction instead of minting a second ticket. The worker broadcasts, waits for commitment, and marks the ticket `ISSUED` only after the transaction commits.
4. The ticket payload is 121 bytes of fixed-size on-chain data (event id, ticket type id, ticket uid, issued time, metadata hash). No attendee name, email, or other PII is written on-chain. The ticket Cell currently uses **313 CKB** of storage capacity (minimum for the observed JoyID lock + 121-byte data + type script), funded by the issuer wallet; that capacity is non-spendable in the current ticket lifecycle model.
5. `GET /api/tickets/:id/verification` reads the live CKB Cell/transaction and runs the official-ticket predicate: known deployment/code hash, pinned issuer, recipient, args, data, live/committed status, and minimum confirmations. The ticket page displays the verification result.

### 5. QR-code check-in and duplicate prevention

1. `POST /api/tickets/:id/qr` mints a **server-signed static admission token** (ADR-0008 behavior):
   `reuneqr.v1.<base64url(payload)>.<base64url(HMAC-SHA-256)>` (four dot-separated segments: `reuneqr`, `v1`, payload, signature) containing ticket uid, event id, order id, expiry, and nonce — no PII.
2. The ticket page renders the signed token in the QR pass; the scanner UI/API accepts the signed token (`POST /api/check-in`) or a ticket ID (`POST /api/tickets/:id/check-in`).
3. Check-in requires a staff bearer token (`CHECKIN_TOKEN`). The API verifies the token signature/expiry, binds it to the ticket/event/order, requires ticket status `ISSUED`, and atomically sets `CHECKED_IN` with `checkedInAt`.
4. A replay, expired/tampered token, wrong ticket, or already-checked-in ticket is rejected (`409 ALREADY_CHECKED_IN`, `401 TOKEN_EXPIRED` / `INVALID_SIGNATURE`, etc.). Check-in is off-chain admission state; an on-chain transaction is not required per scan.

### 6. Closing a channel

The `/fiber` page shows the connected wallet, tenant id, channels, channel state, the attendee's **local channel balance**, the LSP's **remote balance**, channel/funding identifiers, and closing status. `closeActiveFiberChannel()` uses the SDK's cooperative close (`shutdown_channel`, `force: false`) with explicit confirmation showing your balance, LSP balance, close fee, and returned amount. After the closing transaction confirms on CKB, the remaining **local** balance returns to your JoyID shutdown script (minus the close fee). Ticket payments already spent are not refunded, and the LSP's remote balance belongs to the LSP. Existing channels are independent: closing the old channel is not required to open a new channel or tenant.

---

## Architecture

### System architecture

```mermaid
flowchart TB
    subgraph Browser["Attendee browser — untrusted"]
        UI["Reune web app<br/>React + Vite + TypeScript"]
        Signer["Browser-held Fiber signer<br/>fiber-lsp-sdk WASM<br/>RootSigner + channel keys<br/>BrowserStorage / IndexedDB"]
        Wallet["JoyID wallet via CCC<br/>CKB testnet key"]
        Organizer["Organizer / scanner UI<br/>Dashboard, Event Editor, Manage, Scanner"]
    end

    subgraph Delivery["Static delivery / demo ingress"]
        Frontend["Vercel-hosted frontend<br/>or local preview :4173"]
        VercelProxy["Vercel serverless /api proxy<br/>optional local tunnel demo"]
    end

    subgraph Backend["Reune backend infrastructure"]
        API["Reune API — Fastify<br/>auth sessions, events, orders,<br/>payments, tickets, check-in"]
        DB[("PostgreSQL")]
        Jobs["API job worker<br/>reservation expiry + reconciliation"]
        MerchantWorker["Merchant worker — Fastify<br/>invoice create/query/cancel,<br/>settlement verification"]
        IssuerWorker["CKB issuer worker<br/>isolated issuer key, sign/broadcast/confirm"]
        Operator["Operator tools<br/>Biscuit operator token + CLI"]
    end

    subgraph HostedLSP["Hosted LSP — fnn v0.11.0-rc1"]
        Trampoline["Public trampoline node T"]
        Tenants["Isolated hosted tenant runtimes<br/>private tenant channels U–T"]
    end

    subgraph FiberNet["Fiber testnet network"]
        Routing["Fiber routing / TLCs / trampoline routing"]
    end

    subgraph MerchantInfra["Dedicated Reune merchant Fiber node"]
        MerchantNode["Standalone fnn<br/>own keys + channels<br/>inbound liquidity"]
    end

    subgraph CKBChain["CKB testnet"]
        CKB["CKB blockchain"]
        TicketScript["Reune ticket type script<br/>deployed data2 contract"]
    end

    UI --> Frontend
    Frontend --> UI
    Frontend -.->|"same-origin /api"| VercelProxy
    VercelProxy --> API
    UI -->|"HTTPS REST /api/*"| API
    Signer -->|"tenant RPC via /api/lsp proxy"| API
    UI <-->|"login / checkout / funding tx signing"| Wallet
    Organizer -->|"HTTPS REST /api/*"| API

    API -->|"operator RPC: lsp_register_tenant"| HostedLSP
    API -->|"tenant RPC proxy; never operator token"| HostedLSP
    API -->|"internal authenticated HTTP"| MerchantWorker
    API --> DB
    API -->|"enqueue jobs"| Jobs
    API -->|"CKB RPC reads / verification"| CKB
    Jobs --> DB
    Jobs -->|"verify invoice status"| MerchantWorker
    MerchantWorker --> DB
    MerchantWorker -->|"node JSON-RPC"| MerchantNode
    IssuerWorker --> DB
    IssuerWorker -->|"sign / submit / confirm"| CKB
    Operator -->|"private operator RPC + allowlist CLI"| HostedLSP
    Operator --> DB

    HostedLSP -->|"public P2P"| Routing
    Tenants <-->|"private hosted channel U–T"| Trampoline
    Trampoline <-->|"channels + routing"| Routing
    Routing <-->|"ordinary Fiber routing"| MerchantNode
    MerchantNode -->|"CKB RPC reads"| CKB
    CKB -->|"validates ticket Cell via type script"| TicketScript

    classDef browser fill:#eef7ff,stroke:#4b7bec,color:#111;
    classDef backend fill:#f4fbe9,stroke:#6a9f2b,color:#111;
    classDef fiber fill:#fff4e8,stroke:#d97a16,color:#111;
    classDef ckb fill:#f3efff,stroke:#7254c9,color:#111;
    class UI,Signer,Wallet,Organizer browser;
    class API,DB,Jobs,MerchantWorker,IssuerWorker,Operator backend;
    class Trampoline,Tenants,Routing,MerchantNode fiber;
    class CKB,TicketScript ckb;
```

### Payment-to-ticket sequence

```mermaid
sequenceDiagram
    actor Attendee
    participant Web as Reune web app
    participant Wallet as JoyID via CCC
    participant API as Reune API
    participant DB as PostgreSQL
    participant MW as Merchant worker
    participant LSP as Hosted LSP
    participant Fiber as Fiber network
    participant MN as Merchant Fiber node
    participant Issuer as CKB issuer worker
    participant CKB as CKB testnet

    Attendee->>Web: Select paid ticket
    Web->>Wallet: Sign canonical checkout intent
    Wallet-->>Web: Signature
    Web->>API: POST /api/orders
    API->>DB: Lock ticket type, reserve inventory, insert order
    DB-->>API: Order RESERVED
    API->>MW: Create invoice for order
    MW->>MN: Check inbound liquidity, call new_invoice
    MN-->>MW: Fiber invoice + payment hash
    MW-->>API: Invoice terms
    API->>DB: Payment OPEN, order PAYMENT_PENDING, schedule jobs
    API-->>Web: Fiber invoice + payment hash

    Web->>Web: Confirm amount + max fee budget
    Web->>LSP: Tenant RPC payInvoice through API proxy
    LSP->>Fiber: Route payment from tenant channel
    Fiber->>MN: Deliver TLC to merchant node
    MN->>MW: Invoice status Paid
    MW-->>API: Merchant-verified status Paid
    API->>DB: Verify hash/amount/currency, mark order PAID, reserved dec - sold inc
    API->>DB: Insert ticket PENDING_ISSUANCE + ISSUE_TICKET job
    Issuer->>DB: Claim ISSUE_TICKET job
    Issuer->>CKB: Sign + broadcast + wait for committed ticket Cell
    CKB-->>Issuer: Committed transaction + live Cell
    Issuer->>DB: Ticket ISSUED, order TICKET_ISSUED
    Web->>API: Poll order status
    API-->>Web: Ticket issues
    Web->>API: GET /api/tickets/:id/verification
    API->>CKB: Read live Cell + transaction
    CKB-->>API: Cell/transaction state
    API-->>Web: Verified on CKB
    Attendee->>Web: Show QR pass
    Web->>API: POST /api/tickets/:id/qr
    API-->>Web: Server-signed admission token
    Attendee->>Web: Present QR at door
```

> The sequence above is the happy path. Failure and recovery behavior is described in [Known limitations](#known-limitations), [Security considerations](#security-considerations), and the architecture docs linked at the end of this section.

### Component responsibilities

| Component | Responsibility |
|---|---|
| **Reune web app** | Event discovery, checkout, JoyID wallet interaction, browser-held Fiber signer/tenant state, organizer workspace, ticket wallet, ticket verification display, and scanner UI. |
| **Browser-held Fiber signer** | Owns tenant RootSigner and channel signing keys in encrypted browser storage (`BrowserStorage` / IndexedDB); opens/funds channels, pays invoices, closes channels cooperatively. Never gives attendee keys to the backend. |
| **JoyID wallet** | CKB testnet wallet/signer for login challenge signatures, checkout intents, and channel funding transaction witnesses. |
| **Reune API** | Fastify service and privileged proxy. Holds the LSP operator token, authenticates wallet sessions, manages events/orders/payments/tickets, proxies tenant LSP RPC and rate limits public routes. |
| **PostgreSQL** | Source of business state: users, organizer allowlist, sessions/challenges, events, ticket types/prices, orders, payments, ticket deployments, tickets, issuance attempts, jobs, idempotency, merchant worker records. |
| **API job worker** | Claims PostgreSQL jobs for reservation expiry and payment reconciliation polling; releases inventory only after confirming the merchant invoice can no longer settle. |
| **Merchant worker** | The only process that talks to the merchant Fiber node RPC. Creates/queries/cancels invoices idempotently, verifies merchant `Paid` status, never exposes preimage or keys. |
| **Hosted LSP** | Runs the public trampoline node `T` and isolated hosted tenant runtimes so attendees do not operate nodes. Handles tenant routing/buffering and tenant-scoped RPC with Biscuit tokens. It is **not** the merchant payment receiver. |
| **Dedicated merchant Fiber node** | Standalone `fnn` with its own keys, data dir, channels, and inbound liquidity. Receives payments through ordinary Fiber routing and holds the authoritative invoice state (`Paid`) used for settlement verification. |
| **CKB issuer worker** | Isolated process holding the issuer CKB key; builds/signs/persists/broadcasts/confirms ticket Cell issuance. |
| **CKB blockchain + ticket type script** | Verifiable ticket Cell ownership and non-transferable asset rules: canonical Type ID, recipient binding, issuer-gated mint, no spend of an existing ticket. |
| **Organizer / scanner** | Organizers manage events and publish/sell tickets; staff scanners submit signed QR tokens/ticket IDs to the check-in API with a staff token, enforcing single-use redemption. |

Architecture references: [`docs/architecture/system-overview.md`](docs/architecture/system-overview.md), [`docs/architecture/fiber-payment-design.md`](docs/architecture/fiber-payment-design.md), [`docs/architecture/ckb-ticket-design.md`](docs/architecture/ckb-ticket-design.md), [`docs/architecture/ticket-verification-and-issuance.md`](docs/architecture/ticket-verification-and-issuance.md), [`docs/architecture/ticket-purchase-flow.md`](docs/architecture/ticket-purchase-flow.md).

---

## Hosted LSP vs. merchant Fiber node

These are **two distinct Fiber roles**, with different keys, topology, liquidity, and trust:

| Aspect | Hosted LSP (`fnn v0.11.0-rc1`) | Dedicated Reune merchant Fiber node (`fnn v0.11.0-rc1`) |
|---|---|---|
| **Purpose** | Let attendees use Fiber from a browser without running a node; provide routing, tenant runtimes, and buffering. | Receive Reune ticket payments as the merchant. |
| **Topology** | One public trampoline node `T` plus isolated `HostedTenantActor` runtimes with private channels `U–T`. Tenant has no public P2P listener. | Standalone Fiber node with its own data directory, node/channel keys, and CKB key. |
| **Keys** | LSP holds operator/tenant protocol keys; attendee owns RootSigner + channel signing keys (LSP cannot sign attendee updates). | Merchant node holds its own node/channel keys; merchant worker holds only node RPC credential. |
| **RPC exposure** | Tenant RPC/WS authenticated with Biscuit tokens; operator RPC is privileged and never public. | Node RPC is private/loopback; called only by the merchant worker. |
| **Liquidity** | May contribute `remoteFundingAmount` per hosted tenant channel; needs on-chain CKB for tenant channel contributions. | Must have inbound `remoteBalance` on a ready receiving channel, typically from an LSP → merchant public channel. |
| **Invoice role** | Routes/pays tenant invoices; provides trampoline routing. | Creates the merchant invoice (`new_invoice`, normal invoice), receives via TLC, and is the authoritative `get_invoice` source. |
| **Trust boundary** | Service trust: controls registration/routing/availability, not attendee signing keys. | Reune server-side merchant hot key; isolated process/data dir on testnet only. |
| **What it must never be conflated with** | Must not be used as the merchant payment receiver or public operator token endpoint. | Must not be an attendee tenant or hold the LSP operator token. |

The topology is recorded in [`docs/adr/0001-merchant-topology.md`](docs/adr/0001-merchant-topology.md) and designed in [`docs/architecture/fiber-payment-design.md`](docs/architecture/fiber-payment-design.md).

---

## Features

#

### Planned

See [Roadmap](#roadmap).

---

## For Hackathon Judges

### Public testing URL and API tunnel

> **Public frontend:** https://reune-vert.vercel.app/
>
> **API tunnel:** available upon request. The demo backend is exposed through a temporary HTTPS tunnel that lasts **about one hour** at a time. If the page loads but API calls fail, the tunnel has likely expired — ask the Reune team for a fresh tunnel URL. Do not commit tunnel URLs, private keys, tokens, or credentials.
>
> The hosted frontend calls same-origin `/api/*`, which its Vercel serverless proxy forwards to the current API tunnel (`REUNE_API_TUNNEL_URL` in the Vercel project). For direct API checks, use the frontend origin while the proxy is active, or use the current tunnel URL supplied by the team on request. For a fully independent run, follow [Running the full infrastructure yourself](#running-the-full-infrastructure-yourself).

### Access/credential placeholders

Judges test on **testnet only**. No real funds are involved.

| Item | Value | Notes |
|---|---|---|
| Frontend URL | https://reune-vert.vercel.app/ | Public Vercel deployment |
| API base URL | Same-origin `/api/*` via the frontend; direct tunnel URL available upon request | Temporary tunnel lasts about one hour per session; request a fresh URL if API calls fail |
| Staff check-in token | `<CHECKIN_TOKEN_PROVIDED_PRIVATELY>` | Needed for live scanner/check-in API; **never committed** |
| Organizer wallet allowlist | Operator approves judge wallet address | Judge needs a JoyID testnet wallet; operator runs `db:approve-organizer --address <ckt1...> --label "Judge"` |
| Test wallet | Judge's JoyID **testnet** wallet funded from CKB testnet faucet | First-time Fiber channel funding uses `VITE_CHANNEL_CKB` (current local preview default **1,000 CKB** plus a small fee; check deployed config) |

### Judge testing flow (attendee / payment)

1. Open **https://reune-vert.vercel.app/** in a desktop browser (Chrome, Brave, or Firefox). If API-backed actions fail because the short-lived tunnel expired, ask the Reune team for a fresh tunnel URL (available upon request).
2. Choose a **paid** event/ticket type (for example, seeded **Founders Breakfast**, **Neon Frequencies**, or **CKB Builders Night**).
3. Continue to checkout, connect a **JoyID testnet wallet** funded with testnet CKB. Approve JoyID prompts; create/unlock the local Fiber channel passphrase when asked.
   - First-time users may register a hosted tenant and open a Fiber channel; keep the tab open while this completes.
   - The new channel-open confirmation dialog shows your contribution, LSP remote contribution, max fee, and channel capacity.
4. Confirm the ticket payment. The custom **Fiber payment** dialog shows ticket amount, max routing fee, and source of funds (channel local balance).
5. Wait for the merchant node to report `Paid`; the app then shows the ticket issuing on CKB and finally `ISSUED`.
6. Open the ticket page. Check:
   - **Verified on CKB** with confirmation count and tx hash.
   - QR pass rendered from the server-signed admission token.
   - `/fiber` shows your channel local balance, remote/LSP balance, state, and identifiers.
7. Optional: on `/fiber`, test **Close channel & return balance** with the confirmation card; only your remaining local balance returns after closing confirmation on CKB; spent ticket payments are not refunded.
8. **Note** All this must be done, while, the node wil be ran by me or expose my tunnel 




> The API tunnel is temporary (about one hour per session). If the frontend loads but API requests fail or time out, the tunnel may have expired — request a fresh tunnel URL from the team. Endpoint behavior is also implemented by the local/VPS API; see [API overview](#api-overview). Rate limits apply to public routes; if you receive `429 rate_limited`, wait for the `retryAfterSeconds` window and retry.

### Notes for testers

- **Do not use mainnet funds or real private keys.** Everything is CKB testnet / Fiber testnet.
- Keep the checkout tab open during tenant/channel setup and payment; Fiber settlement is interactive and the payer must stay online.
- A browser/tenant/channel is tied to its **browser storage** (localStorage + IndexedDB). Reusing the same browser may reuse an existing channel; clearing site data creates a new tenant/channel context (and loses local keys needed to close old channels). Use a fresh browser profile for clean tests.
- First-time channel opening locks a funding contribution from your JoyID testnet wallet on-chain once (default local preview `VITE_CHANNEL_CKB=1000` CKB + fee; deployed env may differ). Ticket payments spend the resulting **channel local balance** off-chain; the JoyID on-chain wallet does not change per ticket purchase.
- The **313 CKB ticket Cell** is a non-spendable storage deposit funded by Reune's issuer wallet, not a refund of the ticket price. It may appear as a received Cell/balance in a wallet indexer.
- The **Fiber invoice** starts with `fibt...`; the **payment hash** is `0x...` hex and is displayed separately as “Payment hash”.
- If the organizer/scanner UI asks for a staff token, use the value supplied privately by the team (`CHECKIN_TOKEN`), not a token from the repository.
- The deployment's signed QR token is verified server-side; the on-page QR visual is currently a deterministic placeholder renderer, so use the displayed/pasted token or API for scanner testing.

---

## Technology stack

| Layer | Actual stack |
|---|---|
| **Web app** | React 18, TypeScript, Vite 5, custom lightweight router/store; product UI under `apps/web/src/product`; localStorage persistence |
| **Browser wallet** | `@ckb-ccc/ccc` 1.3.8, JoyID testnet popup signer (CCC `JoyId.CkbSigner`) |
| **Browser Fiber client** | `fiber-lsp-sdk` 0.1.1 (WASM), `BrowserStorage` (IndexedDB + encrypted storage), CCC chain provider |
| **API** | Node.js >= 24, TypeScript, Fastify 5, Drizzle ORM, `postgres` client, `@fastify/cors`, `@noble/hashes`, `@ckb-ccc/ccc`, `fiber-lsp-sdk` |
| **Database** | PostgreSQL (pg/postgres-js; Drizzle migrations under `apps/api/drizzle`) |
| **Merchant worker** | Node.js >= 24, TypeScript, Fastify 5, `postgres`; typed JSON-RPC adapter to merchant `fnn` |
| **Fiber nodes** | `fnn` Fiber `v0.11.0-rc1` on CKB testnet (`Fibt`): Hosted LSP (`fiber, ckb, rpc, lsp`) + standalone merchant node (`fiber, ckb, rpc`) |
| **Fiber auth** | Biscuit operator/tenant tokens (operator token server-side only; tenant RPC method allowlist) |
| **CKB ticket contract** | Rust `no_std` CKB type script (`packages/ticket-script/contract`), `riscv64imac-unknown-none-elf` target, `ckb-testtool` integration tests, deployed testnet `data2` code hash/outpoint recorded in `packages/ticket-script/deployment/` |
| **CKB issuance/verification** | `@ckb-ccc/ccc` private-key signer in isolated issuer worker; raw CKB JSON-RPC chain reader + official-ticket predicate |
| **Frontend delivery** | Vercel static build; root `vercel.json` build/output + SPA rewrite; optional Vercel serverless `/api/*` proxy (`api/[...path].js`) to a local HTTPS tunnel |
| **VPS deployment** | Docker Compose, `fnn` Dockerfile, app Dockerfile, Caddy TLS proxy, setup/bootstrap/health scripts (`deploy/`) |
| **Testing/tooling** | `tsx`, Node `node:test`, Drizzle Kit, shell scripts, pnpm workspace, Rust/Cargo/Make, validation harness (`validation/harness.mjs`) |

---

## Repository structure

```text
Reune/
├── README.md                         # This judge-ready overview
├── AGENTS.md                         # Engineering operating manual
├── ARCHITECTURE.MD                   # Early architecture draft (see docs/ for authoritative docs)
├── package.json                      # Root workspace scripts
├── pnpm-workspace.yaml               # apps/* workspace
├── pnpm-lock.yaml
├── vercel.json                       # Vercel frontend build/output + SPA rewrite
├── .dockerignore / .gitignore
├── api/
│   └── [...path].js                  # Vercel serverless /api/* proxy to local API tunnel
├── apps/
│   ├── api/                          # Fastify API, job worker, issuer worker
│   │   ├── drizzle/                  # Forward-only SQL migrations + metadata
│   │   ├── src/
│   │   │   ├── assets/               # Asset registry, CKB/UDT seams
│   │   │   ├── auth/                 # Signed checkout intent + wallet session auth
│   │   │   ├── db/                   # Drizzle schema/client/seed/migrations/CLIs
│   │   │   ├── events/               # Public event reads + organizer event service
│   │   │   ├── http/                 # Rate limiting
│   │   │   ├── issuance/             # Ticket issuance service + issuer worker
│   │   │   ├── jobs/                 # Durable job queue/worker/handlers
│   │   │   ├── merchant/             # Merchant worker HTTP client/types
│   │   │   ├── orders/               # Order creation/reservation
│   │   │   ├── payments/             # Invoice/settlement orchestration
│   │   │   ├── routes/               # auth, checkout, events, organizer, tickets
│   │   │   ├── server.ts             # API entrypoint, LSP proxy, rate limiting
│   │   │   └── ticket/               # Ticket payload/verifier/chain/QR
│   │   └── test/                     # API unit + PostgreSQL DB tests
│   ├── merchant/                     # Merchant worker (loopback internal API)
│   │   ├── src/app.ts                # Authenticated internal HTTP routes
│   │   ├── src/config.ts             # Env validation
│   │   ├── src/fiber/                # Typed merchant node JSON-RPC client/types
│   │   ├── src/invoices/             # Idempotent invoice service/store
│   │   └── src/store/                # PostgreSQL records store
│   └── web/                          # React + Vite product UI + legacy LSP spike
│       ├── index.html / lsp.html
│       ├── src/lib/                  # CCC/JoyID, Fiber funder/wallet, chain provider, config
│       ├── src/product/              # Product UI pages, store, components, styles
│       ├── src/App.tsx               # Retained dev LSP spike UI
│       └── vite.config.ts
├── packages/
│   └── ticket-script/                # Rust CKB ticket type script + CKB-VM tests
│       ├── contract/src/main.rs
│       ├── tests/                    # ckb-testtool integration tests
│       ├── Makefile / Cargo.*
│       └── deployment/               # manifest, db-record.json, preflight, README
├── docs/
│   ├── adr/                          # ADR-0001 … ADR-0011
│   ├── architecture/                 # Payment, CKB ticket, flow, DB, security docs
│   ├── implementation/               # Local LSP runbook, validation plan, canary, spike notes
│   └── product/requirements.md
├── deploy/                           # VPS deployment bundle
│   ├── docker-compose.yml
│   ├── Caddyfile
│   ├── .env.example
│   ├── docker/                       # fnn + app Dockerfiles
│   ├── config/                       # LSP/merchant config templates
│   ├── scripts/                      # setup, bootstrap-fiber, fiber-rpc, check-health
│   └── README.md
├── scripts/
│   └── share-local.sh                # Local preview + tunnel sharing helper
└── validation/                       # Phase-0 headless harness + run logs/env example
```

> `.env` files, `privkey.txt`, `exported-key`, local node data, and generated keys are intentionally excluded by `.gitignore`/`.dockerignore`. Never commit secrets.

---

## Getting started

### Prerequisites

- **Node.js 24+** (the Fiber LSP SDK requests Node 24; earlier Node may typecheck/build but is not the supported target).
- **pnpm 10.x**.
- **PostgreSQL 15+**.
- **Fiber `fnn` `v0.11.0-rc1`** built from `https://github.com/nervosnetwork/fiber` for full payment flow.
- **Rust + Cargo** for the ticket type script (and optionally Fiber if building locally).
- **CKB testnet** wallets funded from a testnet faucet: LSP node wallet, merchant node wallet, CKB ticket issuer wallet, attendee/organizer JoyID testnet wallets.
- Optional: `biscuit` CLI (`biscuit-cli 0.6.0-beta.2`), `ckb-cli`, Docker/Compose for VPS deployment, Vercel account for frontend hosting.

### 1. Clone/install

```sh
git clone https://github.com/beebozy/REUNE.git
cd Reune
pnpm install
```

### 2. Configure environment files

Copy the example files and fill placeholders **locally** (never commit `.env`):

```sh
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env
cp apps/merchant/.env.example apps/merchant/.env
cp deploy/.env.example deploy/.env   # only for the VPS Compose flow
```

See [Environment variables](#environment-variables) for what each file expects.

### 3. Database setup

Create a local PostgreSQL database and apply forward-only migrations:

```sh
createdb reune
DATABASE_URL=postgres://localhost:5432/reune pnpm --filter @reune/api db:migrate
DATABASE_URL=postgres://localhost:5432/reune pnpm --filter @reune/api db:seed
DATABASE_URL=postgres://localhost:5432/reune pnpm --filter @reune/api db:seed-demo
DATABASE_URL=postgres://localhost:5432/reune pnpm --filter @reune/api db:record-deployment
```

- `db:seed` registers the native CKB testnet/devnet asset (UDT rows stay disabled; `UDT_ENABLED=false`).
- `db:seed-demo` seeds the matching demo catalog used by live checkout mappings.
- `db:record-deployment` records the CKB testnet ticket-script deployment (`packages/ticket-script/deployment/db-record.json`); the issuer worker refuses to start without an active deployment.
- Give the `DATABASE_URL` to API, workers, and merchant worker.

### 4. Fiber nodes and LSP

For a local Hosted LSP, follow [`docs/implementation/local-lsp-runbook.md`](docs/implementation/local-lsp-runbook.md):

1. Build `fnn` `v0.11.0-rc1` and fund its testnet CKB wallet.
2. Generate Biscuit keypair + operator token (least privilege includes `read/write("lsp")`, `read("node")`, `read/write("channels")`, `read/write("peers")`).
3. Configure `services: [fiber, ckb, rpc, lsp]`, RPC loopback (`8227` in the runbook; ensure `LSP_RPC_URL` in `apps/api/.env` matches your actual local port), P2P `8228`, Biscuit key paths, `lsp.max_active_tenants`, `max_buffer_duration_ms`, and CKB testnet RPC.
4. Start `fnn` and verify `lsp_get_status` with the operator token.

For the dedicated merchant node, start a **second** `fnn` process with a separate config/data directory/CKB key:

- `services: [fiber, ckb, rpc]` (no LSP),
- separate loopback P2P (`8328`) and RPC (`8327`),
- testnet chain and CKB RPC,
- connect it to the LSP trampoline public P2P address and open a **public** LSP → merchant channel with sufficient inbound liquidity for your maximum ticket price (see [`deploy/scripts/bootstrap-fiber.sh`](deploy/scripts/bootstrap-fiber.sh) and [`deploy/README.md`](deploy/README.md) for the automated topology bootstrap on a VPS).

### 5. Start Reune locally

Use separate terminals/processes from the repository root:

```sh
# API (default 127.0.0.1:8787; proxies tenant RPC and holds operator token)
pnpm --filter @reune/api dev

# Merchant worker (default 127.0.0.1:8790; talks only to merchant node RPC)
pnpm --filter @reune/merchant dev

# API job worker — reservation expiry and payment reconciliation
pnpm --filter @reune/api worker

# CKB issuer worker — requires ISSUER_PRIVATE_KEY + ISSUER_ENABLE_BROADCAST=true
pnpm --filter @reune/api worker:issuer

# Web app (http://localhost:5173, proxies /api to 127.0.0.1:8787)
pnpm --filter @reune/web dev
```

For a production-style preview build:

```sh
pnpm --filter @reune/web build
pnpm --filter @reune/web preview
```

Other useful root scripts: `pnpm typecheck`, `pnpm build`.

Local URLs (when running locally): web `http://localhost:5173` (dev) or Vite preview port; API `http://127.0.0.1:8787`; LSP tenant/operator RPC commonly `http://127.0.0.1:8227`; merchant RPC commonly `http://127.0.0.1:8327`; merchant worker `http://127.0.0.1:8790`.

### 6. Organizer setup

Organizer access requires a JoyID testnet wallet on the allowlist:

```sh
# derive lock hash from the organizer's CKB testnet address and add/refresh allowlist row
pnpm --filter @reune/api db:approve-organizer \
  --address <ckt1...> --label "Organizer name"

# remove an organizer
pnpm --filter @reune/api db:approve-organizer --address <ckt1...> --revoke
```

Then open `/login?role=creator` and use **Continue with JoyID wallet**. The wallet must be funded and able to sign the login challenge.

---

## Environment variables

All files below have checked-in `.env.example` templates. Values must be supplied locally/through your secret manager; never commit real secrets.

### `apps/api/.env`

| Variable | Purpose | Example / notes |
|---|---|---|
| `PORT` | Fastify API port | `8787` |
| `HOST` | Bind address | `127.0.0.1`; `0.0.0.0` behind reverse proxy |
| `WEB_ORIGIN` | Single allowed browser origin for CORS | `http://localhost:5173` or exact Vercel origin |
| `LSP_RPC_URL` | Hosted LSP JSON-RPC URL (server-side only) | `http://127.0.0.1:8227` (match your local LSP config) |
| `OPERATOR_TOKEN` | Biscuit operator token for tenant registration | Secret; server-side only |
| `DATABASE_URL` | PostgreSQL connection URL | `postgres://admin@127.0.0.1:5432/reune` |
| `MERCHANT_WORKER_URL` | Merchant worker internal base URL | `http://127.0.0.1:8790` |
| `MERCHANT_API_SECRET` | Shared secret API ↔ merchant worker | Long random string |
| `CHECKIN_TOKEN` | Staff bearer token for check-in routes | Secret; also needed for scanner tests |
| `QR_SIGNING_SECRET` | Optional private HMAC secret for signed QR tokens (≥16 chars); falls back to value derived from `CHECKIN_TOKEN` when empty | Generate random |
| `CKB_NETWORK` | CKB network | `testnet` |
| `CKB_RPC_URL` | CKB testnet RPC for verification/issuance | `https://testnet.ckb.dev/rpc` (or your endpoint) |
| `ISSUER_PRIVATE_KEY` | Issuer wallet key matching pinned ticket deployment issuer lock hash | **Only** issuer process needs it; testnet only |
| `ISSUER_ENABLE_BROADCAST` | Explicit opt-in for signing/broadcasting issuance | `true` for issuer worker; `false` otherwise |
| `UDT_ENABLED` | Multi-asset feature flag (unapproved; keep off) | `false` |

### `apps/web/.env`

| Variable | Purpose | Example / notes |
|---|---|---|
| `VITE_LSP_NODE_PUBKEY` | Hosted LSP public node id without `0x` | From `lsp_get_status.public_node_id` |
| `VITE_API_BASE_URL` | API base URL used by browser | Empty for same-origin Vercel/dev proxy; `https://<API_DOMAIN>` when split |
| `VITE_CKB_RPC_URL` | Trusted CKB testnet RPC for chain provider/display | `https://testnet.ckb.dev/rpc` |
| `VITE_CHANNEL_CKB` | Attendee contribution when opening a new Fiber channel (whole CKB) | `1000` in example; deployed env may differ |
| `VITE_LSP_REMOTE_FUNDING_CKB` | LSP remote contribution/reserve per channel | `100` for default LSP config (`99 + 1 CKB`) |
| `VITE_MAX_PAYMENT_FEE_CKB` | Client max payment routing fee budget (whole CKB; optional env) | default `1` in code |
| `VITE_JOYID_APP_URL` | Optional JoyID app origin override | default detected by CCC testnet client |

> Vite bakes `VITE_*` values into the frontend bundle at **build time**. Changing env requires rebuilding/redeploying; existing built previews keep old values until rebuilt.

### Vercel project variables (hosting / optional serverless proxy)

| Variable | Purpose | Example / notes |
|---|---|---|
| `VITE_*` | Same frontend build-time variables as `apps/web/.env` | Set in the Vercel project; redeploy after changes |
| `REUNE_API_TUNNEL_URL` | Upstream HTTPS tunnel URL for root `api/[...path].js` | Only needed when using the same-origin serverless `/api/*` proxy; it points to the local API (`localhost:8787`) through a tunnel. Never commit the tunnel URL if it is private. |

### `apps/merchant/.env`

| Variable | Purpose | Example / notes |
|---|---|---|
| `MERCHANT_PORT` | Merchant worker port | `8790` |
| `MERCHANT_HOST` | Merchant worker bind host | `127.0.0.1` |
| `MERCHANT_API_SECRET` | Shared secret requiring bearer auth on internal API | Match API value |
| `DATABASE_URL` | PostgreSQL (invoice idempotency records) | Same DB as API |
| `MERCHANT_FIBER_RPC_URL` | Dedicated **merchant** Fiber node JSON-RPC | `http://127.0.0.1:8327` (or `:18227` for local custom port) |
| `MERCHANT_FIBER_NETWORK` | `testnet` or `devnet` | `testnet` |
| `MERCHANT_INVOICE_EXPIRY_SECONDS` | Invoice expiry | `900` (10–15 min recommended) |
| `MERCHANT_INVOICE_FINAL_EXPIRY_DELTA_MS` | Fiber final expiry delta | `9600000` |
| `UDT_ENABLED` | Keep false for CKB-only MVP | `false` |
| `MERCHANT_WORKER_ID` | Stable worker identity in logs/leases | optional |

### `deploy/.env` (VPS Compose only)

| Variable | Purpose |
|---|---|
| `VPS_PUBLIC_IP` | Static public IPv4 used in Fiber `announced_addrs` and peer bootstrap |
| `API_DOMAIN` | Caddy TLS hostname (A record → VPS IP) |
| `WEB_ORIGIN` | Exact Vercel frontend origin |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | PostgreSQL credentials |
| `LSP_FIBER_KEY_PASSWORD`, `MERCHANT_FIBER_KEY_PASSWORD` | CKB key encryption passwords (distinct, backed up) |
| `OPERATOR_TOKEN` | Leave blank for `setup.sh` to generate/write, or supply existing |
| `MERCHANT_API_SECRET`, `CHECKIN_TOKEN`, `QR_SIGNING_SECRET` | Internal secrets |
| `ISSUER_PRIVATE_KEY`, `ISSUER_ENABLE_BROADCAST`, `CKB_NETWORK`, `CKB_RPC_URL` | CKB issuance config |
| `CHANNEL_CKB` | LSP → merchant public channel capacity (merchant inbound liquidity) |
| `UDT_ENABLED` | Keep `false` |

### `validation/.env` (Phase-0 harness only)

`OPERATOR_TOKEN`, `ATTENDEE_PRIVATE_KEY` (funded testnet), `LSP_PUBKEY`; optional `LSP_RPC_URL`, `CKB_RPC_URL`, `CHANNEL_CKB`, `MERCHANT_INVOICE`, `NETWORK_DEPS_FILE`. This harness is disposable and not imported by product code.

---

## API overview

All routes are prefixed `/api` on the API service (and exposed through the Vercel serverless `/api/*` proxy when deployed). Public routes are rate-limited; staff/organizer routes require the described headers.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/health` | none | `{ ok: true }` liveness |
| GET | `/api/assets?network=testnet` | none | Enabled assets (CKB only by default; UDT disabled) |
| POST | `/api/auth/challenge` | none | Create wallet login challenge (`address`, `lockHash`) |
| POST | `/api/auth/verify` | wallet signature | Verify login signature, consume nonce, issue bearer session |
| GET | `/api/auth/me` | Bearer session | Current session user + `isOrganizer` |
| POST | `/api/auth/logout` | Bearer session | Revoke session |
| POST | `/api/tenants/register` | none (privileged proxy uses server operator token) | Register hosted LSP tenant proof through API |
| POST | `/api/lsp` | tenant Bearer token | Tenant-scoped Fiber JSON-RPC proxy (method allowlist) |
| GET | `/api/events` | none | Published events + ticket types, inventory, prices |
| GET | `/api/events/:idOrSlug` | none | Published event detail |
| GET | `/api/organizer/events` | organizer session | Organizer's events + stats |
| GET | `/api/organizer/events/:id` | organizer session | Organizer event detail |
| POST | `/api/organizer/events` | organizer session | Create event with validated ticket types/prices/capacity/perks |
| PATCH | `/api/organizer/events/:id` | organizer session | Update fields/status/ticket types with inventory constraints |
| POST | `/api/orders` | signed checkout intent | Validate intent, server-price inventory reservation, create order |
| POST | `/api/orders/:id/invoice` | signed checkout intent | Create/recover idempotent merchant invoice for order |
| GET | `/api/orders/:id` | none (UUID access; demo) | Order + payment + ticket view |
| POST | `/api/payments/:paymentHash/refresh` | none (demo refresh) | Verify merchant status and settle/fulfill idempotently |
| GET | `/api/tickets/:id` | none (UUID access; demo) | Serialized ticket record |
| GET | `/api/tickets/:id/verification` | none | CKB on-chain official-ticket verification result |
| POST | `/api/tickets/:id/qr` | none (issued ticket UUID) | Mint server-signed static QR admission token |
| POST | `/api/check-in` | `Authorization: Bearer <CHECKIN_TOKEN>` | Staff check-in by signed QR token |
| POST | `/api/tickets/:id/check-in` | `Authorization: Bearer <CHECKIN_TOKEN>` | Staff check-in by ticket ID |

> Auth/session hardening beyond the MVP is ongoing: attendee-facing routes use UUID access in this testnet demo and should be gated by production auth/rate limits before real deployment. See [Security considerations](#security-considerations) and [Known limitations](#known-limitations).

---

## Running the full infrastructure yourself

### Option A — VPS with Docker Compose (recommended for independent deployment)

The `deploy/` bundle contains everything needed to run PostgreSQL, Hosted LSP, merchant Fiber node, merchant worker, API, API job worker, issuer worker, and Caddy TLS on one Ubuntu 24.04 VPS. See [`deploy/README.md`](deploy/README.md) for full details; summary:

1. **Provision** a VPS (ideally 4 vCPU / 8 GB RAM / 75 GB disk) with Docker Engine + Compose plugin, static public IPv4, ports `80/443/8228/8328` open publicly (keep `8227/8327/8787/8790/5432` private/loopback).
2. **Configure** `deploy/.env` (`VPS_PUBLIC_IP`, `API_DOMAIN` with DNS A record, `WEB_ORIGIN`, Postgres passwords, distinct Fiber key passwords, `MERCHANT_API_SECRET`, `CHECKIN_TOKEN`, `ISSUER_PRIVATE_KEY`, `CHANNEL_CKB`, etc.).
3. **Prepare two separate funded CKB testnet node keys** at `deploy/data/lsp/ckb/key` and `deploy/data/merchant/ckb/key` (LSP wallet must cover `CHANNEL_CKB` + 100 CKB per tenant channel; merchant wallet needs fee buffer).
4. **Generate/render configs:**

   ```sh
   cd deploy
   ./scripts/setup.sh
   ```

   This creates Biscuit keys/operator token if missing, renders `config/lsp/config.yml` and `config/merchant/config.yml`, and checks CKB key files. It uses Dockerfile-built `fnn v0.11.0-rc1` from upstream Fiber.
5. **Build images and initialize DB:**

   ```sh
   docker compose build
   docker compose up -d postgres
   docker compose run --rm --no-deps api pnpm --filter @reune/api db:migrate
   docker compose run --rm --no-deps api pnpm --filter @reune/api db:seed-demo
   docker compose run --rm --no-deps api pnpm --filter @reune/api db:record-deployment
   docker compose up -d
   ```

   (Add `db:seed` if you need a non-demo catalog seed; `db:record-deployment` requires the active deployment record.)
6. **Bootstrap Fiber topology** after both nodes and wallets are ready:

   ```sh
   ./scripts/bootstrap-fiber.sh
   ./scripts/check-health.sh
   ```

   The bootstrap script waits for RPC, connects the merchant node to LSP public P2P, opens a public LSP → merchant channel for at least `CHANNEL_CKB` if needed, waits for `ChannelReady`, and prints the LSP public node id. See `deploy/README.md` for firewall/backup/operations notes.
7. **Deploy frontend to Vercel** using root build command `pnpm --filter @reune/web build`, output `apps/web/dist`, env `VITE_API_BASE_URL=https://<API_DOMAIN>`, `VITE_LSP_NODE_PUBKEY=<public node id>`, `VITE_CKB_RPC_URL`, `VITE_CHANNEL_CKB`, `VITE_LSP_REMOTE_FUNDING_CKB=100`, `VITE_MAX_PAYMENT_FEE_CKB=1`; update `WEB_ORIGIN` on the VPS and redeploy/restart API if it changes.

### Option B — Local nodes + local services

1. Build and start Hosted LSP and merchant `fnn` following [`docs/implementation/local-lsp-runbook.md`](docs/implementation/local-lsp-runbook.md) and the merchant topology above. Use distinct data dirs/keys/ports; keep RPC loopback-only.
2. Generate LSP CKB keys and a Biscuit operator token; fund LSP/merchant (and issuer) testnet wallets; connect merchant to LSP and open a public LSP → merchant channel with inbound liquidity for your ticket price.
3. Fill `apps/api/.env`, `apps/web/.env`, `apps/merchant/.env`; run Postgres migrations/seeds/record deployment; start API, merchant worker, job worker, issuer worker, and web as shown in [Getting started](#getting-started).
4. For a public demo without a VPS, `scripts/share-local.sh` starts the local preview and prints a public tunnel URL (session-based free tunnel; the team must keep the stack/tunnel online). `apps/web/vite.config.ts` proxies `/api` for preview/dev and allows configured tunnel hostnames.

### CKB ticket script deployment reference

The ticket script has been compiled and deployed to CKB testnet as an immutable `data2` code Cell; the deployment manifest, public db record, and verification/issuance services are in `packages/ticket-script/deployment/` and `apps/api/src/ticket/`. To build/test locally:

```sh
cd packages/ticket-script
make prepare    # adds riscv64imac-unknown-none-elf target
make test       # builds RISC-V contract and runs CKB-VM integration tests
make build
```

Never put private keys or signed transactions in the deployment directory. The issuer worker requires `ISSUER_PRIVATE_KEY` matching the deployment's pinned issuer lock hash and `ISSUER_ENABLE_BROADCAST=true`; keep the issuer key isolated to that process.

---

## Testing and verification

### Commands

```sh
# Type checks / builds
pnpm -r typecheck
pnpm --filter @reune/web build

# API unit tests (no database)
pnpm --filter @reune/api test:unit

# PostgreSQL-backed API tests; DB name must end in _test and is reset by tests
createdb reune_test
TEST_DATABASE_URL=postgres://localhost:5432/reune_test \
  pnpm --filter @reune/api test:db

# Merchant worker tests
pnpm --filter @reune/merchant test

# Ticket contract build + CKB-VM integration tests
cd packages/ticket-script
make test
```




---



### Payment and ticket integrity

- **Never trust browser payment success.** Only merchant-node `Paid` status with matching payment hash, amount, currency, and asset snapshot authorizes fulfillment.
- **Idempotency and transactions.** Invoice creation is idempotent by `orderId`; order status transitions use row locks/transactions; unique constraints guard payments/tickets/check-in; retries resume signed issuance transactions instead of double-minting.
- **Inventory protection.** Row locks and database check constraints prevent overselling; reservations expire with an invoice-state check before release, and late payments are handled explicitly (`PAID` / `PAID_UNFULFILLED`).
- **QR tokens.** Static signed tokens bind ticket uid, event, order, expiry, and nonce with HMAC-SHA-256; scanner routes require staff bearer auth and single-use redemption. Rotating QR/stronger organizer sessions are future hardening.
- **Rate limiting.** In-memory fixed-window limits protect public API routes (tenant registration, auth, events, orders, payments, tickets, check-in, LSP proxy, organizer routes); per-instance only.
- **Testnet only.** Do not treat these keys, addresses, contracts, or payment flows as production/mainnet-ready. No automated refunds; no production KMS/HSM custody.

### Operational safety

- Keep exactly one LSP process and one merchant node/worker per data directory/keys. Never run duplicate concurrent writers against signing state (MuSig2 nonce reuse risk).
- Back up LSP/merchant data dirs, keys/passwords, and PostgreSQL; test restore. Daily/weekly VPS snapshot backup is not a substitute for tested restore.
- Monitor merchant channel readiness/inbound `remoteBalance`, LSP tenant/on-chain balance, worker health, and issuer balance. Stop accepting orders before inbound liquidity runs out.
- Public demo tunnels/quick-tunnel limits and unauthenticated local API endpoints are for temporary testnet testing; contact the team/restart stack if the tunnel expires. Rate limits and auth should be hardened before exposing a wider public deployment.

---



---

## Roadmap


### Product & organizer features

- **Cancellation and reissuance:** complete off-chain ticket cancellation/revocation/reissuance workflow with inventory release and recovery states; keep CKB Cell lifecycle rules explicit (on-chain reclamation requires future dual-authority design).
- **Organizer analytics:** complete server-backed dashboards for sales, inventory, check-ins, paid orders, and issued tickets; replace remaining local attendee/order demo data in the creator workspace.
- **Wallet integrations:** support additional CCC-compatible CKB signers beyond JoyID popup; add attendee wallet-session account UI and stronger organizer/scanner session controls (cookie/CSRF or equivalent hardening).
- **Mobile support:** responsive web improvements and mobile-friendly wallet/JoyID redirect/resume flows.
- **Refunds**

### Infrastructure & scaling

- Move from the local/Vercel+tunnel demo topology to the provided VPS Compose deployment with TLS, backups/restore drills, monitoring, rate limits at the edge, and testnet faucet/wallet funding runbooks.
- Evaluate PostgreSQL-backed durable Fiber SDK storage and multi-process lease/lock guarantees for merchant state if moving beyond the community browser SDK / hackathon topology.
- Production hardening before any mainnet consideration: audited key custody (KMS/HSM/separation of duties), fenced signer sessions, event delivery, channel force-close/watchtower operations, legal/accounting/payout review.

### Multi-asset & future credentials

- **UDT/stablecoin support** 
- **POAP / Proof of Attendance Protocol integration (future, not implemented):** after check-in/organizer attestation, explore optional verifiable attendance or participation credentials (on-chain CKB Cells or off-chain signed credentials) for event attendance and community recognition, with privacy/opt-in controls and no PII on-chain. This is roadmap only — no proof-of-attendance implementation exists currently.



---

## Contributing

Read [`AGENTS.md`](AGENTS.md) and the architecture/ADR documents before significant work.

1. **Inspect first:** understand affected services, schema/migrations, tests, and existing conventions; check `git status` before changing files.
2. **Plan non-trivial changes:** state objective, affected components, data/interface changes, failure cases, and testing strategy. Record significant architecture decisions as ADRs under `docs/adr/` (Context / Decision / Alternatives / Consequences).
3. **Keep boundaries:** attendee keys stay client-side; operator/merchant/issuer secrets stay server-side; never trust browser payment claims; payment status and ticket issuance state remain separate; preserve idempotency and same-process single-writer guarantees.
4. **Database changes:** generate/review forward-only SQL migrations (`pnpm --filter @reune/api db:generate`), never run destructive migrations against shared data, update constraints/indexes carefully.
5. **Tests are required:** add expected, invalid-input, authorization, failure, duplicate/retry, state-transition, and concurrency-relevant cases; run typechecks, builds, API unit/DB tests, merchant tests, and ticket-script tests when relevant.
6. **Secrets hygiene:** never commit `.env`, tokens, private keys, preimages, exported keys, or real credentials; use placeholders in examples and redact logs. Keep `.env.example` files free of real values.
7. **Dependencies:** avoid adding dependencies/frameworks without clear justification; follow existing TypeScript/Fastify/Drizzle/React/Vite conventions and small modular services.
8. **Documentation:** update runbooks/architecture/README when behavior, setup, endpoints, or limitations change. Keep implemented, partial, and planned features clearly labeled.

For questions or reporting security issues, contact the Reune team privately rather than opening a public issue with credentials or vulnerable deployment details.

---

## License

Reune is released under the **MIT License**. See [`LICENSE`](LICENSE) for the full text; the root `package.json` declares `"license": "MIT"` and remains marked `"private": true` (it is not published to npm).

Third-party dependencies (Fiber, `fiber-lsp-sdk`, CCC, React, Fastify, Drizzle, etc.) are governed by their own licenses; the dependency lockfiles include third-party package license metadata.


### Documentation map

- Product requirements: [`docs/product/requirements.md`](docs/product/requirements.md)
- Runtime topology + trust boundaries: [`docs/architecture/system-overview.md`](docs/architecture/system-overview.md)
- Fiber payments / Hosted LSP / merchant receiving: [`docs/architecture/fiber-payment-design.md`](docs/architecture/fiber-payment-design.md)
- CKB ticket design: [`docs/architecture/ckb-ticket-design.md`](docs/architecture/ckb-ticket-design.md)
- Ticket verification/issuance: [`docs/architecture/ticket-verification-and-issuance.md`](docs/architecture/ticket-verification-and-issuance.md)
- End-to-end purchase flow + states/failure matrix: [`docs/architecture/ticket-purchase-flow.md`](docs/architecture/ticket-purchase-flow.md)
- Security/operations: [`docs/architecture/payments-security-and-operations.md`](docs/architecture/payments-security-and-operations.md)
- Local LSP runbook: [`docs/implementation/local-lsp-runbook.md`](docs/implementation/local-lsp-runbook.md)
- Fiber validation plan & log: [`docs/implementation/fiber-validation-plan.md`](docs/implementation/fiber-validation-plan.md)
- Ticket script deployment/canary docs: [`packages/ticket-script/deployment/README.md`](packages/ticket-script/deployment/README.md), [`docs/implementation/ticket-script-canary-deployment.md`](docs/implementation/ticket-script-canary-deployment.md)
- VPS deployment runbook: [`deploy/README.md`](deploy/README.md)
- Validation harness: [`validation/README.md`](validation/README.md)
- ADRs: [`docs/adr/0001-merchant-topology.md`](docs/adr/0001-merchant-topology.md) through [`docs/adr/0011-multi-asset-payments.md`](docs/adr/0011-multi-asset-payments.md)
