# ADR-0001: Merchant Topology and Hosted LSP Operation

- Status: **Approved** (Reune operates its own Hosted LSP; attendee side is a
  hosted tenant; merchant receiver is a separate Reune node). Fallback
  (dedicated hosted merchant tenant) requires validation.
- Date: 2026-12-09
- Updated: 2026-12-09 (merchant receiver separated from the trampoline node)

## Context

Reune must receive Fiber payments for tickets. The hackathon provides no shared
public LSP, so Reune operates its own. Fiber `v0.11.0-rc1` provides a Hosted LSP
with one public trampoline node `T` and isolated tenant runtimes. The merchant
receiver must be distinct from the public routing node. A standalone Fiber node
is a non-hosted payee and follows ordinary Fiber routing.

## Decision

1. Reune operates one Hosted LSP on testnet.
2. Attendees use **hosted tenants**: one per attendee, browser-held channel
   signing keys, private channel to `T`.
3. Reune receives payments on a **dedicated merchant Fiber node** with its own
   keys, channels, and inbound liquidity. The merchant worker calls the node RPC.
4. The LSP public/trampoline node `T` is **not** the merchant payment receiver.
5. If validation shows a standalone merchant node cannot source inbound liquidity
   or be routed to, evaluate a **dedicated hosted merchant tenant** under Reune's
   own LSP (using `remoteFundingAmount`). This fallback requires approval.

## Alternatives considered

1. **Dedicated merchant node (chosen).** Ordinary node RPC, independent keys,
   clear separation from `T`. Needs its own inbound liquidity and routability.
2. **Dedicated hosted merchant tenant (fallback).** Ties receiving to the tenant
   signer/buffering model; may simplify liquidity via LSP remote funding. Only if
   validated.
3. **Merchant on `T` (rejected).** Conflates routing and receiving; operator blast
   radius; explicitly excluded by the product direction.
4. **Custodial gateway / third-party LSP (rejected).** Not available/approved;
   adds trust and scope.

## Consequences

- The merchant node must be online to receive/settle and must have inbound
  liquidity; this is the highest-risk operational item.
- Attendee channel keys stay client-side; the LSP cannot sign attendee updates.
- Merchant keys and node data are server-side Reune secrets (testnet).
- If V4b fails, the fallback changes the invoice/liquidity path and must be
  recorded here before implementation.

## Validation

`docs/implementation/fiber-validation-plan.md` V1–V4b, V6–V7. Do not build
checkout until the funding and merchant canaries pass or the fallback is
approved.
