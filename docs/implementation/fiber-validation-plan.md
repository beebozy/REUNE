# Fiber / Wallet / Merchant Validation Plan

> Status: pre-implementation validation plan. Nothing in this document is
> implemented. Every claim is labelled **Verified**, **Assumption**, or
> **Needs validation**, with the source and the spike that proves it.

## 1. Purpose

Before building the product, prove four things on testnet:

1. A browser attendee can register a Hosted LSP tenant, open a funded channel
   with JoyID/CCC signing, and pay an invoice.
2. A Reune-operated merchant Fiber node can create an invoice and receive that
   payment through ordinary Fiber routing.
3. Reune can independently verify settlement from the merchant node and issue a
   CKB ticket only after `Paid`.
4. The ticket script enforces non-transferability and has a defined
   cancellation/consumption lifecycle that does not silently lose inventory.

If any of these fails, stop and report the specific gap. Do not substitute a
different architecture silently.

## 2. Versions and pins under test

| Component | Pin to validate | Notes |
|---|---|---|
| Fiber node / Hosted LSP | `nervosnetwork/fiber` `v0.11.0-rc1` | Only line with Hosted LSP; `v0.10.1` lacks it. Devnet/testnet only. |
| Browser/Node Fiber SDK | `fiber-lsp-sdk@0.1.1` (joii2020), commit `ea859f95095a812160da0c9ca8972baea90b8370` | Unofficial community SDK. Node 24, pnpm 11.17.0, Rust/WASM toolchain. |
| CKB client | `@ckb-ccc/ccc` (pin the version used by `fiber-wallet` at validation time) | Wallet, signer, lock/address, tx conversion. |
| Wallet | JoyID via CCC (`@joyid/common`, `@joyid/ckb`) | Redirect signing. |
| Network | CKB testnet, native CKB (`Fibt`) | No mainnet or real-value stablecoin. Allow-listed testnet UDTs are approved in principle (ADR-0011, 2026-12-17) with no ticket contract deployment/change, but remain disabled until V13 passes and an asset is selected/registered. |
| DB | PostgreSQL | Business state and merchant signer state. |

Record the exact git tags/commits, `package.json` versions, CKB testnet genesis
hash, and LSP public node ID with every spike result.

## 3. Verified facts that constrain the design

### 3.1 Funding-signing contract

**Verified** from the external-funding guide, RPC reference, and SDK source:

- `open_channel_with_external_funding` collects cells with the supplied
  `funding_lock_script` to build the funding transaction. The user must be able
  to sign for that lock.
- It returns a **frozen** `unsigned_funding_tx`. External signers must keep
  `inputs`, `outputs`, `outputs_data`, and `cell_deps` unchanged and only fill
  witnesses via `submit_signed_funding_tx`.
- The community SDK's `FundingWallet` contract is:
  - `getFundingTerms(network)` — both parties' contributions, refund script, fee
    limits.
  - `verifyFunding(tx, terms, network)` — validate contributions, input
    ownership, change, fees; return the `OutPoint` of **every input in order**.
  - `signFundingTransaction(tx)` — sign only wallet-owned inputs and preserve
    the raw transaction.
- The SDK re-verifies independently: `sameRaw` strips witnesses and compares the
  rest; `verifyFunding` re-resolves each input through the trusted
  `ChainProvider`, re-checks capacity/UDT contributions, change, and fees.
- `ChainProvider.getCell` must resolve funding inputs **including cells now spent
  by this exact transaction**. Implement it via `get_transaction`, not only
  `get_live_cell`.

### 3.2 JoyID + CCC is supported prior art

**Verified** from `fiber-wallet` and the official Fiber external-funding guide's
JavaScript reference:

- `fiber-wallet` converts the JSON-RPC tx to `ccc.Transaction`
  (`toCccTransaction`), signs only the wallet inputs
  (`signer.signOnlyTransaction`), and rebuilds the transaction from the
  **original** unsigned tx plus the signed witnesses (`withFundingTxWitnesses`).
- This preserves the non-witness bytes, matching the SDK's `sameRaw`.
- `fiber-wallet` implements **JoyID redirect signing**: `prepareJoyIdSignTx`
  builds the JoyID challenge with `calculateChallenge`, redirects with
  `signMessageWithRedirect`, persists a pending funding request in
  `localStorage`, and reconstructs the signed tx on return.
- The official guide explicitly links to this CCC example (including JoyID) for
  JavaScript external funding.

**Conclusion:** JoyID can sign the exact funding transaction returned by the
Hosted LSP, provided the adapter preserves the raw transaction and handles the
redirect. The remaining risk is the integration with the community SDK's
`openChannel` resume flow, not the signature scheme.

### 3.3 Merchant receiver and routing

**Verified** from the LSP docs and RPC reference:

- A hosted tenant invoice carries a `TrampolineRouteHint`; a hosted payee is
  buffered by its LSP.
- **For a non-hosted payee, the final hop follows ordinary Fiber routing.** A
  standalone merchant node is a non-hosted payee.
- A standalone node can generate the preimage itself (normal invoice) or accept
  a `payment_hash` (hold invoice); `settle_invoice` and `cancel_invoice` exist on
  the node RPC.
- Hosted tenant invoices require `payment_hash`/`payment_preimage` and reject
  `allow_mpp: true`.

**Needs validation:** whether the standalone merchant node can source inbound
liquidity and be routed to through the Hosted LSP's public trampoline node.

### 3.4 Ticket lock constraint (correction)

**Verified CKB rule:** every input's **lock script** must authorize a spend. A
type script cannot bypass or grant a lock. Therefore:

- A ticket locked only to the attendee's JoyID lock **cannot be spent by Reune**
  to cancel, revoke, or consume it.
