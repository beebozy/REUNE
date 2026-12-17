# Multi-Asset Payments (CKB + Configured UDTs)

> Status: **Approved in principle (ADR-0011 approved 2026-12-17) for testnet
> allow-listed UDTs, gated by V13 validation and `UDT_ENABLED`.** The backend
> asset seams and asset-aware invoice/settlement matching are implemented;
> merchant asset-scoped liquidity selection, browser UDT channel/payment UX,
> asset registration tooling, and testnet validation remain incomplete. Native
> CKB remains the only enabled asset and the default.
>
> **Contract constraint:** no new ticket contract deployment and no ticket
> script change. The existing deployed ticket type script, ticket args, and
> 121-byte payload remain unchanged; the payment asset is ledger data, not
> ticket data.

This document explains what Fiber/LSP actually support, what must change in
Reune, and which files are affected. The ticket script, ticket args, and
121-byte payload are **unchanged**: the payment asset is ledger data, not ticket
data.

## 1. Scope

In scope (approved by ADR-0011 on 2026-12-17; activation gated by V13 and
explicit operator enablement):

- Native CKB (unchanged, default) plus an operator-controlled allow-list of
  testnet UDT assets.
- One price per enabled asset per ticket type.
- Asset-specific invoices, channels, settlement verification, and reporting.
- Stablecoin pricing by operator-set price/rate; no oracle in the MVP.
- **No ticket contract deployment:** the existing ticket script, args, and
  121-byte payload are reused as-is for tickets paid in CKB or any UDT.

Out of scope:

- True RGB (Bitcoin-side) assets and cross-chain settlement.
- RGB++ tokens not representable as a CKB UDT supported by the deployed nodes.
- Arbitrary or user-supplied assets.
- Mainnet, fiat settlement, cross-asset refunds, automatic conversion, DEX
  routing, or market making.

## 2. What Fiber/LSP actually support

Verified from `fiber-lsp-sdk@0.1.1`:

| Concern | SDK surface | Meaning |
|---|---|---|
| Network identity | `NetworkConfig.currency: 'Fibb' \| 'Fibt' \| 'Fibd'` | Mainnet/testnet/devnet. **Not** the payment asset. |
| Channel asset | `FundingTerms.udtTypeScript`, channel `funding_udt_type_script` | A channel is opened for CKB (absent) or one exact UDT. |
| Invoice asset | `ParsedInvoice.udtTypeScript`; `request.udt_type_script` | The invoice is for one exact UDT, or CKB when absent. |
| Invoice verification | `verifyInvoice(parsed, network, asset, now)` | Checks `parsed.currency === network.currency` **and** `parsed.udtTypeScript === asset`. |
| Channel conflict | `invoiceChannelConflict(channels, channelId, udtTypeScript)` | A channel cannot serve a different asset. |
| Funding validation | `verification.js` token accounting | UDT funding debits the exact token amount; capacity/fee remain CKB. |
| Fee budget | `max_fee_amount` / `maxFeeRate` | Routing fee budget is expressed in the payment asset's base units; channel open/close and capacity are CKB. Confirm this per asset in the validation spike. |

Consequences:

- A CKB channel cannot route a RUSD invoice, and two different UDTs cannot share
  a channel.
- Each asset needs its own merchant/LSP channel and inbound liquidity.
- Issuing a ticket still consumes CKB capacity even when payment is a UDT.

## 3. Asset model

An asset is an operator-curated record, not a client-supplied token script.

```sql
CREATE TABLE assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  network text NOT NULL CHECK (network IN ('devnet','testnet')),
  kind text NOT NULL CHECK (kind IN ('CKB','UDT')),
  symbol text NOT NULL,
  decimals int NOT NULL CHECK (decimals BETWEEN 0 AND 18),
  -- Canonical UDT identity. Null for CKB.
  udt_code_hash bytea,
  udt_hash_type text,
  udt_args bytea,
  active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (network, symbol),
  CHECK (
    (kind = 'CKB'
      AND udt_code_hash IS NULL
      AND udt_hash_type IS NULL
      AND udt_args IS NULL)
    OR
    (kind = 'UDT'
      AND octet_length(udt_code_hash) = 32
      AND udt_hash_type IN ('data','data1','data2','type')
      AND udt_args IS NOT NULL)
  )
);

-- Exactly one CKB asset per network.
CREATE UNIQUE INDEX one_ckb_asset_per_network
  ON assets (network)
  WHERE kind = 'CKB';

-- A UDT type script is an identity; it cannot be registered twice.
CREATE UNIQUE INDEX one_asset_per_udt_script
  ON assets (network, udt_code_hash, udt_hash_type, udt_args)
  WHERE kind = 'UDT';
```

