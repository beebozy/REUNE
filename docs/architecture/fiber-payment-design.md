# Fiber Payment Design

> Target: Fiber `v0.11.0-rc1` Hosted LSP on testnet, plus a separate
> Reune-operated merchant Fiber node. This is the only release line with Hosted
> LSP; stable `v0.10.1` does not include it. Do not target mainnet.

## 1. Scope

This document designs the payment half of the MVP:

- How an attendee pays from a browser without operating a full Fiber node.
- How Reune receives ticket payments on a dedicated merchant Fiber node.
- How Reune verifies settlement authoritatively.
- How merchant liquidity, keys, and offline behavior are operated.

Ticket issuance is in `ckb-ticket-design.md`; the combined flow is in
`ticket-purchase-flow.md`; the proof plan is in
`../implementation/fiber-validation-plan.md`.

## 2. Verified Hosted LSP model

Verified from `nervosnetwork/fiber` `v0.11.0-rc1` (`docs/lsp.md`,
`crates/fiber-lib/src/rpc/`, `fiber-lsp-sdk` docs):

- One LSP process runs **one public trampoline node `T`** plus isolated
  `HostedTenantActor` runtimes. `T` is the only gossip-routable node.
- Each tenant has a private Fiber channel `U–T`, a separate Fiber protocol key
  for its invoice/private-channel state machines, and no public P2P listener.
- The LSP owns the tenant's Fiber protocol identity key. The client owns its
  **RootSigner** and channel signing keys. The funding wallet is a separate key
  domain. The LSP cannot sign client channel updates.
- A tenant can send and receive. Receiving is buffered while the tenant or its
  channel is offline.
- Tenant RPC allowlist includes `new_invoice`, `parse_invoice`, `get_invoice`,
  `cancel_invoice`, `settle_invoice`, `send_payment`, `get_payment`,
  `list_payments`, channel listing, and external funding/signing methods.
  Ordinary `open_channel` is denied to tenant tokens.
- Operator RPC includes `lsp_register_tenant`, `lsp_get_status`,
  `lsp_list_tenants`, `lsp_evict_tenant`, `lsp_revoke_tenant_tokens`.
- Biscuit permissions: `new_invoice`→`write("invoices")`,
  `get_invoice`→`read("invoices")`, `send_payment`→`write("payments")`,
  `get_payment`→`read("payments")`, operator methods under `read/write("lsp")`.
- Hosted `new_invoice` requires `payment_hash` or `payment_preimage`; the LSP
  does **not** invent the settle secret. Supplying only `payment_hash` creates a
  non-custodial hold invoice. Hosted invoices reject `allow_mpp: true`.
- Invoice statuses: `Open`, `Cancelled`, `Expired`, `Received`, `Paid`.
  Payment statuses: `Created`, `Inflight`, `Success`, `Failed`.
- Hosted receive buffer defaults to 24h, capped by operator
  `max_buffer_duration_ms` (max 7 days). The real deadline is the earliest of the
  buffer deadline, invoice expiry, and TLC expiry.
- No production push service, durable signer event mailbox, or fenced
  long-lived signer session exists. TLC safety deadlines and force-close remain
  the last resort.

### 2.1 Verified external funding

- `open_channel_with_external_funding` **collects cells with the supplied
  `funding_lock_script`** to build the funding transaction. The user must be able
  to sign for that lock.
- It returns a **frozen** `unsigned_funding_tx`. External signers must keep
  `inputs`, `outputs`, `outputs_data`, and `cell_deps` unchanged and only fill
  witnesses via `submit_signed_funding_tx`.
- The hosted tenant path requires `pubkey` = LSP public node, `public: false`,
  and `external_channel_signer`; the response includes `opening_context`.
- The official Fiber external-funding guide names the `fiber-wallet`
  `@ckb-ccc/ccc` example (including **JoyID redirect signing**) as the
  JavaScript reference. That example signs only wallet inputs and rebuilds the
  transaction from the original unsigned tx plus new witnesses, preserving the
  non-witness bytes.

### 2.2 Verified merchant-node facts

- A **non-hosted payee** follows ordinary Fiber routing; a hosted payee is
  buffered by its LSP.
