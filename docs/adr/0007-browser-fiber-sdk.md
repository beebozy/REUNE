# ADR-0007: Browser Fiber Client SDK

- Status: **Conditional / approved direction** — use only if the Phase 0
  validation passes; it is unofficial
- Date: 2026-12-09
- Updated: 2026-12-09 (validation gate; JoyID funding prior art; merchant node)

## Context

Attendees need to register a hosted tenant, open/fund a channel, create/pay
invoices, and recover after refresh. The official Rust `fiber-lsp-sdk` compiles
for native and `wasm32-unknown-unknown` but does not provide the browser
integration layer (persistent store, wallet funding, UI callbacks). The community
`fiber-lsp-sdk@0.1.1` (joii2020) provides a TypeScript browser/Node wrapper around
the Rust signer WASM and targets Fiber `v0.11.0-rc1` devnet/testnet. It is
unofficial and must not be described as an official Nervos SDK.

## Decision

Use the community TypeScript SDK for the **browser attendee client**, pinned to
`0.1.1` (commit `ea859f95095a812160da0c9ca8972baea90b8370`) and wrapped behind a
Reune `FiberClientPort` adapter. Contribute fixes or vendor/fork the package if a
blocker appears.

The **merchant receiver is a separate Fiber node**, not a hosted tenant. The
merchant worker calls the node RPC directly and does not need the community SDK
for receiving. It still uses a PostgreSQL-backed `Storage` if the SDK is used for
any merchant-side signing state.

## Validation gate

Do not build checkout on the SDK until these pass
(`../implementation/fiber-validation-plan.md`):

- tenant registration and credential refresh;
- channel open with a JoyID/CCC-funded `FundingWallet`;
- preservation of the frozen funding transaction (`sameRaw`);
- restart recovery and interrupted-operation resume;
- payment, invoice query, and settlement;
- PostgreSQL `Storage` if used outside the browser.

If a gap appears, report the specific gap before proposing a Rust/WASM
alternative. Do not silently switch to an embedded CKB wallet.

## Alternatives considered

1. **Official Rust SDK + custom browser/WASM integration.** More control and
   official code, but significantly more engineering: WASM bindings, IndexedDB
   store, wallets, recovery, Web Locks. Too large for the remaining time.
2. **`fiber-js` in a Chrome extension/offscreen document.** Chrome-only and does
   not solve the browser wallet UX; out of scope.
3. **Run a Fiber node per attendee.** Contradicts the Hosted LSP model and the
   web-only MVP.
4. **Use the merchant as a hosted tenant.** Fallback only (ADR-0001).

## Consequences

- The community SDK is unofficial; pin the version, review updates, and keep the
  adapter boundary so it can be replaced.
- It requires Node 24 for Node.js use, ESM, top-level await, BigInt, Web Crypto,
  IndexedDB, and Web Locks in the browser.
- It provides `BrowserStorage` and `MemoryStorage` only; the merchant worker
  needs an external durable `Storage` implementation with atomic `commit`,
  `getRootKey`, and cross-process `withLock`.
- `createInvoice` uses a hold invoice; the standalone merchant node default is a
  normal invoice, so the merchant path is not the SDK invoice path.
- JoyID redirect signing is supported prior art (`fiber-wallet`), but bridging it
  to the SDK `openChannel` resume flow needs a spike (V3/V5).
- The SDK serializes invoice creation per tenant; the demo must account for it.