Asset comparison must be canonical on `(code_hash, hash_type, args)`; do not
compare JSON text or display symbols from an untrusted source. The `asset_id` is
the only asset reference the application should trust.

Rules:

- Only `active` assets can be priced or invoiced.
- An asset's network must equal the deployment/network in use.
- The CKB asset is seeded per network and cannot be deactivated while any order
  references it.
- Unknown or inactive assets are rejected before an invoice is created.

## 4. Amounts, decimals, and pricing

- Store money as integer **base units** (`bigint`). Never floating point.
- `decimals` is per asset. CKB uses 8 decimals (shannons). A UDT may use 0–18.
- A ticket type has one price per asset:
  ```sql
  CREATE TABLE ticket_type_prices (
    ticket_type_id uuid NOT NULL REFERENCES ticket_types(id),
    asset_id uuid NOT NULL REFERENCES assets(id),
    unit_amount bigint NOT NULL CHECK (unit_amount > 0),
    PRIMARY KEY (ticket_type_id, asset_id)
  );
  ```
- The order snapshots `asset_id`, `unit_price_units`, and `total_units` so a
  later price change cannot alter an existing order.
- The order total must be exactly representable in the asset's base units. If a
  USD price requires rounding, define the rounding rule explicitly (round half
  up to the nearest base unit) and record the applied rate.
- Stablecoin pricing: the organizer sets the asset price (or an operator-set
  rate with an audit trail). No oracle and no automatic market conversion in the
  MVP. A changed rate applies to new orders only.

## 5. Flow changes

### 5.1 Checkout

1. Attendee selects a ticket type and an enabled asset.
2. API resolves the price row for `(ticket_type_id, asset_id)`.
3. API reserves inventory and writes `orders.asset_id`, `unit_price_units`,
   `total_units` in one transaction, with the existing idempotency key.
4. API asks the merchant worker to create an invoice **for that asset**.
5. Merchant worker selects a channel whose `funding_udt_type_script` equals the
   asset's type script and whose `remoteBalance >= total_units`. If none exists,
   the checkout fails with `ASSET_LIQUIDITY_UNAVAILABLE`; it must not fall back
   to CKB.
6. Worker calls `new_invoice` with the asset's `udt_type_script` and exact
   amount, then re-verifies the returned invoice with `verifyInvoice`.
7. API persists `payments.asset_id`, `amount_units`, network currency, and the
   invoice's UDT type script snapshot.

### 5.2 Payment

1. Attendee's wallet must have a channel for the invoice asset. If not, the UI
   offers to open/fund a UDT channel (JoyID signs).
2. `payInvoice` uses a channel with the matching asset; `maxFee` is in that
   asset's base units.
3. Settlement is verified from the merchant node, not the browser.

### 5.3 Settlement verification

Require all of:

- invoice status `Paid`;
- `payment_hash` equals the order's payment hash;
- `amount` equals `orders.total_units` exactly;
- `currency` equals the network currency;
- `udt_type_script` equals the order asset's type script (null for CKB);
- a merchant-side terminal state, re-read independently.

Only then transition to `PAID` and enqueue issuance. The existing idempotent
`Paid → TICKET_ISSUED` path is unchanged.

### 5.4 Issuance

Unchanged. The ticket Cell is funded with CKB by the issuer. The ticket payload
does not contain the payment asset. If audit needs it, read it from
`orders.asset_id` / `payments.asset_id`.

## 6. Data model changes

| Table | Change |
|---|---|
| `assets` | New registry table (§3). Seed one CKB row per network. |
| `ticket_types` | Replace `price_shannons` with `ticket_type_prices` rows per asset. Keep a default CKB price for compatibility during migration. |
| `orders` | Add `asset_id` FK; rename `unit_price_shannons` → `unit_price_units`, `total_shannons` → `total_units`. Snapshot the asset. |
| `payments` | Add `asset_id` FK and `udt_type_script jsonb` snapshot; rename `amount_shannons` → `amount_units`; keep `currency` as network currency. |
| `tickets` | No payload change. Optionally add `payment_asset_id` for reporting; the order already has it. |
| `ticket_type_prices` | New table (§4). |