- Issuer-side on-chain cancellation/consumption requires either a custom
  dual-authority lock or an off-chain/registry mechanism.
- Implementing a dual-authority lock that verifies both JoyID (secp256r1) and
  the issuer (secp256k1) is non-trivial and is **not** assumed for the MVP.

## 4. Answers to the required risk questions

| # | Question | Answer | Status |
|---|---|---|---|
| 1 | How does the browser register with the Hosted LSP? | The web app requests registration through the Reune API; the API authenticates the wallet session and calls `lsp_register_tenant` with the operator token; the browser receives the tenant token and public LSP config. The SDK's `setup()` sends `root_signer_pubkey` + a signed `request_id`. | **Verified** in SDK + RPC; prove in V1/V2. |
| 2 | Who generates/controls the Fiber root and channel keys? | The browser SDK generates and stores the tenant **RootSigner** and channel signing keys in `BrowserStorage` (IndexedDB, password-locked). The LSP owns the tenant's Fiber protocol identity key but cannot sign client channel updates. | **Verified** in LSP docs + SDK. |
| 3 | Who funds each side of the attendee channel? | Attendee funds the local amount from their CKB wallet (`fundingAmount`); the LSP contributes `remoteFundingAmount` from its side. The node collects attendee cells by `funding_lock_script`; the attendee signs exactly those inputs. | **Verified** in RPC + SDK; amount terms need V4. |
| 4 | How does Reune fund/replenish LSP liquidity? | The LSP holds testnet CKB and channel balances. Replenishment is an operator action: on-chain top-up, open channel, or rebalance. No automated rebalancing in the MVP. | **Needs validation** (V4/V4b); operational. |
| 5 | How does the merchant node create invoices and receive payments? | Dedicated Reune merchant Fiber node calls `new_invoice` (normal or hold) and is reachable via ordinary Fiber routing. It must have inbound liquidity. | **Needs validation** (V4b/V6). |
| 6 | How does the backend verify settlement? | Query the merchant node's `get_invoice`/`get_payment` and require `Paid` + matching payment hash, amount, currency. Never trust the browser, `Received`, or `Inflight`. | **Verified** principle; prove in V6. |
| 7 | Payment settles but issuance fails? | Order stays `PAID`; ticket `ISSUANCE_FAILED`; retry with the stored signed tx; never charge again; alert; manual resolution if exhausted. | **Designed**; test in V9. |
| 8 | Browser restart / interrupted operation recovery? | Use the same `BrowserStorage`; `listTenants` → `createClient`; SDK resumes openings and payments. JoyID redirect must persist pending signing state and re-enter `openChannel`. | **Partially verified**; V5/V7. |
| 9 | Duplicate invoice/payment/issuance/check-in prevention? | Idempotency key per order; unique payment hash; order row lock; one lease per ticket; unique `(ticket_id)` check-in; unique issuance tx hash + chain backstop. | **Designed**; test in V8/V9/V11. |
| 10 | How does the ticket script reconcile non-transferability with lifecycle? | Type script rejects owner transfers and enforces issuer-gated mint. Cancellation/consumption is off-chain/registry (option A); on-chain lifecycle needs a dual-authority lock (option B). See ADR-0010. | **Correction**; ADR-0010 approved direction. |

## 5. Validation spikes

Each spike is a disposable harness, not product code. Record results with the
date and pins.

### V1 — Hosted LSP boots and registers

- Start `v0.11.0-rc1` with `fiber`, `ckb`, `rpc`, `lsp`; testnet CKB RPC; Biscuit
  keys; public P2P.
- `lsp_get_status` returns the expected public node ID.
- Register one attendee tenant through the API proxy.
- **Pass:** tenant is `active`, token works for `get_invoice`.
- **Fallback:** fix config/network; escalate if the LSP cannot boot.

### V2 — Browser tenant registration and channel open

- Browser SDK `setup()` + `openChannel({ wallet })` with a plain dev wallet.
- **Pass:** `ready === true`; funding tx confirmed; channel listed.
- **Fallback:** use the SDK's integration example; capture the exact error.

### V3 — JoyID/CCC funding signature

- Implement a `FundingWallet` adapter using CCC:
  - `getFundingTerms` from trusted config/backend.
  - `verifyFunding` mirrors the SDK checks and returns all input outpoints.
  - `signFundingTransaction` uses `toCccTransaction` →
    `signer.signOnlyTransaction` → `withFundingTxWitnesses(original, witnesses)`.
- **Chosen path (2026-12-09): JoyID popup via `ccc.JoyId.CkbSigner`.** CCC's
  official JoyID CKB signer uses a popup and `signOnlyTransaction`, the same CCC
  signing path proven with a private key. Implemented in `apps/web`.
- **Deferred:** the redirect bridge (persist the pending request,
  `calculateChallenge`, `signMessageWithRedirect`, reconstruct witnesses on
  return, re-enter `openChannel` with the same storage). Better for mobile, but
  not implemented by CCC and unverified; future scope.
- **Pass:** SDK accepts the signed tx (`sameRaw`), channel reaches `ready`; a
  web-only popup flow does not need redirect persistence.
- **Fallback:** another CCC-compatible signer (not an embedded wallet). Report
  the specific gap before proposing Rust/WASM.

### V4 — LSP liquidity terms

- Read `getFundingTerms`; confirm `fundingAmount`, `remoteFundingAmount`,
  `maxWalletDebit`, fee limits.
- Confirm the attendee's local balance after opening covers the demo price.
- **Pass:** a tenant can pay an invoice of the demo amount.
- **Fallback:** adjust `fundingAmount`/channel size; document minimums.

### V4b — Merchant node inbound liquidity and routing

