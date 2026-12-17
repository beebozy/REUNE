# ADR-0011: Multi-Asset Payments (CKB + Configured UDTs)

- Status: **Approved (testnet allow-list; gated by V13 validation and `UDT_ENABLED`)**
- Date: 2026-12-11
- Approved: 2026-12-17
- Supersedes: ADR-0002 (payment asset scope) for Phase B allow-listed testnet UDTs; native CKB remains the default asset
- Constraint: **No new ticket contract deployment and no ticket contract change.** The ticket type script, args, and 121-byte payload stay unchanged; the payment asset is ledger data, not a ticket field.

## Context

ADR-0002 approved native CKB on testnet only (`Fibt`, integer shannons) and
excluded UDT, stablecoin, RGB, and RGB++ assets from the MVP.

The Hosted LSP and Fiber SDK do support non-CKB assets:

- `FundingTerms.udtTypeScript` and channel `funding_udt_type_script` select the
  asset for a channel.
- Invoices carry an optional `udt_type_script`; `verifyInvoice(parsed, network,
  asset, now)` checks both `parsed.currency === network.currency` and
  `parsed.udtTypeScript === asset`.
- `NetworkConfig.currency` (`Fibb`/`Fibt`/`Fibd`) identifies the **network**, not
  the payment asset. The asset is the optional UDT type script on the channel and
  invoice.

Product has asked whether Reune can support RUSD or other configured assets.
That is possible in principle, but Fiber channels are **asset-specific**: a
CKB-funded channel cannot route a UDT invoice and two different UDTs cannot share
a channel. Each asset is a separate liquidity, pricing, and reconciliation
domain. It is therefore not a boolean configuration flag.

The ticket Cell itself always occupies CKB capacity regardless of the payment
asset. A UDT payment does not make the ticket cheaper to issue.

## Decision

Adopt a **two-phase** asset strategy.

### Phase A — CKB-only operation with asset seams (current increment)

- Keep the approved MVP behavior: payment in native CKB (`Fibt`) only.
- Add an asset registry and `asset_id` references so a future asset does not
  require a ledger rewrite.
- Do not expose UDT selection in the UI.
- All existing CKB data maps to one seeded `CKB` asset row.

### Phase B — allow-listed UDT assets (approved 2026-12-17, activation gated)

- Enable a configured allow-list of UDT assets per network. Each entry records
  network, kind (`CKB`/`UDT`), currency code, UDT type script, and decimals.
- **No ticket contract deployment is required for this phase.** The existing
  deployed ticket type script (`data2` testnet deployment), ticket args, and
  121-byte payload are unchanged; UDT support is payment/ledger-only.
- Phase B is approved in principle, but a UDT asset must stay inactive behind
  `UDT_ENABLED=false` until V13 validates the target testnet UDT through the
  deployed Hosted LSP/merchant nodes and the asset is registered/configured.
- A ticket type may have one price per enabled asset. Amounts are integer base
  units of that asset; no floating-point conversion.
- An invoice is created only for the asset selected at checkout, and only when
  the merchant node has a channel for that exact UDT type script with enough
  inbound liquidity.
- Settlement verification requires the invoice currency **and** UDT type script
  to match the order's asset, in addition to the existing payment hash, amount,
  and `Paid` status checks.
- Stablecoin pricing (e.g., a USD-pegged RUSD) uses an operator-set price or rate
  per asset. An oracle is **not** part of this decision.
- The ticket payload and type script do not change. The ticket Cell remains
  CKB-capacity backed; the payment asset is ledger data, not a ticket field.

### Explicitly out of scope

- True RGB (Bitcoin-side) assets and cross-chain settlement.
- RGB++ tokens that are not representable as a CKB UDT supported by the target
  Fiber/LSP nodes.
- Arbitrary or user-supplied assets without a registry entry and liquidity.
- Mainnet, fiat settlement, refunds across assets, and automatic conversion
  between assets.

## Alternatives considered

1. **Keep CKB-only indefinitely.** Simplest and lowest risk, but rejects the
   product requirement to price in a stable unit.
2. **Enable every UDT dynamically.** Rejected: an attacker-controlled or
   illiquid token could be shown as payable, and there is no pricing or
   liquidity guarantee.
3. **Hardcode a single RUSD type script.** Rejected: brittle across networks and
   deployments, and it hides the registry/liquidity work without removing it.
4. **Full RGB / RGB++ integration.** Rejected: different trust model, not
   supported by this stack, and unvalidated.
5. **Per-order arbitrary asset conversion.** Rejected for the MVP: requires an
   exchange-rate source, hedging, and refund rules that are out of scope.

## Consequences

- The data model, merchant invoice port, pricing, UI, operations, and tests all
  change. See `docs/architecture/multi-asset-payments.md` for the full list.
- Each enabled asset needs its own merchant/LSP channel and inbound liquidity.
  Running out of one asset's liquidity must fail that asset's checkout, not fall
  back silently to CKB.
- Payment verification becomes `(network, currency, udt_type_script, amount,
  payment_hash, status)` scoped.
- Fees and channel operations still consume CKB capacity; a UDT balance is not
  CKB and cannot fund ticket Cells.
- Refunds and reconciliation are per asset. There is no automatic conversion.
- The ticket script, args, and 121-byte payload remain unchanged. The official
  ticket predicate does not need an asset check; asset correctness belongs to
  the order/payment ledger.
- Mainnet and real-value stablecoins require a separate decision covering
  custody, legal, and security obligations.

## Approval conditions and activation gates

This ADR was approved on **2026-12-17** for testnet allow-listed UDTs on the
explicit condition that **no new ticket contract is deployed or changed**. The
existing CKB ticket script, args, and payload remain authoritative for all
tickets regardless of payment asset.

Approval does **not** enable any UDT yet. Before enabling a specific asset:

1. Product/operator selects the testnet UDT asset list and pricing policy
   (fixed per-asset ticket price is the MVP default; no oracle).
2. A completed UDT channel/invoice validation spike on testnet (V13: open, pay,
   verify settlement, close or refund) passes.
3. Merchant/LSP support for the specific UDT type script is confirmed, and
   asset-scoped channel/inbound-liquidity checks are implemented.
4. Existing CKB orders/payments remain compatible; the schema already stores
   `asset_id` and `*_units` with CKB backfilled, and any new asset rows are
   additive.
5. `UDT_ENABLED` remains `false` until the asset is explicitly registered and
   activated by an operator.
