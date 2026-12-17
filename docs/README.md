# Reune Documentation

> Architecture, planning, and implementation documentation. The repository
> contains the working testnet MVP (ticket script deployed on CKB testnet,
> Hosted LSP + merchant node, API/workers, and web app); nothing is deployed to
> production/mainnet.

## Read in this order

1. [`product/requirements.md`](product/requirements.md) — scope, actors,
   functional/non-functional requirements, acceptance criteria, assumptions.
2. [`architecture/system-overview.md`](architecture/system-overview.md) — runtime
   topology, trust boundaries, verified vs. assumed capabilities.
3. [`architecture/fiber-payment-design.md`](architecture/fiber-payment-design.md)
   — Hosted LSP topology, merchant receiving, liquidity, settlement, failure
   handling, operational implications.
4. [`architecture/ckb-ticket-design.md`](architecture/ckb-ticket-design.md) —
   ticket Cell, issuer-gated non-transferable type script, issuance, verification,
   privacy, reorg handling.
5. [`architecture/ticket-verification-and-issuance.md`](architecture/ticket-verification-and-issuance.md)
   — asset boundary (CKB vs. UDT/RGB++), official-ticket predicate, 121-byte
   payload validation, one-ticket-per-order constraints, issuer/attendee funding.
6. [`architecture/multi-asset-payments.md`](architecture/multi-asset-payments.md)
   — **approved in principle (gated by V13)** CKB + configured testnet UDT phase:
   asset registry, pricing, asset-scoped channels, settlement verification, and
   the change checklist. No new ticket contract deployment is required.
7. [`architecture/ticket-purchase-flow.md`](architecture/ticket-purchase-flow.md)
   — end-to-end sequence, state machines, timing, idempotency, failure matrix.
8. [`architecture/database-design.md`](architecture/database-design.md) — schema,
   constraints, transactions, reporting queries.
9. [`architecture/component-architecture.md`](architecture/component-architecture.md)
   — modules, processes, interfaces, stack, testing.
10. [`architecture/payments-security-and-operations.md`](architecture/payments-security-and-operations.md)
    — threat model, custody, key management, incident runbooks, monitoring.
11. [`implementation/fiber-validation-plan.md`](implementation/fiber-validation-plan.md)
    — exact SDK versions, verified facts, 10 risk answers, validation spikes
    V1–V13, blockers, exit gates.
12. [`implementation/joyid-funding-spike.md`](implementation/joyid-funding-spike.md)
    — browser JoyID popup funding spike: tenant registration, channel funding,
    verified testnet run, and what remains unproven.
13. [`implementation/ticket-script-canary-deployment.md`](implementation/ticket-script-canary-deployment.md)
    — prepared (not executed) canary runbook: freeze, fund wallets, deploy the
    immutable code Cell, verify, promote or reject.
14. [`implementation/local-lsp-runbook.md`](implementation/local-lsp-runbook.md)
    — local Hosted LSP bring-up: build `fnn`, configure Biscuit auth, generate the
    operator token, set Reune env, and exercise the dev-only `/lsp.html` spike.

`implementation/roadmap.md` is currently an empty placeholder; planning status is
tracked in the documents above until it is filled in.

## Decision records