- Run a standalone merchant Fiber node; connect it to the LSP trampoline and/or
  another testnet peer.
- Open a channel that gives the merchant **inbound** (`remoteBalance`) capacity.
- Confirm the LSP trampoline (or another route) can forward a payment to the
  merchant node.
- **Pass:** attendee tenant pays merchant node invoice; merchant node reaches
  `Received`/`Paid`.
- **Fallback:** if the merchant node cannot source inbound liquidity or be
  routed to, evaluate the dedicated hosted merchant tenant (LSP
  `remoteFundingAmount`). Do not use the trampoline node as the merchant.

### V5 — Browser restart and interrupted opening/payment

- Refresh mid-opening; same storage; SDK resumes.
- Refresh after invoice creation; payment record resumes.
- **Pass:** no duplicate opening/invoice; state is consistent.
- **Fallback:** fix the storage/adapter; do not ship without restart recovery.

### V6 — Merchant invoice and settlement verification

- Merchant node creates an invoice (normal or hold).
- Attendee pays; merchant node status transitions `Open` → … → `Paid`.
- Backend polls/consumes events and verifies hash, amount, currency.
- **Pass:** backend issues only on `Paid`; `Received` is not treated as paid.
- **Fallback:** if the merchant node cannot create/receive, use the dedicated
  hosted tenant (if V4b proves it) — with approval.

> When validating an allow-listed UDT under ADR-0011 (approved, gated), this spike must also verify `udt_type_script`; see V13.

### V7 — Merchant persistent storage

- Implement a PostgreSQL-backed SDK `Storage` (`get`, `list`, atomic `commit`,
  `getRootKey`, cross-process `withLock`, `onLock`, `lockVersion`).
- Restart the merchant worker mid-invoice and mid-settlement.
- **Pass:** no lost invoice/preimage; no double settlement; no two writers.
- **Fallback:** do not use `MemoryStorage`; fix the adapter before integration.

### V8 — Duplicate prevention

- Duplicate `POST /orders` with the same key.
- Duplicate `Paid` events.
- Duplicate check-in scans.
- **Pass:** one order, one payment transition, one ticket, one check-in.
- **Fallback:** add the missing constraint/lock; do not rely on UI guards.

### V9 — Issuance failure and recovery

- Force issuer failure after `Paid` (low balance, RPC error, rejected tx).
- **Pass:** order stays `PAID`; retry uses the stored signed tx; no second
  charge; alert fires; eventual `TICKET_ISSUED` or `ISSUANCE_FAILED`.
- **Fallback:** fix the issuance state machine; do not fake issuance.

### V10 — Ticket script on devnet

- Valid mint accepted.
- Non-issuer mint rejected.
- Transfer rejected.
- Wrong recipient rejected.
- Duplicate/malformed args rejected.
- Duplicate issuance (same Type ID) rejected.
- Cancellation/consumption lifecycle behavior matches ADR-0010.
- **Pass:** all cases match; no spend path bypasses the rules.
- **Fallback:** fix the script; do not deploy.

### V11 — CKB issuance and ownership display

- Issuer builds/signs/broadcasts; wait for `committed` + live matching Cell.
- Ownership query returns the attendee's live Cell only.
- **Pass:** ticket displayed from chain data; reorg reconciliation works.
- **Fallback:** fix capacity/deps/confirmation; do not claim issued early.

### V12 — QR check-in

- Static signed token; scanner posts over an organizer session.
- First scan succeeds; second is rejected; forged/expired/wrong-event tokens
  fail.
- **Pass:** atomic one-time redemption; no PII in the payload.
- **Fallback:** fix the token/constraint; do not ship a forgeable QR.

### V13 — UDT asset channel, invoice, and settlement (approved testnet spike; ADR-0011)

ADR-0011 was approved on 2026-12-17 for testnet allow-listed UDTs **without a
new ticket contract deployment or change**. V13 is now an allowed validation
spike, not a blocker to approval; it is still required before enabling any UDT
asset (`UDT_ENABLED=false` until it passes and the asset is registered).

- Select the target testnet UDT (do not assume RUSD exists or is supported) and
  confirm the deployed LSP/merchant nodes accept its canonical type script.
- Open a UDT channel with `FundingTerms.udtTypeScript`; confirm
  `funding_udt_type_script` and the token contribution.
- Create a UDT invoice; verify `ParsedInvoice.udtTypeScript` and the amount in
  base units.
- Pay it; verify settlement from the merchant node, including the UDT script.
- Assert a CKB channel cannot pay the UDT invoice and a different UDT cannot
  satisfy it.
- **Pass:** end-to-end UDT payment and settlement verification; ticket issuance
  still consumes CKB capacity and the official-ticket predicate is unchanged.
- **Fallback:** do not enable the asset; stay CKB-only.

V13 may now be run once a target testnet UDT asset is selected and its canonical
type script is confirmed. Keep `UDT_ENABLED=false` and native CKB as the default
until V13 passes and the operator explicitly registers/enables the asset.

## 6. Known blockers to resolve before implementation

1. ~~**Merchant node inbound liquidity** and routing through the LSP trampoline
   are unproven (V4b). This is the highest-risk item.~~ **Resolved (V4b pass):**
   the standalone merchant has inbound liquidity from its LSP channel, and a
   hosted attendee tenant paid a merchant invoice via `tenant → LSP → merchant`
   (merchant `get_invoice = Paid`). The LSP is the routing hub for the direct
   2-hop path; a longer multi-hop/trampoline path is not required for the MVP.
2. **JoyID redirect ↔ community SDK resume** needs a concrete bridge (V3/V5).
   The CCC `signOnlyTransaction` funding-signature path is proven (V3); the
   browser redirect-persistence and witness-reconstruction flow is not.