Constraints and indexes:

- `orders.asset_id` and `payments.asset_id` are `NOT NULL` after backfill.
- `CHECK (total_units = quantity * unit_price_units)`.
- `CHECK (unit_price_units > 0 AND total_units > 0)`.
- A payment's `asset_id` must equal its order's `asset_id` (trigger or
  transaction-level check; store both for audit).
- Index `(asset_id, status, created_at)` for per-asset reporting.
- Seed the CKB asset and backfill all existing rows before adding `NOT NULL`.
- Do not delete or rewrite historical asset rows; deactivate instead.

Migration order:

1. Create `assets`; seed CKB.
2. Add nullable `asset_id` and `*_units` columns.
3. Backfill from `*_shannons` and the CKB asset.
4. Add `NOT NULL`, checks, and FKs.
5. Create `ticket_type_prices`; backfill one CKB price per ticket type.
6. Drop old `*_shannons` columns only after the application stops reading them.
7. Enable one UDT asset in staging/canary before production.

## 7. Domain and API changes

### 7.1 Merchant Fiber port

Extend `docs/architecture/component-architecture.md` §3.1:

```ts
interface AssetRef {
  id: string;
  network: 'devnet' | 'testnet';
  kind: 'CKB' | 'UDT';
  symbol: string;
  decimals: number;
  udtTypeScript: CkbScript | null;
}

interface MerchantFiberPort {
  createInvoice(input: {
    orderId: string;
    asset: AssetRef;              // new
    amountUnits: bigint;          // renamed
    expirySeconds: number;
    description?: string;
  }): Promise<{
    invoice: string;
    paymentHash: string;
    expiresAt: string;
    asset: AssetRef;              // echoed and re-verified
  }>;

  getInvoice(paymentHash: string): Promise<{
    status: 'Open' | 'Received' | 'Paid' | 'Expired' | 'Cancelled';
    amountUnits: bigint;
    currency: 'Fibb' | 'Fibt' | 'Fibd';
    udtTypeScript: CkbScript | null;
    settledAt?: string;
  }>;

  assetLiquidity(asset: AssetRef): Promise<{
    inbound: bigint;
    channelId: string | null;
  }>;

  cancelInvoice(paymentHash: string): Promise<void>;
}
```

The worker must reject an invoice whose returned asset differs from the request,
even if the status is `Paid`.

### 7.2 Asset service

New module (suggested `apps/api/src/assets/`):

- `listEnabledAssets(network)` for the UI.
- `resolveAsset(network, assetId | symbol)` server-side only.
- `validateAssetScript(asset)` canonical `(code_hash, hash_type, args)`.
- `priceFor(ticketTypeId, assetId)`.
- `toBaseUnits(amount, decimals)` with explicit rounding and overflow checks.
- `assertInvoiceAsset(invoice, asset, network)`.

Never trust an asset identifier, price, or UDT script from the browser.

### 7.3 API surface

- `GET /api/assets?network=testnet` → enabled assets and decimals.
- Checkout/order endpoints accept `assetId` (or symbol) and return the resolved
  price, not a client-supplied amount.
- Ticket responses may include `paymentAsset` for display, but ticket
  verification does not depend on it.
- Existing LSP proxy allow-list is unchanged; invoice creation belongs to the
  merchant worker, not the browser proxy.

### 7.4 Validation and errors

Add explicit errors: `UNKNOWN_ASSET`, `INACTIVE_ASSET`, `ASSET_NETWORK_MISMATCH`,
`ASSET_PRICE_MISSING`, `ASSET_LIQUIDITY_UNAVAILABLE`, `INVOICE_ASSET_MISMATCH`,
`AMOUNT_NOT_REPRESENTABLE`, `DECIMALS_MISMATCH`.

Each maps to a 4xx where the caller can act, or a 409/422 for a state conflict.
Never silently substitute CKB.

## 8. Wallet and UI changes

