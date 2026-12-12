# ADR-0006: Modular Monolith, PostgreSQL, and Process Separation

- Status: **Approved** (monolith, stack, web-only); process split approved as the
  implementation shape
- Date: 2026-12-09
- Updated: 2026-12-09 (approved stack; merchant node; PostgreSQL SDK storage)

## Context

The MVP must ship in roughly nine days with a small team. It needs durable
business state, a long-lived Fiber receiver, and a CKB issuer key, but does not
need independent service scaling.

## Decision

Build a web-only modular monolith:

- `apps/web`: Vite + React browser UI.
- `apps/api`: Fastify REST API, business state, job runner.
- `apps/merchant`: merchant worker that calls a dedicated merchant Fiber node and
  implements the SDK `Storage` contract on PostgreSQL.
- `apps/issuer`: CKB ticket issuance worker.
- `packages/shared`, `packages/ticket-script`, `packages/ckb`, `packages/fiber`.
- One PostgreSQL database (Drizzle migrations); background jobs use a `jobs`
  table.
- Docker Compose on one VPS with TLS for the MVP, subject to networking
  validation.
- The merchant receiver is a separate Reune-operated Fiber node, not the LSP
  trampoline node and not the attendee tenant (ADR-0001).

The process split exists for key isolation and long-lived signing/receiving, not
for independent scaling.

## Alternatives considered

1. **Single process for everything.** Simplest, but puts the internet-facing API,
   Fiber receiver, and CKB issuer key in one blast radius.
2. **Microservices.** Premature; adds deployment, networking, and consistency
   costs.
3. **Serverless API.** Incompatible with a persistent Fiber receiver, WebSocket,
   and long-lived jobs.
4. **Mobile-first.** Out of scope; web-only MVP.
5. **Merchant as a hosted tenant.** Fallback only if the dedicated node fails
   validation (ADR-0001).

## Consequences

- Multiple processes share one database; transactions and idempotency must be
  designed across process boundaries.
- The merchant worker needs a durable, single-writer PostgreSQL `Storage`
  implementation; the SDK root key is an external secret, not a DB column.
- The merchant node needs a persistent data directory and inbound liquidity.
- The issuer needs a narrow DB role and a funded testnet wallet.
- Deployment is more involved than a single app but still one host.
- The README's illustrative `src/` layout may be refined to `apps/`/`packages/`
  when implementation starts; this ADR records why.