3. **Ticket cancellation/consumption** cannot be issuer-authorized on an
   attendee-locked Cell; option A (off-chain/registry) is the approved direction.
   Option B (dual-authority lock) requires separate approval before building.
4. **PostgreSQL-backed SDK `Storage`** must be implemented and restart-tested
   (V7). `MemoryStorage` loses the root key and channel/payment state on restart.
5. **No production webhook**; the merchant worker must poll/WS and reconcile.
6. **Payer liveness:** settlement is interactive, so the attendee/browser must
   stay online until `complete`; the demo UX must not navigate away or close on
   `Inflight`/`Success`. Testnet channel state is otherwise stranded on abandon.

## 7. Exit gates

- **Gate G1 (funding):** V1–V4 pass, including JoyID signing.
- **Gate G2 (merchant):** V4b + V6 + V7 pass.
- **Gate G3 (ticket):** V10 + V11 pass.
- **Gate G4 (end-to-end):** V8 + V9 + V12 pass and the full flow is rehearsed.

Do not start checkout UI work until G1 and G2 pass. Do not deploy the ticket
script until G3 passes.

**Gate status (2026-12-09):** G1 partially met — V1–V4 pass structurally with a
CCC secp256k1 signer, and the JoyID **popup** adapter is scaffolded in-repo and
statically verified (typecheck, build, API/proxy smoke); the live JoyID popup run
is still pending. The redirect variant is deferred to mobile. G2 partially met —
V4b passes (merchant `Paid` via `tenant → LSP → merchant`); V6 backend settlement
verification and V7 persistent `Storage` remain. G3/G4 not started.

## 8. Validation log

Entries are append-only. Each records the date, binary pins, the exact command
shape, and the observed result. A spike is only "passed" when its pass criteria
are met; partial results are labelled as such.

### 2026-12-09 — V1: Hosted LSP boots and authenticates

**Environment**

- macOS 15.5 (arm64), `fnn` `v0.11.0-rc1` (commit `7a61b74`, 2026-11-28).
- Node 24.24.0 for harness tooling; CKB testnet RPC `https://testnet.ckb.dev/rpc`.
- `biscuit-cli 0.6.0-beta.2`; keypair generated with `biscuit keypair`.

**Config** (`config/lsp/config.yml`): services `fiber,ckb,rpc,lsp`; loopback
P2P (`127.0.0.1:8228`), RPC (`127.0.0.1:8227`), WS (`127.0.0.1:8229`);
`announce_listening_addr: false`; `rpc.biscuit_public_key` +
`rpc.biscuit_private_key_path` set to the generated pair; CKB key seeded at
`$BASE_DIR/ckb/key` (plaintext hex is migrated to the encrypted format on
first boot under `FIBER_SECRET_KEY_PASSWORD`).

**Result**

- `fnn` starts `fiber,ckb,rpc,lsp` with no startup error.
- `lsp_get_status` (operator token, `read("lsp")`) returns:
  `public_node_id=03a01be2…976f15`, `registered_tenants=0`, `active_tenants=0`.
- `lsp_list_tenants` returns `[]`.
- `node_info` (`read("node")`) returns version `0.11.0-rc1`, testnet
  `chain_hash=0x10639e08…f9606`, `peers_count=2`, funding lock derived from the
  CKB key, `synced_to_graph=false` at capture time.
- Unauthenticated `lsp_get_status` is rejected with `-32999 Unauthorized`.
- Peers: both shipped testnet bootnodes connected.

**Status: partial pass.** Boot, operator auth, status, and peer connectivity
are verified. The proof-based `lsp_register_tenant` path and a tenant token
calling `get_invoice` are deferred to V2, where the SDK constructs the
`TenantRegistryPayload` proof; hand-rolling that proof is not a product path.

**Funding note:** the Pudge testnet faucet (`faucet-api.nervos.org`,
`POST /claim_events`) funded the LSP funding lock with 100,000 CKB
(`get_cells_capacity` confirmed 10000000000000 shannons after commit). This
removes the earlier "funded testnet CKB" blocker for channel spikes.

### 2026-12-09 — V4b/V6 (merchant leg): standalone merchant receives via LSP channel

**Setup**

- Second `fnn v0.11.0-rc1` process: standalone merchant (`fiber,ckb,rpc` only,
  no LSP), loopback P2P `127.0.0.1:8328`, RPC `127.0.0.1:8327`, separate CKB key,
  funded with 100,000 CKB from the same faucet.
- Connected merchant → LSP with `connect_peer`
  `{address: "/ip4/127.0.0.1/tcp/8228", pubkey: "0x03a01be…976f15"}`. The
  `/p2p/<hex>` multiaddr form is rejected (it expects a base58 PeerId), so pass
  transport `address` and Fiber `pubkey` as separate fields.
- LSP opened a single-funded 50,000 CKB channel to the merchant
  (`open_channel` `{pubkey: merchant, funding_amount: "0x48c27395000"}`).
  Merchant auto-accepted as acceptor with `local=0`,
  `remote≈50,000 CKB` (its inbound capacity). State reached `ChannelReady`.
- Merchant created a normal 10 CKB invoice (`new_invoice`, `currency: "Fibt"`).
  Numeric RPC fields (`amount`, `expiry`, `timeout`) must be hex strings.
- LSP paid the invoice (`send_payment` `{invoice, timeout}`).

**Result**

- Merchant `get_invoice` → `Paid`; LSP `get_payment` → `Success` (first poll).
- Confirms: standalone merchant invoice creation; merchant inbound liquidity from
  a single-funded LSP channel; LSP→merchant payment settlement; merchant-side
  `Paid` is observable and authoritative.