- A standalone node's `new_invoice` can generate the preimage itself (normal
  invoice) or accept a `payment_hash` (hold invoice). `settle_invoice` and
  `cancel_invoice` exist on the node RPC.

These facts constrain the design: **Reune cannot assume a webhook, cannot treat
`Received` as paid, cannot assume the LSP settles for a standalone merchant
node, and cannot expose the trampoline node as the merchant receiver.**

## 3. Topology

### 3.1 Attendee side: Hosted LSP tenant

Approved direction. The attendee runs no node. The browser SDK registers a
tenant, stores channel keys locally, opens a private channel to `T`, and pays
invoices through `T`.

### 3.2 Merchant side: dedicated merchant Fiber node

Approved direction. Reune runs a **separate merchant Fiber node** with its own
keys, channels, and inbound liquidity. It is not the LSP trampoline node and not
an attendee tenant.

| Option | Description | Verdict |
|---|---|---|
| A. Dedicated merchant node | Reune runs a standalone Fiber node; backend/worker calls its node RPC | **Current direction.** Ordinary node RPC, independent keys, clear separation from `T`. |
| B. Dedicated hosted merchant tenant | Reune registers a merchant tenant under its own LSP, using remote funding | **Fallback only if validated.** Never the trampoline node. Simpler liquidity from `remoteFundingAmount`, but tied to the tenant signer/buffering model. |
| C. Merchant on trampoline `T` | Use `T`'s node role as merchant | **Rejected.** Conflates routing and receiving; operator blast radius; not the payment receiver. |

Why a separate node:

1. It matches the approved direction and keeps the payment receiver distinct
   from the public routing node.
2. It uses ordinary Fiber node RPC (invoices, payments, channels) rather than
   tenant Biscuit scopes.
3. It avoids coupling merchant settlement to the LSP tenant runtime.
4. It gives Reune explicit control of merchant keys and channel liquidity.

**Fallback.** If V4b (validation plan) proves a standalone merchant node cannot
source inbound liquidity or be routed to through `T`, evaluate the dedicated
hosted merchant tenant with LSP `remoteFundingAmount`. Record the result in
ADR-0001. Do not silently switch and do not use the trampoline node.

## 4. Actor and key model

| Actor | Key/credential | Location | Can sign |
|---|---|---|---|
| Attendee | CKB wallet key | Browser wallet | Checkout intent, channel funding inputs, CKB transfers |
| Attendee tenant | RootSigner + channel keys | Browser `BrowserStorage` (IndexedDB, password) | Channel updates, preimage release |
| Attendee tenant | Tenant Biscuit token | Browser SDK storage | Tenant RPC calls |
| LSP | Public node `T` key, tenant protocol keys | LSP server | Routing, tenant protocol state |
| Merchant node | Fiber node keys + channel keys | Merchant node data dir / secret store | Merchant channel updates, invoice settlement |
| Merchant worker | Node RPC credential | Merchant worker | `new_invoice`, `get_invoice`, `settle_invoice` |
| Reune operator | Biscuit operator key | API private config | `lsp_*` operator methods |
| Reune issuer | CKB private key | CKB issuer worker | Ticket issuance transactions |

Rules:

- The attendee's channel keys never reach Reune.
- The LSP operator token never reaches a browser or the merchant node.
- The merchant node's keys never reach the API or the browser.
- The CKB issuer key never reaches the merchant node or the browser.
- All keys are testnet-only for the MVP.

## 5. Lifecycle

### 5.1 LSP startup

1. Provision a testnet CKB wallet for the LSP's node funding/settlement needs.
2. Configure `fiber`, `ckb`, `rpc`, `lsp`; testnet network, CKB RPC, public P2P,
   Biscuit keys, `token_ttl_secs`, `max_active_tenants`,
   `max_buffer_duration_ms`, delivery/watchtower limits.
3. Expose tenant RPC/WS behind TLS. Keep operator RPC private.
4. Start and verify `lsp_get_status` returns the expected public node ID.

### 5.2 Merchant node provisioning (one time, then kept online)

1. Provision a standalone Fiber node with a testnet CKB wallet and persistent
   data directory.
2. Connect it to the LSP trampoline and/or another testnet peer.
3. Open a receiving channel with enough **inbound** (`remoteBalance`) capacity
   for the demo's maximum single invoice plus margin.
