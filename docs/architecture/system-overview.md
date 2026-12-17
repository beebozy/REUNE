# Reune System Overview

> Status: proposed architecture with approved direction. Technical claims are
> labelled **Verified**, **Proposed**, **Assumption**, or **Needs validation**.
> The pre-build proof plan is `../implementation/fiber-validation-plan.md`.

## 1. Context

Reune is a web application with four runtime responsibilities:

1. Serve event, checkout, ticket, organizer, and scanner UI.
2. Hold business state: events, inventory, orders, payments, tickets, check-ins.
3. Receive Fiber payments as a Reune-operated merchant.
4. Issue and verify non-transferable ticket Cells on CKB testnet.

The MVP deliberately keeps these responsibilities in a modular monolith with a
small number of long-lived processes. It does not introduce microservices.

## 2. Runtime topology

```mermaid
flowchart LR
    subgraph Browser["Browser (untrusted)"]
        WEB["Reune web app"]
        WALLET["CKB wallet (JoyID via CCC)"]
        FSDK["Fiber LSP SDK<br/>tenant keys + channel signer"]
    end

    subgraph Reune["Reune infrastructure"]
        API["Reune API<br/>auth, events, orders,<br/>payments, tickets, check-in"]
        MW["Merchant worker<br/>invoice/settlement + node RPC client"]
        MNODE["Merchant Fiber node<br/>own keys + channels"]
        ISSUER["CKB issuance worker<br/>issuer hot wallet"]
        DB[("PostgreSQL")]
        JOBS["Job runner<br/>expiry, reconciliation,<br/>issuance retry"]
        LSPCFG["LSP operator client<br/>private operator RPC"]
    end

    subgraph Fiber["Fiber testnet"]
        LSP["Hosted LSP<br/>Public trampoline node T<br/>+ isolated tenant runtimes"]
        NET["Fiber network"]
    end

    subgraph CKB["CKB testnet"]
        RPC["CKB RPC"]
        CHAIN[("CKB chain")]
    end

    WEB -->|HTTPS| API
    WEB --> WALLET
    WEB --> FSDK
    FSDK <-->|tenant RPC + WS<br/>Biscuit token| LSP
    WALLET -->|sign funding / checkout| WEB

    API --> DB
    API --> JOBS
    API <-->|internal authenticated<br/>loopback API| MW
    MW <-->|node RPC<br/>private| MNODE
    API --> LSPCFG
    LSPCFG -->|operator RPC<br/>private network| LSP
    MW --> DB
    API --> ISSUER
    ISSUER -->|read / submit / confirm| RPC
    API -->|verify cells| RPC
    LSP <--> NET
    MNODE <-->|channels| NET
    MNODE -->|read / submit| RPC
    RPC --> CHAIN
```

### 2.1 Process responsibilities

| Process | Owns | Must never hold |
|---|---|---|
| Web app | UI, attendee wallet interaction, attendee Fiber signer store | Attendee keys on the server, LSP operator token, merchant keys |
| API | Business state, auth sessions, inventory, order/payment/ticket state, check-in, reporting | Attendee channel signing keys, merchant node keys, issuer key |
| Merchant worker | Merchant node RPC credential, invoice create/query/cancel, settlement verification, PostgreSQL-backed SDK storage | LSP operator token, attendee keys, merchant node private keys (recommended), CKB issuer key |
| Merchant Fiber node | Node identity and channel keys, channel liquidity, invoice preimages (normal invoice) | LSP operator token, attendee keys, CKB issuer key |
| CKB issuance worker | Issuer CKB key, ticket transaction construction/signing/broadcast/confirmation | Fiber tokens, attendee keys |
| Job runner | Reservation expiry, payment reconciliation, issuance retry, chain confirmation | User signing keys |
| Hosted LSP | Public node T, tenant registry, private channels, watchtower, payment delivery | Attendee channel signing keys (client-owned) |
| PostgreSQL | Durable business state, merchant SDK records (encrypted), idempotency records, jobs | Plaintext private keys, tenant access tokens |

The merchant worker and CKB issuer are separated from the API to reduce blast
radius and to keep long-lived signing state in one process. The merchant node is
a separate Fiber process with its own data directory. For a hackathon deployment
these may run as separate containers/processes on one host.

## 3. Trust boundaries

1. **Browser is untrusted.** Every amount, ticket identity, recipient address,
   and payment claim is re-verified server-side.