**Status: partial pass (merchant leg).** This proves the merchant side of V4b/V6
and the "merchant has inbound liquidity" risk. It does **not** yet prove the
full topology `hosted attendee tenant → LSP trampoline → merchant`, because the
payer here was the LSP's own operator wallet over a direct channel. The hosted
tenant payer requires V2/V3 (SDK registration + external-funding signing).

**Open decision surfaced:** merchant invoice mode. This spike used a normal
invoice (merchant node holds the preimage). The community SDK's `createInvoice`
uses a hold invoice (client holds the preimage). Do not mix modes per order; the
choice still needs to be fixed before the merchant worker is built.

**Operational note:** both nodes hold the faucet-funded keys under their
`$BASE_DIR/ckb/key` files. These are disposable testnet keys; never reuse them
beyond the hackathon.

### 2026-12-09 — V2/V3/V4/V4b: hosted attendee tenant external-funded channel + full settlement

**Setup**

- Node harness (`attendee-harness/harness.mjs`, Node 24) using `fiber-lsp-sdk@0.1.1`
  (file dependency) and `@ckb-ccc/ccc@1.3.8` (the SDK devDep `1.14.0` does not
  exist on npm; `1.3.8` is `latest`).
- Attendee wallet = CCC `SignerCkbPrivateKey` (secp256k1), faucet-funded with
  100,000 CKB. It uses the same `signOnlyTransaction` path as JoyID, so this
  de-risks V3; the JoyID **redirect** bridge is still a separate browser spike.
- Trusted `NetworkConfig` for Fibt: Fiber FundingLock /
  CommitmentLock (`args: 0x`, `hash_type: type`), `commitmentCellDeps: 2`,
  `epochDurationMs: 14400000`, `minimumShutdownFee: 1 CKB`, secp256k1 dep-group
  from CCC as `terms.fundingLockScriptCellDeps`. LSP node pubkey is passed to
  the SDK **without** `0x`.

**V2 — tenant registration (PASS)**

- `lsp.setup({ fiberLsp, registration })` builds the `RegisterLspTenantParams`
  proof (`request_id`, `root_signer_pubkey`, `signature`, `signed_at`);
  `debugRegisterTenant` posts it to `lsp_register_tenant` with the operator
  Biscuit token. Tenant returns `ready: true`, `credentialStatus: available`.

**V3/V4 — external-funded channel open (PASS)**

- `client.openChannel({ wallet })` drives `getFundingTerms` → node freezes
  `unsigned_funding_tx` → wallet `verifyFunding` returns approved inputs →
  `signFundingTransaction`. CCC signs via `signOnlyTransaction`; only witnesses
  change, and the SDK's `sameRaw` accepts the result.
- Funding tx committed on-chain (observed in block `0x16414d5`); channel reached
  `ChannelReady` with `localBalance = funding × 1e8 − 100 CKB`.

**Reserved-CKB correction (important SDK/LSP contract)**

- The node auto-accepts with
  `auto_accept_channel_ckb_funding_amount`, default
  `MIN_OCCUPIED_CAPACITY (99 CKB) + DEFAULT_MIN_SHUTDOWN_FEE (1 CKB) = 100 CKB`.
  `get_funding_and_reserved_amount` carves all 100 CKB into the remote reserve,
  so `context.remote_amount = 100 CKB` and usable remote balance is `0`.
- The SDK requires `context.remote_amount === terms.remoteFundingAmount` and
  `tx.outputs[0].capacity === fundingAmount + remoteFundingAmount`. Therefore
  `terms.remoteFundingAmount` **must be 100 CKB**, not `0`. The attendee's usable
  local balance is `funding − 100 CKB` (e.g. 50,000 → 49,900 CKB).
- This value is deterministic for an LSP with default config. If the LSP overrides
  `auto_accept_channel_ckb_funding_amount`, the attendee's funding terms must
  track it (the browser must receive it from trusted backend/config, not guess).

**V4b — full topology tenant → LSP → merchant (PASS)**

- Attendee tenant opened a channel, waited for `ChannelReady`, and paid a 1,000 CKB
  merchant invoice routed LSP → standalone merchant node.
- Tenant payment status `Inflight → Success`; merchant `get_invoice → Paid`;
  merchant channel balance `10 → 1010 CKB` (invoice received); LSP forwarded on
  the merchant channel. Confirms the full MVP settlement topology with a hosted
  tenant payer.

**Operational findings that constrain the design**

- A failed **pre-submit** opening still reserves the funding inputs in the node's
  coin selector; a retry fails with "capacity not enough". Clean up non-Ready
  orphan channels with `abandon_channel`, and/or resume from persistent storage.
- Settlement is an interactive commitment update: the **payer must stay online
  until `complete` (not merely `status=Success`)**. Exiting on `Inflight` strands
  the TLC — one attempt left the merchant invoice `Open`; exiting on `Success`
  before `complete` left the payer's own channel balance unreconciled.
- `list_channels` balances can lag until the final commitment settles;
  merchant-side `get_invoice=Paid` is the authoritative settlement signal.

**Still open after this spike**

- JoyID **popup** signing in the browser (scaffolded later the same day; see the
  next entry). Redirect remains deferred to mobile.
- Persistent SDK `Storage` (V7): `MemoryStorage` loses the root key and channel
  state on restart, so restart recovery is not yet proven. Implement a
  PostgreSQL-backed `Storage` (`get`, `list`, atomic `commit` with `expected`,
  `getRootKey`, cross-process `withLock`, `onLock`, `lockVersion`).
- Merchant invoice mode (normal vs hold) remains an open decision.

### 2026-12-09 — V3/V2 (in-repo browser scaffold): JoyID popup adapter + API proxy

**Environment**