| ADR | Decision | Status |
|---|---|---|
| [0001](adr/0001-merchant-topology.md) | Merchant topology and Hosted LSP operation | Approved (node); fallback needs validation |
| [0002](adr/0002-asset-and-environment.md) | Native CKB on testnet only | Superseded for Phase B by ADR-0011; CKB remains default |
| [0003](adr/0003-ticket-ownership.md) | Direct ticket ownership and non-transferable type script | Approved direction; script prototype implemented, not deployed |
| [0004](adr/0004-wallet-identity.md) | Wallet identity, JoyID/CCC, organizer allowlist | Approved; JoyID popup funding spike passed |
| [0005](adr/0005-settlement-verification.md) | Merchant-side settlement verification | Approved |
| [0006](adr/0006-monolith-and-processes.md) | Modular monolith, PostgreSQL, process split | Approved |
| [0007](adr/0007-browser-fiber-sdk.md) | Browser Fiber client SDK | Conditional (validation gate) |
| [0008](adr/0008-qr-check-in.md) | QR check-in token model | Approved (static token) |
| [0009](adr/0009-reporting-and-web-only.md) | Reporting boundary and web-only MVP | Approved |
| [0010](adr/0010-ticket-lifecycle-lock.md) | Ticket lifecycle under an attendee-controlled lock | Approved direction (option A) |
| [0011](adr/0011-multi-asset-payments.md) | CKB + configured UDT payments (two-phase, testnet allow-list, no ticket contract change) | **Approved 2026-12-17; activation gated by V13 + `UDT_ENABLED`** |

## Document status and known conflicts

- `README.md` is the product source of truth. `AGENTS.md` is the engineering
  practice source of truth.
- The root `ARCHITECTURE.MD` is an early draft. It has an invalid Mermaid fence,
  conflates the LSP with the Fiber network, assumes a settlement callback, and
  omits tenant registration, invoice creation, idempotency, and verification. It
  must not be treated as authoritative. It is intentionally not modified in this
  documentation pass; replace it with the documents above once approved.
- Items marked **Proposed**, **Assumption**, or **Needs validation** are not
  approved decisions. The Phase 0 spikes in the roadmap are the gate.

## Quick status

- Implemented spikes: browser JoyID/CCC hosted-channel funding passed on testnet;
  API payment-proxy and web shell exist under `apps/`.
- Implemented backend layer: official-ticket recognition and payload codecs in
  `apps/api/src/ticket/`, with unit tests in `apps/api/test/`. This layer is not
  wired into a checkout flow yet.
- Implemented database foundation: forward-only Drizzle migrations and a
  PostgreSQL schema for users, events, ticket types/prices, orders, payments,
  ticket deployments, and tickets. The asset registry is seeded with native CKB
  per network; UDT rows are modeled but activation is disabled. The asset service
  and `GET /api/assets` are wired; merchant/issuer workers and checkout are not.
- Implemented contract prototype: the issuer-gated, non-transferable ticket type
  script in `packages/ticket-script/`, with 13 CKB-VM integration tests passing.
- Deployment state: the ticket script is deployed on CKB testnet (`data2`,
  active deployment recorded in `packages/ticket-script/deployment/db-record.json`).
  The existing ticket contract, args, and 121-byte payload remain unchanged.
- Implemented testnet MVP: schema (including auth, organizer allowlist, check-in,
  jobs, merchant SDK storage), merchant and issuer workers, checkout/order and
  admission APIs, organizer event APIs/UI, signed QR check-in, and public ticket
  verification with transaction hash display.
- Approved direction: Reune-operated Hosted LSP, browser attendees (JoyID/CCC),
  dedicated Reune merchant Fiber node, native CKB testnet (`Fibt`) as the default
  payment asset, issuer-gated non-transferable tickets with off-chain lifecycle.
- **Approved 2026-12-17, activation gated:** ADR-0011 permits an
  operator-controlled allow-list of testnet UDTs on top of native CKB, with **no
  new ticket contract deployment or change** (payment asset is ledger data only).
  Backend asset seams, per-asset pricing, asset-aware merchant invoice creation,
  and settlement asset checks are implemented, but `UDT_ENABLED=false`, no UDT
  asset is seeded/enabled, merchant liquidity checks still need per-asset
  channel scoping, browser UDT funding/UI is not implemented, and V13 testnet
  validation has not run. See `architecture/multi-asset-payments.md`.
- Next step for UDT: complete asset-scoped liquidity checks and operator asset
  tooling, implement/validate browser UDT channel funding and checkout UI, and
  run V13 against a selected testnet UDT. Keep `UDT_ENABLED=false` and native
  CKB as the default until the spike/canary passes. Never deploy or change the
  ticket contract for UDT support.