2. **Tenant RPC/WS is public but authenticated.** The Hosted LSP tenant endpoint
   is reachable by browsers; Biscuit tenant tokens authorize only tenant-scoped
   methods. Operator RPC is never exposed.
3. **Operator RPC is privileged.** It can register, evict, list tenants, and
   revoke tokens. It stays on a private network and its credential never reaches
   a browser or the merchant worker.
4. **Attendee keys stay client-side.** The LSP owns the tenant's Fiber protocol
   identity key, but the client owns the root signer and channel signing keys.
   The LSP cannot sign attendee channel updates.
5. **Merchant keys are server-side.** The dedicated merchant node holds its own
   node/channel keys; the merchant worker holds only the node RPC credential.
   The CKB issuer key is a separate Reune secret. All are testnet-only and
   isolated by process.
6. **Fiber and CKB are external networks.** Their state is authoritative only
   after the relevant confirmation rule; an RPC response is not finality.
7. **CKB chain data is public.** No PII is written on-chain.

## 4. End-to-end flow (summary)

```mermaid
sequenceDiagram
    actor A as Attendee
    participant W as Web + wallet
    participant API as Reune API
    participant MW as Merchant worker
    participant M as Merchant Fiber node
    participant L as Hosted LSP
    participant F as Fiber network
    participant ISS as CKB issuer
    participant C as CKB

    A->>W: Connect wallet (JoyID via CCC)
    W->>API: Wallet challenge / verify
    W->>API: Register hosted tenant
    API->>L: lsp_register_tenant (operator token)
    API-->>W: Tenant token + public LSP config
    W->>L: Open/fund channel (JoyID signs funding)
    W->>L: Wait until channel ready

    A->>W: Select ticket
    W->>API: Create order (signed intent)
    API->>API: Reserve inventory in DB transaction
    API->>MW: Create invoice (order id, amount, expiry)
    MW->>M: new_invoice (normal invoice)
    M-->>MW: invoice + payment hash
    MW-->>API: invoice terms
    API-->>W: invoice, payment hash, amount, expiry

    W->>L: payInvoice (user confirms, max fee)
    L->>F: Route payment
    F->>M: Deliver to merchant node
    M-->>MW: Invoice Paid
    MW-->>API: Invoice status Paid
    API->>API: Verify hash + amount + currency
    API->>API: Mark order PAID, reserve -> sold
    API->>ISS: enqueue ISSUE_TICKET
    ISS->>C: Issue ticket Cell to attendee lock
    C-->>ISS: Committed transaction + live Cell
    ISS->>API: ticket ISSUED
    API-->>W: Ticket issued
    W->>A: Display ticket and QR
```

The detailed flow, states, and failure handling are in
`ticket-purchase-flow.md`.

> **Approved multi-asset extension, activation gated (ADR-0011, 2026-12-17).**
> The invoice and verification steps are scoped to an `asset_id`; the API
> verifies the invoice's `udt_type_script` as well as hash, amount, and currency.
> Testnet allow-listed UDTs are approved with **no new ticket contract deployment
> or change**; the ticket Cell and issuance flow are unchanged. Native CKB stays
> the default and UDTs remain disabled behind `UDT_ENABLED=false` until V13 passes
> and an asset is explicitly enabled. See
> `docs/architecture/multi-asset-payments.md`.

## 5. Component map

| Component | Responsibility | Key interfaces |
|---|---|---|
| Web app | Event discovery, checkout, wallet, Fiber client, ticket wallet, organizer UI, scanner | REST API, LSP tenant RPC/WS, wallet signer |
| API | Auth, events, inventory, orders, payments, tickets, check-in, reporting | REST/JSON, PostgreSQL, internal merchant API, CKB RPC |
| Merchant worker | Invoice create/query/cancel, settlement events, reconciliation, node health | Merchant node RPC, internal HTTP, PostgreSQL-backed SDK storage |
| Merchant Fiber node | Receive payments, hold channel liquidity, settle invoices | Fiber P2P, node RPC, CKB RPC |
| CKB issuer | Build/sign/broadcast/confirm ticket transactions, verify cells | CKB RPC, issuer key, ticket type script |
| Job runner | Expiry, reconciliation, retries, confirmations | PostgreSQL job table |
| Hosted LSP | Trampoline routing, tenant runtimes, buffering, watchtower | Fiber P2P, tenant/operator RPC |
| Ticket type script | Enforce issuer-only mint, recipient binding, non-transferability, Type ID uniqueness | CKB VM |