- Node 24.24.0, pnpm 10.34.4, `fiber-lsp-sdk@0.1.1`, `@ckb-ccc/ccc@1.3.8`,
  Vite 5.4.21, React 18.3.
- Code added in `apps/api` (Fastify) and `apps/web` (Vite/React); see
  `docs/implementation/joyid-funding-spike.md`.

**Decision**

- Implement JoyID via **`ccc.JoyId.CkbSigner` popup + `signOnlyTransaction`**
  (approved). Redirect bridge deferred; it is not implemented by CCC and would
  require hand-rolled WebAuthn witness reconstruction.

**What was built**

- `apps/api`: privileged tenant registration (`/api/tenants/register`) holding the
  operator Biscuit token server-side, plus a method-allow-listed `/api/lsp`
  JSON-RPC proxy that forwards the tenant bearer token.
- `apps/web`: CCC JoyID signer, CKB JSON-RPC `ChainProvider`, `FundingWallet`
  adapter (JoyID known-script cell deps, `remoteFundingAmount = 100 CKB`),
  registration client, `BrowserStorage`, and a three-step UI.
- Vite config handles the SDK's WASM (`new URL(... wasm)`, top-level await) and
  aliases its Node-only `node:fs/promises` branch to a throwing stub; `/api` is
  proxied to the API.

**Verified (commands actually run)**

- `pnpm -r typecheck` → both packages pass.
- `pnpm --filter @reune/web build` → pass; emits
  `dist/assets/fiber_lsp_sdk_wasm_bg-*.wasm` (2.7 MB).
- API smoke: `GET /api/health` → `200 {"ok":true}`; invalid registration → `400`;
  allow-listed `/api/lsp` without token → `401`; `lsp_register_tenant` via
  `/api/lsp` → `400` (`method_not_allowed`); allow-listed + fake token → proxied
  upstream (`200`, LSP `-32999 Unauthorized`).
- Vite dev: SDK resolves; `wasm.js` has `node:fs` replaced by the stub and the
  WASM asset served as `application/wasm`; same-origin `/api/health` and
  `/api/lsp` proxy correctly.
- CCC runtime: `ccc.JoyId.CkbSigner`, `ccc.ClientPublicTestnet`,
  `ccc.KnownScript.JoyId` present; `ClientPublicTestnet().addressPrefix === "ckt"`;
  JoyID known-script lookup returns 5 cell deps.

**Verified live (2026-12-11, attempt 5)**

- JoyID popup end-to-end funding path: tenant registration → frozen funding tx →
  JoyID `signOnlyTransaction` → `ChannelReady`, with the funding tx committed
  on-chain. Details below under "live run attempt 5".

**Not verified**

- `sub_key` credentials (CCC's JoyID `signOnlyTransaction` uses
  `prepareSighashAllWitness(script, 0, client)` and does not handle COTA subkey
  unlock).
- Multi-input funding, reload-mid-open recovery, and the payment leg in-browser.
- Hosting/HTTPS and production API hardening (no auth or rate limiting yet).

**Status: PASS (funding path, 2026-12-11).** The live browser run reached
`ChannelReady` with a committed funding tx. This does not include the checkout
flow.

### 2026-12-10 — live browser run: CKB RPC instability + fresh LSP recovery

**Symptoms (first live run)**

- JoyID connect and tenant registration succeeded (`tenant c0d84d0d…f3f7d8`,
  credential available), but every `openChannel` failed before signing:
  - `Failed to build unsigned funding tx: Failed to call CKB RPC: http error:
    \`error decoding response body\``
  - then `tenant opening interrupted; retry the same request: timeout`
  - then `RPC request was interrupted; its outcome may be unknown`.
- The API proxy was healthy (200s in its log); the failures were the **LSP node**
  calling `https://testnet.ckb.dev/rpc`, not the browser. Direct probes of that
  RPC alternated between fast 200s and a 10 s stall, i.e. an upstream quality
  issue.

**Recovery**

- Old LSP stopped; its CKB key was encrypted and the `FIBER_SECRET_KEY_PASSWORD`
  was not recoverable, so it cannot be restarted. A **fresh LSP node** was
  created (new data dir, new CKB key, same Biscuit keypair, same loopback ports,
  password stored outside the repo).
- Tried `https://testnet.ckbapp.dev/`; the fresh node failed startup on type-id
  cell-dep resolution against it, so it was started on
  `https://testnet.ckb.dev/rpc` instead (boots cleanly).
- New LSP identity: `public_node_id=034dd8ae…3dd935e5`, default funding lock args
  `0x2185dbd7…f337559e`, address
  `ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsqfpshdawqc53yh7c5htlff0nm6u7vm4t8s95k74e`.
- Funded the new LSP funding lock with **10,000 CKB** from the Pudge testnet
  faucet (`POST https://faucet-api.nervos.org/claim_events`); claim committed
  (`tx 0x36d4481e…e4c761`), `get_cells_capacity = 0xe8d4a51000` (10,000 CKB).
- `lsp_get_status` confirms the new node with `registered_tenants=0x0`,
  `active_tenants=0x0`; `peers_count=2`.
- `apps/web/.env` `VITE_LSP_NODE_PUBKEY` updated to the new node id. The web app
  scopes its stored tenant by LSP pubkey prefix
  (`reune.tenant.<pubkey-prefix>`), so the old tenant does not collide; a fresh
  tenant will be registered against the new LSP.

**Status: ready to re-test.** Environment recovered and funded; the live JoyID
popup end-to-end run has **not** yet passed and must be repeated from scratch
(connect → register on new LSP → open channel). Note: `testnet.ckb.dev` remains
the CKB RPC and is still the most likely source of transient open failures.