4. Verify the merchant node is routable from the LSP/network.
5. Create a canary invoice; verify `Open`; cancel it.
6. Keep the merchant node and worker online for the sales window.

**Needs validation:** whether `T` accepts a public channel from the merchant
node and whether another testnet peer can provide inbound liquidity. This is
V4b and the highest-risk item.

### 5.3 Attendee onboarding

1. Wallet login (ADR-0004).
2. The web app requests tenant registration through the API; the API verifies
   the session and calls `lsp_register_tenant`; the browser receives the tenant
   token and public LSP config.
3. The browser opens a channel with its wallet-funded `FundingWallet` (JoyID via
   CCC).
4. The app shows terms (local funding, LSP remote funding, fee limits, refund
   script) and requires explicit approval.
5. Payments are enabled only after `ready === true` and on-chain funding
   verification by the SDK.
6. If the channel is not ready, checkout shows an "enable payments" step.

**UX consequence:** channel setup precedes checkout. The demo may pre-provision
a known attendee tenant/channel as an operational fallback, not a product
feature.

## 6. Liquidity model

Fiber channels have two sides:

- **Local balance** is what the tenant/node can send.
- **Remote balance** is what the tenant/node can receive.

Attendee tenant:

- Needs **local balance** to pay. The attendee funds it from their CKB wallet.
- The LSP may contribute `remoteFundingAmount` (inbound for the attendee).

Merchant node:

- Needs **remote balance** (inbound) to receive. It must come from a channel
  peer's contribution.
- `remoteBalance` must cover the next invoice. Monitor it and stop accepting
  orders before it is exhausted.
- Replenishment is an operator action (open another channel, rebalance, or add a
  peer). No automated rebalancing in the MVP.

**Needs validation:** the exact source of the merchant node's inbound liquidity
and whether the Hosted LSP's `remoteFundingAmount` applies to a standalone node
or only to hosted tenants. Do not assume on-chain CKB balance is Fiber
liquidity; it is not until funded and confirmed.

## 7. Invoice and payment flow

```mermaid
sequenceDiagram
    participant API as Reune API
    participant MW as Merchant worker
    participant M as Merchant Fiber node
    participant T as LSP trampoline T
    participant A as Attendee tenant
    participant W as Attendee wallet

    API->>MW: createInvoice(orderId, amount, expiry)
    MW->>M: Check inbound remoteBalance >= amount
    MW->>M: new_invoice(amount, Fibt, expiry, [hold hash])
    M-->>MW: invoice + payment_hash
    MW-->>API: invoice, payment_hash, expires_at
    API->>API: Persist payment(OPEN), order(PAYMENT_PENDING)
    API-->>A: invoice terms
    A->>W: Confirm amount + max fee
    A->>T: send_payment(invoice)
    T->>M: Route (ordinary Fiber) or deliver
    M-->>MW: Invoice status Received / Paid
    alt hold invoice
        MW->>M: settle_invoice(payment_hash, preimage)
    end
    MW-->>API: Invoice status Paid
    API->>API: Verify hash + amount + currency
    API->>API: Mark PAID, enqueue ticket issuance
```

### 7.1 Who creates the invoice

The merchant worker creates the invoice on the **merchant node**. The API only
stores the invoice terms and payment hash against the order.

For a standalone merchant node, Reune controls the node and its keys, so the
simplest correct choice is a **normal invoice**: the node generates the preimage
and settles on TLC arrival. A **hold invoice** (`payment_hash` only, worker-held
preimage) remains an option if explicit settle control is desired. Document the
chosen mode; do not mix both for the same order.

### 7.2 Settlement verification

Settlement is verified from the **merchant node**:

1. Look up the payment hash recorded for the order.
2. Query the merchant node's `get_invoice` (and/or `get_payment`) and require
   invoice status `Paid`.
3. Verify the returned invoice's payment hash, amount, and currency match the
   order (`Fibt`, exact shannons).
4. Only then transition the order to `PAID`.

> **Approved multi-asset extension, activation gated (ADR-0011, 2026-12-17).**
> Step 3 also verifies `udt_type_script` against the order's asset (null for CKB).
> A CKB channel must not satisfy a UDT invoice, and a different UDT must not
> satisfy the selected asset. Testnet allow-listed UDTs require no new ticket
> contract deployment/change and stay disabled behind `UDT_ENABLED=false` until
> V13 passes and an asset is registered/enabled. Merchant inbound-liquidity
> selection must become asset/channel-scoped before any UDT is enabled. See
> `docs/architecture/multi-asset-payments.md` §5.3.