| File | Change |
|---|---|
| `apps/web/src/lib/config.ts` | Keep `FIBT_NETWORK` as the network config; remove any assumption that the only asset is CKB. Asset list comes from the API. |
| `apps/web/src/lib/fiber.ts` | Open/fund channels with `FundingTerms.udtTypeScript` when the selected asset is a UDT. |
| `apps/web/src/lib/fundingWallet.ts` | Report UDT token balance and funding contribution separately from CKB capacity. |
| `apps/web/src/App.tsx` | Asset selector; per-asset balance; amount and fee display using `decimals`; clear "open a RUSD channel" path; no float math. |
| `apps/web/src/lib/ckb.ts` | Read UDT cells if showing on-chain token balance; keep ticket capacity display in CKB. |

Rules:

- The on-chain CKB balance is not a UDT balance. Show them separately.
- Receiving a ticket never requires attendee CKB; the issuer funds the Cell.
- If the attendee lacks the invoice asset, the payment cannot proceed; offer a
  channel-opening flow or a different asset.
- Display the invoice asset and network on the confirmation screen.

## 9. Operations and liquidity

- Merchant node: one channel per enabled asset, each with inbound liquidity
  targets. Monitor `remoteBalance` per asset.
- LSP: hosted tenant channels are per asset. Confirm the Hosted LSP can open and
  route the specific UDT before enabling it.
- Rebalancing/refilling is per asset. A CKB refill does not restore UDT inbound
  liquidity.
- Settlement proceeds are per asset. Converting them to CKB for issuer capacity
  is an explicit treasury action, not automatic.
- Alerts: liquidity below one ticket, invoice failures, asset mismatch attempts,
  and unusual asset/volume changes.
- Runbooks: add per-asset liquidity exhaustion and refund procedures.

## 10. Security

- Allow-list only. Unknown, inactive, wrong-network, or unregistered UDT scripts
  are rejected server-side.
- Compare canonical script identity, not JSON text or display symbol.
- Verify the invoice asset independently after `Paid`; do not trust the browser,
  the invoice string alone, or a generic callback.
- Reject amount/decimals mismatches; never round after payment.
- Stablecoin rates are operator-controlled and audited. Do not add a price oracle
  without a separate decision.
- Refunds are per asset and idempotent; do not refund a UDT order in CKB.
- Log asset id, network currency, UDT script identity, amount units, and payment
  hash. Do not log private keys or tenant tokens.
- Keep the issuer CKB wallet separate from merchant UDT balances.

## 11. Test plan

Unit:

- Asset resolution: unknown, inactive, wrong network, duplicate symbol/script.
- Price resolution and integer conversion, including 0/8/18 decimals and
  rounding boundaries.
- Invoice asset mismatch, currency mismatch, amount mismatch, decimals mismatch.
- `verifyInvoice` behavior with CKB vs. UDT and a lookalike UDT script.

Integration (testnet):

- Open a UDT channel; assert `funding_udt_type_script`.
- Create a UDT invoice; pay it; verify `Paid` with matching asset.
- Issue a ticket; confirm the ticket Cell is still CKB capacity and the
  official-ticket predicate is unchanged.
- CKB channel cannot pay a UDT invoice (and vice versa).
- Insufficient asset liquidity fails before invoice creation.
- Duplicate settlement callback creates one ticket.
- Refund/cancel per asset.

Acceptance gate for enabling an asset:

- End-to-end payment, settlement verification, and ticket issuance pass.
- Negative asset-substitution tests pass.
- The merchant/LSP channel has documented liquidity headroom.
- The asset is in the registry with the exact canonical type script.

## 12. Complete change checklist

### Documentation

- [x] `docs/adr/0011-multi-asset-payments.md` — approved decision (testnet
      allow-list, gated by V13, no ticket contract deployment).
- [x] `docs/architecture/multi-asset-payments.md` — this plan.
- [x] `docs/adr/0002-asset-and-environment.md` — marked superseded for Phase B.
- [x] `docs/product/requirements.md` — FR-P3/NFR-1, add asset-selection and
      per-asset settlement requirements; activation still gated.
- [ ] `docs/architecture/fiber-payment-design.md` — update detailed §7
      invoice/verification sequence diagrams and liquidity section beyond the
      status note; asset-scoped liquidity selection is not implemented yet.