### 2026-12-10 — live run attempt 2: "Unapproved funding dependency" (fixed)

**Symptom**

- On the fresh LSP, JoyID connect + tenant registration passed (`tenant
  2138d875…aead37`, credential available). `openChannel` then failed at SDK
  verification: **`Unapproved funding dependency`**. The node had successfully
  built the frozen funding tx; our adapter's structural check passed; the SDK's
  own cell-dep allow-list rejected it.

**Root cause (confirmed empirically)**

- The frozen funding tx has **6** cell deps: the 5 JoyID lock deps passed via
  `FundingTerms.fundingLockScriptCellDeps` **plus** the secp256k1-blake160 dep
  group (`0xf8de3bb4…ee5d37:0x0`). The extra dep is required because the LSP
  funds its 100 CKB `remoteFundingAmount` from its **own** secp256k1 input
  (observed as a second funding input from the LSP's faucet cell).
- `verifyFunding` allows only `network.fundingCellDeps ∪
  terms.fundingLockScriptCellDeps`. `FIBT_NETWORK.fundingCellDeps` was `[]`, so
  the LSP input's dep group was unapproved. A secp256k1 attendee happened to pass
  because its own lock deps equal the LSP's (both secp); JoyID does not.
- Verified with a headless probe (secp and JoyID funding locks): secp tx deps =
  1 (secp group); JoyID tx deps = 6 (5 JoyID + secp group).

**Fix**

- `apps/web/src/lib/config.ts`: `FIBT_NETWORK.fundingCellDeps` now includes the
  testnet secp256k1-blake160 dep group. Re-running the JoyID probe with the fixed
  allow-list reports `unapproved: []`.
- `pnpm -r typecheck` and `pnpm --filter @reune/web build` pass.

**Environment notes**

- The failed pre-submit openings reserve the LSP's funding input; to avoid the
  resulting `TxAbort … Funding failed` on retry, the LSP's transient
  channel/tenant state (`fiber/store`, `fiber/backups`, `lsp/tenants`) was moved
  aside and the node restarted with the **same** identity (`034dd8ae…3dd935e5`),
  CKB key, and 10,000 CKB balance. Current state: 0 tenants, 0 channels, 2 peers.
- The browser's stored tenant belongs to the wiped state; the app will fail the
  restore and register a fresh tenant (its tenant key is scoped by LSP pubkey).

**Status: still not passed end-to-end.** The funding-deps blocker is fixed and
proven at the build/verification layer; the live channel must still reach
`ChannelReady` with the JoyID signature.

### 2026-12-10 — live run attempt 3: stale JoyID type-ID cell deps (fixed)

**Symptom**

- JoyID connect, tenant registration, funding-term building, and JoyID witness
  signing all completed, but the channel never reached `ChannelReady`. The LSP
  logged the funding transaction as **rejected**:
  `TransactionFailedToResolve: Resolve failed Unknown(OutPoint(0x4a596d31…))`.
  No funding cell ever appeared on-chain; the UI's `AwaitingTxSignatures` was
  **not** a success state.

**Root cause (confirmed on-chain)**

- `ClientPublicTestnet`'s JoyID known-script entry lists 5 cell deps, two of which
  (`0x4a596d31…:0` = the JoyID lock code cell, `0x4a596d31…:1` = an aux cell)
  are **type-ID cells that have moved**; the configured outpoints are spent
  (`get_live_cell` → `unknown`). CCC resolves those `type` deps at build time via
  `Client.getCellDeps` — its own header comment notes such an outpoint "may look
  spent when checked directly."
- Our adapter mapped `known.cellDeps[i].cellDep` directly and **dropped the
  `type` field**, so the LSP received the stale outpoints and submitted them
  verbatim. The node could not resolve them, so it rejected the funding tx. This
  is an **adapter bug**, not a broken JoyID deployment.

**Fix**

- `apps/web/src/lib/fundingWallet.ts`: `getFundingTerms` now calls
  `await client.getCellDeps(known.cellDeps)` and maps the **resolved** deps into
  `fundingLockScriptCellDeps`, instead of the configured outpoints.
- Verified headlessly against testnet: the two stale outpoints resolve to live
  cells `0x862537e6…:0` and `0x05836e21…:2`; the other three deps were already
  live. `pnpm -r typecheck` and `pnpm --filter @reune/web build` pass.

**Status at the time: not yet passed end-to-end.** The dependency-resolution
blocker was fixed at the source, but the LSP still held the stuck channel and
reserved funding input. That state was subsequently reset (same identity/key/
funds) and the later attempt-5 run passed (see below).

### 2026-12-11 — clean LSP reset + UI readiness polling

- The attempt-3 pending channel kept replaying the rejected funding tx every
  ~63s. The LSP was stopped, `fiber/store`, `fiber/backups`, and `lsp/tenants`
  were moved aside, and it was restarted with the same
  `FIBER_SECRET_KEY_PASSWORD`. `fiber/sk` and `ckb/key` were preserved (SHA-256
  unchanged).
- Verified after restart: same pubkey `034dd8ae…3dd935e5`,
  `registered_tenants=0`, `active_tenants=0`, `channel_count=0`,
  `pending_channel_count=0`, `list_channels=[]`, balance **10,000 CKB**,
  `synced_to_graph=true`, 2 peers.
- Added a readiness poll to `apps/web/src/App.tsx`: `openChannel` returns before
  `ready`, so the UI now calls `listChannels()` every 2s, updates the displayed
  state, and stops on `ready`/`closed`/`failed` or after 3 minutes.
  `list_channels` is already in the API method allow-list.
- `pnpm -r typecheck` and `pnpm --filter @reune/web build` pass.
- **Required next action at the time:** the browser had to drop its stored tenant
  id before re-running. `setup({tenantId})` returns the cached tenant record
  without contacting the LSP, so a stale id would skip registration against the
  wiped registry. Clearing site data (or deleting `reune.tenant.*` from
  localStorage) forces a
  fresh registration.

### 2026-12-11 — live run attempt 4: funding fee under-paid after JoyID signing (fixed)

**Symptom**

- The clean re-run got further than any prior attempt: a new tenant
  `264b7293…` registered, the new channel `0x9cfa091c…` was created with funding
  outpoint `0x2b713b24…`, and JoyID signed (two `sign` confirmations). The UI
  polled to `AwaitingChannelReady`, but the channel never became usable.
- The LSP log showed the funding tx was **rejected** on every retry (~63s):
  ```
  PoolRejectedTransactionByMinFeeRate: the min fee rate is 1000 shannons/KW,
  requiring a transaction fee of at least 1179 shannons, but the fee provided is
  only 897
  ```
  As before, `AwaitingChannelReady` / `AwaitingTxSignatures` are **not** success
  states; the funding cell never committed on-chain.

**Root cause (measured)**

- The LSP sizes the funding fee from the **unsigned** transaction using
  `funding_fee_rate`. The fee is actually paid by the funding inputs' witnesses,
  which the wallet fills in after the tx is frozen. JoyID's lock witness is larger
  than the placeholder the LSP sized against, so the signed tx grows and the
  effective fee rate falls below 1000 shannons/KW.
- The rejected tx proves it: provided 897 shannons at 1000/KW ⇒ unsigned estimate
  **0.897 KW**; required 1179 shannons ⇒ signed size **1.179 KW** (~31% larger).
- This is JoyID-specific. The Node harness (V3/V4) signs with a secp256k1 key
  whose witness matches the LSP's estimate, so it passed at 1000/KW and could not
  reproduce this failure.

**Fix**

- `apps/web/src/lib/fundingWallet.ts` now submits `fundingFeeRate: 2000n` (2x the
  node minimum) for the funding tx. On the 0.897 KW estimate that is ~1794
  shannons, ~52% above the 1179 the signed tx needs. The extra cost is a few
  thousand shannons (≪ `maxFundingFee` = 1 CKB).
- `commitmentFeeRate` and `closeFeeRate` remain 1000/KW: they do not sign a
  JoyID-locked funding input.
- `pnpm -r typecheck` and `pnpm --filter @reune/web build` pass; Vite serves the
  updated adapter (`FUNDING_FEE_RATE = 2000n`).

**Second clean reset (epoch 1796955405)**

- Stopped the LSP (which was replaying the rejected tx), moved `fiber/store`,
  `fiber/backups`, and `lsp/tenants` aside, and restarted with the same
  `FIBER_SECRET_KEY_PASSWORD`. `fiber/sk` and `ckb/key` SHA-256 unchanged.
- Verified: same pubkey `034dd8ae…3dd935e5`, `registered_tenants=0`,
  `active_tenants=0`, `channel_count=0`, `pending_channel_count=0`,
  `list_channels=[]`, balance **10,000 CKB**, 2 peers.
- **Required next action at the time:** the browser had to drop tenant
  `264b7293…` (Forget tenant id / clear site data) so `getFundingTerms` was
  re-read with the new rate; otherwise the SDK would replay the stored opening's
  old 1000/KW terms. This was done and attempt 5 passed.

### 2026-12-11 — live run attempt 5: PASS (V2 + V5 funding path)

After the fee fix and the second clean reset, the browser run passed the funding
milestone.

**Browser result**

- Tenant `d9f95b86…` registered through the API proxy and JoyID connected.
- `openChannel` froze the funding tx, JoyID signed it, and the UI polled to
  **`ChannelReady` / `ready=true`** within ~6s.
- Channel `0x81f2ea6f…`; displayed local balance `4900 CKB` (5000 funded − 100
  reserved), remote usable `0`.

**Independent server-side verification**

- `node_info`: `channel_count=0x1`, `pending_channel_count=0`,
  `peers_count=0x2`, `synced_to_graph=true`.
- `list_channels`: state `ChannelReady`, `is_acceptor=true`, `enabled=true`,
  `failure_detail=null`, outpoint
  `0xe24d17ec4225494dff065d326db7f07bbe4ebb728fda1da150925e322de0f2f1:0`.
- `lsp_get_status`: `registered_tenants=0x2`, `active_tenants=0x1`.
  `lsp_list_tenants` shows the extra tenant `264b7293…` (attempt 4) was
  re-registered but is **cold with no channels**; the passing channel belongs to
  the active tenant `d9f95b86…`.
- CKB `get_transaction` for the funding outpoint: **`status=committed`**, block
  `0xfcede3bf41c9fd0f1186a9c88452d2d233922432924fc8b992c513490becdd28`.
  - 2 inputs, 3 outputs, **6 cell deps**.
  - Output 0: **5100 CKB** under Fiber FundingLock
    `0x6c67887f…5a6f016ab880a4bf…` (channel capacity).
  - Output 1: 4486.99845884 CKB back to the JoyID lock (change).
  - Output 2: 9899.99999434 CKB back to the LSP secp lock (change).
  - **Fee: 1794 shannons**, above the 1179-shannon minimum the signed tx needed.
- LSP log after the reset shows **no errors** (the previous low-fee retries were
  from the stopped process).

**What this proves**

The browser can complete the hosted-tenant + JoyID-signed funding path and reach
`ChannelReady` with an on-chain-committed funding transaction.

**What it does not prove**

Checkout/payment in the browser (still V4b Node only), `sub_key` credentials,
multi-input funding, reload-mid-open recovery, and hosting/HTTPS.