Never accept as proof:

- Browser `payInvoice` success.
- Invoice `Received` (held, not settled).
- Payment `Inflight`.
- A user-supplied preimage or transaction hash.
- A generic "callback" without authenticating and re-querying merchant state.

There is **no guaranteed webhook**. Use event subscription where available plus
periodic polling; make reconciliation idempotent.

### 7.3 State mapping

| Side | Source status | Reune payment state | Meaning |
|---|---|---|---|
| Invoice | `Open` | `OPEN` | Payable; not paid |
| Invoice | `Received` | `RECEIVED` | TLC held; not settled; wait |
| Invoice | `Paid` | `PAID` | Settled; issue ticket |
| Invoice | `Expired` | `EXPIRED` | No longer payable |
| Invoice | `Cancelled` | `CANCELLED` | Operator/order cancelled |
| Payment (payer) | `Created` | (not used) | Outgoing session created |
| Payment (payer) | `Inflight` | (not used) | Routing |
| Payment (payer) | `Success` | (advisory) | Payer-side success; not sufficient |
| Payment (payer) | `Failed` | (advisory) | Payer-side failure |

`Received` must not be treated as paid.

## 8. Failure handling

| Failure | Detection | Required behavior |
|---|---|---|
| Attendee channel not ready | SDK `NOT_READY` / `ready=false` | Block checkout; show setup step |
| Merchant inbound liquidity low | `amount > remoteBalance` | Reject invoice creation; alert; do not reserve indefinitely |
| Invoice creation RPC fails | RPC error | Retry idempotently by `orderId`; if persistent, release reservation |
| Payment never sent | Order deadline | Cancel open invoice; release inventory; mark `EXPIRED` |
| Payment in flight at deadline | Invoice `Received`/`Inflight` | Extend reservation until terminal or TLC deadline |
| Merchant node offline | No heartbeat | Do not issue; alert; on restart reconcile invoices |
| Merchant crashes after settle | Node may have settled | On restart query invoice; if `Paid`, proceed; if `Received`, settle |
| Payment settles after order expiry | Invoice `Paid` | Keep money, mark paid, issue if inventory exists; else `PAID_UNFULFILLED` |
| Duplicate `Paid` event | Same payment hash | Unique constraint + idempotent transition; one ticket |
| LSP evicts/revokes tenant | RPC auth error | Surface actionable error; re-register; do not lose payment records |
| Channel force-close | Channel events / chain | Stop payments on that channel; reconcile; open a new channel |
| LSP operator token compromise | Audit/anomaly | Rotate Biscuit keys, revoke tenant tokens, re-register |
| CKB ticket issuance fails | Issuer error / no commit | Keep order `PAID`; retry issuance; never charge again |

### 8.1 Late payment policy

Approved. The invoice is cancelled when the payment window closes only if still
`Open`. If `Received`, wait for settlement or TLC failure. If `Paid` after the
order was marked expired, the order becomes `PAID` and issuance is attempted.
If inventory is gone, mark `PAID_UNFULFILLED` and require manual resolution. No
automatic refund and no second charge.

### 8.2 Refunds (out of scope)

No automated refund. If issuance cannot complete, the operator may send a manual
testnet payment back using the merchant node, with the incident recorded.

## 9. Operational and security implications of receiving payments

### 9.1 Custody and trust

- Reune is the merchant and receives native CKB on testnet.
- Reune is **not** custodial for attendee channel keys: they are client-side and
  the LSP cannot sign them. The LSP still controls tenant registration, routing,
  buffering, and availability, and holds tenant protocol identity keys. That is
  a service trust, not bank custody.
- The merchant node's keys and the CKB issuer key are server-side Reune secrets.
  Testnet only. Compromise allows signing merchant channel updates / minting
  tickets; isolate by process.
- The LSP operator key has the largest blast radius (tenant registration and
  eviction); keep it private and never in a browser.

### 9.2 Funds and accounting

- A paid invoice increases the merchant node's channel balance; it is not
  automatically in an on-chain wallet. Withdrawal requires cooperative close or
  on-chain settlement.