- [ ] `docs/architecture/ticket-purchase-flow.md` — add full asset-selection
      state/failure matrix beyond the current status note.
- [ ] `docs/architecture/database-design.md` — per-asset reporting queries and
      operator asset-registration runbook still pending.
- [ ] `docs/architecture/component-architecture.md` — update `MerchantFiberPort`
      and asset-service code docs for asset-scoped liquidity.
- [ ] `docs/architecture/system-overview.md` — asset-scoped channel/invoice
      sequence still conceptual; update when UDT flow is validated.
- [ ] `docs/architecture/payments-security-and-operations.md` — per-asset
      runbooks, logging, and alerting still pending.
- [x] `docs/architecture/ticket-verification-and-issuance.md` — status note and
      link to ADR-0011 updated.
- [x] `docs/implementation/fiber-validation-plan.md` — V13 defined and updated
      for approved-but-gated status; execution still pending.
- [ ] `docs/implementation/roadmap.md` — currently empty; add the phased plan.
- [x] No new ticket contract deployment required; existing script/args/payload
      unchanged.

### Database

- [x] Initial migration: `assets` + CKB seed. The repository is greenfield, so
      no legacy backfill is required.
- [x] Initial migration: `asset_id` and `*_units` on `orders`/`payments`.
- [x] Initial migration: `ticket_type_prices`.
- [x] Constraints, FKs, indexes, and asset uniqueness rules. Per-asset reporting
      views are still pending.
- [ ] Rollback plan and data checks.

### Backend

- [x] `apps/api/src/assets/` asset service and validation. UDT activation is
      gated by `UDT_ENABLED` and off by default.
- [x] `GET /api/assets` returns enabled assets (CKB only by default).
- [x] Merchant worker: asset-aware `createInvoice` (passes `udt_type_script`),
      `getInvoice`, `cancelInvoice`, idempotency, and invoice-asset matching
      implemented for UDT payloads behind `UDT_ENABLED`.
- [ ] Merchant asset-scoped liquidity: current health check aggregates
      `remoteBalance` across ready channels without filtering by
      `funding_udt_type_script`; add `assetLiquidity(asset)` and select/reject
      the matching channel before creating a UDT invoice.
- [x] Order/checkout services resolve asset and per-asset price server-side.
- [x] Settlement verifier checks currency + `udt_type_script` + amount + hash +
      `Paid` status against the order asset.
- [ ] Error taxonomy and audit logging completion; asset errors exist, but
      per-asset settlement/payment audit logging and operator asset CLI remain
      pending.
- [ ] Reporting: per-asset sales/settlement.
- [x] No change to `apps/api/src/ticket/verify.ts` payload or ticket script.

### Web

- [ ] API-loaded asset list and per-asset balances.
- [ ] Asset selector and per-asset amount/fee display.
- [ ] UDT channel opening/funding through JoyID.
- [ ] Clear failure state for missing asset liquidity; no CKB fallback.
- [ ] Confirmation shows the paid asset and network.

### Infrastructure / operations

- [ ] Merchant node channels and inbound liquidity per asset.
- [ ] LSP support confirmed for each UDT type script.
- [ ] Testnet token source/faucet for the canary asset.
- [ ] Monitoring, alerts, and runbooks per asset.
- [ ] Treasury/refund procedure per asset.

## 13. Open validation items

ADR-0011 is approved for testnet allow-listed UDTs without a new ticket
contract deployment, but no UDT may be enabled until V13 resolves these items:

1. Does the deployed Hosted LSP (`v0.11.0-rc1`) accept `udt_type_script` on
   tenant invoices and channel opens for the target testnet UDT?
2. Select the target testnet UDT and confirm its canonical type script and
   deployed-node support. RUSD must not be assumed to exist or be supported on
   CKB testnet; provide testnet UDT liquidity and record the exact type script.
3. Are routing fees and `maxFee` denominated in the payment asset for UDT? The
   SDK suggests yes for `max_fee_amount`, but verify on testnet.
4. What is the minimum UDT channel size and reserve policy?
5. Refund/cancellation semantics for a UDT payment: same channel, new payment,
   or manual treasury action?
6. Stablecoin pricing policy: organizer-set price vs. operator rate, rounding,
   and audit requirements.
7. Can the merchant/LSP nodes route the specific UDT through the trampoline, or
   is a direct channel required?