## 6. Deployment shape

```text
Internet
  ├── HTTPS 443  → reverse proxy → web app + API
  ├── WSS  443   → reverse proxy → Hosted LSP tenant RPC/WS
  ├── TCP  8228  → Hosted LSP Fiber P2P (public node T)
  └── TCP  <p2p> → Merchant Fiber node P2P (reachable for routing)

Private network / localhost
  ├── API ↔ merchant worker (authenticated loopback HTTP)
  ├── merchant worker ↔ merchant node RPC (credential)
  ├── API ↔ Hosted LSP operator RPC (Biscuit operator token)
  ├── API ↔ PostgreSQL
  ├── merchant worker ↔ PostgreSQL
  ├── merchant node ↔ CKB testnet RPC
  └── API/issuer ↔ CKB testnet RPC
```

**Verified:** the Hosted LSP sample config listens for Fiber P2P on TCP 8228,
RPC on localhost by default, and needs a CKB RPC URL. It requires the `fiber`,
`ckb`, `rpc`, and `lsp` services and Biscuit key configuration.

**Needs validation:** whether the chosen host permits inbound TCP for both the
LSP and merchant node P2P, how the merchant node sources inbound liquidity and is
routed to, and whether the LSP tenant WebSocket endpoint can be reverse-proxied
with the required CORS/origin behavior (validation plan V1, V4b, V7).

## 7. Architectural decisions

| Decision | Status | Record |
|---|---|---|
| Reune operates its own Hosted LSP | Approved | ADR-0001 |
| Attendee side is a hosted tenant; merchant receiver is a dedicated Reune Fiber node | Approved (node); fallback needs validation | ADR-0001 |
| Native CKB on testnet only | Approved | ADR-0002 |
| Ticket issued directly to attendee lock; issuer-gated non-transferable type script | Approved direction; script proposed | ADR-0003 |
| Ticket lifecycle is off-chain/registry (option A); on-chain cancellation needs a dual-authority lock | Approved direction | ADR-0010 |
| Wallet-based identity; organizer allowlist | Approved | ADR-0004 |
| Settlement verified from merchant-side invoice state | Approved principle | ADR-0005 |
| Modular monolith; Vite/React, Fastify, Drizzle, PostgreSQL; web-only | Approved | ADR-0006 |
| Community TypeScript Fiber LSP SDK for the browser, gated by validation | Conditional | ADR-0007 |
| Static signed QR for the MVP | Approved | ADR-0008 |

## 8. Verified vs assumed capabilities

| Capability | Evidence | Status |
|---|---|---|
| Hosted LSP with one public trampoline node and isolated tenants | Fiber `v0.11.0-rc1` `docs/lsp.md` | Verified |
| Tenant can send and receive; client owns channel keys | `docs/lsp.md`, `fiber-lsp-sdk` README | Verified |
| Tenant token allows `new_invoice`, `get_invoice`, `send_payment`, `get_payment` | `rpc/biscuit.rs` rules | Verified |
| Hosted invoice needs `payment_hash` or `payment_preimage`; rejects `allow_mpp` | RPC reference; `docs/lsp.md` | Verified |
| Standalone node `new_invoice` can generate a preimage or accept a hold hash | RPC reference | Verified |
| A non-hosted payee follows ordinary Fiber routing | `docs/lsp.md` | Verified |
| Browser/Node TS SDK supports tenant registration, channel open, invoice, pay | Community SDK `fiber-lsp-sdk@0.1.1` docs | Verified for that SDK |
| Durable Node storage is not provided by the SDK | SDK exports `MemoryStorage`/`BrowserStorage`; docs require custom persistent `Storage` | Verified |
| External funding returns a frozen tx; signer fills witnesses only | External-funding guide; RPC reference | Verified |
| JoyID via CCC can sign the exact funding tx | `fiber-wallet` reference (CCC + JoyID redirect) | Verified in reference app |
| CKB non-transferability requires a type script | Cell model; CKB script rules | Verified |
| A type script cannot authorize spending an attendee-locked Cell | CKB lock/type rules | Verified |
| No ready-made non-transferable ticket script found | `ckb-pop` DOB badge is not non-transferable | Verified |
| Merchant node inbound liquidity and routing through `T` | Not yet proven in this topology | Needs validation (V4b) |
| PostgreSQL-backed SDK `Storage` meets the SDK contract | Must be implemented and restart-tested | Needs validation (V7) |