- Reune's accounting source is the merchant node invoice/payment record plus the
  order ledger, not the browser.
- Fiber routing fees are paid by the payer; the invoice amount is the merchant's
  expected credit.
- Testnet only: no fiat conversion, payouts, or tax handling.

### 9.3 Availability

- The merchant node must be online to receive/settle. Set a short invoice expiry
  (10–15 minutes) and monitor it.
- A node that appears online may stall on an unavailable key store. Health
  checks must include the signer, not just the RPC socket.
- Run one merchant node and one worker against it. Do not run two copies of the
  same signing state; MuSig2 nonce reuse can expose channel keys.
- Back up the merchant node data dir and signer state securely; test restore.

### 9.4 Abuse and rate limits

- Authenticate tenant registration with a wallet-signed session; rate-limit per
  address and IP.
- Cap active orders per attendee/event and invoices per minute.
- Enforce `max_active_tenants` (default 64) and evict stale test tenants.
- Do not expose invoice creation to unauthenticated callers.

### 9.5 Key management

| Secret | Storage | Rotation |
|---|---|---|
| LSP Biscuit operator private key | Secret manager / offline file; API only | Rotate on compromise; revoke old tokens |
| LSP tenant tokens | Client SDK storage | 30-day TTL; re-register |
| Merchant node keys | Merchant node data dir / encrypted store | New node/channel if compromised |
| Merchant worker node RPC credential | Secret manager | Rotate with node config |
| CKB issuer key | Encrypted secret; issuer only | Testnet key; rotate before real use |
| Session signing secret | Secret manager | Rotate with session invalidation |
| QR signing secret | Secret manager | Rotate with token versioning |

### 9.6 Mainnet gap

Hosted LSP is devnet/testnet only. Before mainnet: audited signer storage,
production event delivery, fenced signer sessions, fee/channel management,
backup/monitoring, force-close handling, real refunds, and legal/accounting
review. None is in the MVP.

## 10. Limits and open risks

| Risk | Impact | Mitigation |
|---|---|---|
| Merchant node inbound liquidity unproven | Cannot receive | V4b; pre-fund; evaluate dedicated hosted tenant fallback |
| Merchant node routing through `T` unproven | Payment cannot complete | V4b; connect to `T`/another peer; test route |
| Merchant must be online | Failed/delayed payments | Keep node + worker online; short expiry; health checks |
| Community SDK unofficial | Bugs/API drift | Pin commit; adapter; vendor/fork; Phase 0 |
| No production Node `Storage` | Key loss/nonce reuse | PostgreSQL-backed atomic storage; single writer; restore test |
| JoyID redirect ↔ SDK resume | Stuck opening | Persist pending state; re-enter `openChannel`; V3/V5 |
| Same-LSP attendee↔merchant routing unproven | Payment fails | V4b canary; fallback |
| No webhook | Slow/incorrect detection | Events + polling + reconciliation |
| LSP restart/watchtower | Stuck payments | Test restart; reconcile; alert |
| Browser wallet complexity | Checkout friction | JoyID spike; documented redirect; demo fallback |

## 11. Validation

See `../implementation/fiber-validation-plan.md` for the full spike plan. The
payment-critical spikes are V1–V7 and V4b.

## 12. Configuration checklist

- [ ] Network: testnet (`Fibt`), CKB testnet RPC.
- [ ] LSP services: `fiber`, `ckb`, `rpc`, `lsp`.
- [ ] Biscuit public key and private key path; operator token private.
- [ ] Public P2P address and reachable TCP port.
- [ ] Tenant RPC/WS behind TLS; CORS limited to the web origin.
- [ ] `token_ttl_secs`, `max_active_tenants`, `max_buffer_duration_ms`,
      `max_pending_deliveries*`, watchtower limits.
- [ ] Merchant node: persistent data dir, testnet CKB, peer connections,
      inbound channel, routability.
- [ ] Merchant node RPC credential and worker; one writer.
- [ ] Invoice mode chosen (normal vs hold) and documented.
- [ ] Invoice expiry and reservation/payment deadlines coordinated.
- [ ] Health checks for LSP, merchant node, signer, and balances.
- [ ] Encrypted backups for merchant keys/data (tested restore).
