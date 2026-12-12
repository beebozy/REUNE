# JoyID Funding Spike (in-repo)

> Status: **PASSED (funding path).** A browser run registered a hosted tenant and
> opened a channel by signing the funding transaction with JoyID (popup) via CCC;
> the channel reached `ChannelReady` and the funding tx committed on testnet. This
> is still a funding spike, **not** a checkout flow. Three bugs were found and
> fixed along the way (secp funding dep allow-list; stale JoyID type-ID cell deps;
> funding-tx fee under-payment after JoyID witness growth). See §6 for the verified
> run and §7 for what remains unproven.

## 1. Objective

Prove that a **browser** can:

1. Register a Hosted LSP tenant without exposing the operator Biscuit token.
2. Obtain a **frozen** funding transaction from the LSP.
3. Authorize that transaction with **JoyID** (CKB signing) using **CCC**.
4. Have the LSP accept the signed witnesses and reach `ChannelReady`.

This is a funding-path spike, not a checkout flow. The merchant/payment leg was
already proven in Node (see `fiber-validation-plan.md`, V4b); this spike moves
the wallet signing into the browser.

## 2. Decision: popup via CCC (redirect deferred)

The milestone was originally described as a "JoyID redirect bridge". Investigation
found that CCC's official JoyID CKB signer (`ccc.JoyId.CkbSigner`, in
`@ckb-ccc/ccc@1.3.8`) uses a **popup**, and signs with `signOnlyTransaction` — the
same CCC witness-signing path already validated with a private-key signer in V3.

The redirect variant is **not** implemented by CCC. It would require hand-rolling
WebAuthn witness reconstruction (`calculateChallenge`, DER normalization,
`buildSignedTx`, post-redirect state restoration). That is real work and was not
verified end-to-end.

**Decision (approved 2026-12-09):** implement the popup path now. Keep redirect as
an explicit future fallback for mobile, where popups are unreliable. Mobile is
future scope, so this does not block the web MVP.

## 3. Architecture

```
Browser (Vite/React)                         Reune API (Fastify, 8787)
┌──────────────────────────────┐   /api/*   ┌──────────────────────────────┐
│ App.tsx                      │ ─────────► │ /api/tenants/register        │
│  JoyID CkbSigner (popup)     │  (dev      │   + operator token → LSP     │
│  FundingWallet adapter       │   proxy)   │ /api/lsp                     │
│  SDK fiberlsp + storage      │            │   method allow-list → LSP    │
└──────────────┬───────────────┘            └──────────────┬───────────────┘
               │                                            │
               │ CKB JSON-RPC (CORS: *)                     │ Bearer tenant token
               ▼                                            ▼
      testnet.ckb.dev/rpc                          Hosted LSP RPC (8227)
               ▲
               │ popup
        testnet.joyid.dev
```

Two reasons the proxy is mandatory, both observed:

- The LSP RPC sends **no CORS headers** and answers `OPTIONS` with `405`, so a
  browser cannot call it directly.
- Only a server holding the operator Biscuit token may call
  `lsp_register_tenant`. That token must never reach the browser.

The Vite dev server proxies same-origin `/api/*` to `http://127.0.0.1:8787`, so
the browser never needs CORS in development. The SDK still needs an absolute
HTTP(S) URL, so `config.ts` qualifies `/api/lsp` with `window.location.origin`.

## 4. What is in the repo

| Path | Purpose |
|---|---|
| `apps/api/src/server.ts` | Fastify registration endpoint + method-allow-listed `/api/lsp` JSON-RPC proxy. Holds `OPERATOR_TOKEN` server-side. |
| `apps/api/.env.example` | Server-side config template. |
| `apps/web/src/App.tsx` | Three-step spike UI: connect JoyID → register/restore tenant → open channel. |
| `apps/web/src/lib/ccc.ts` | `ccc.ClientPublicTestnet` + `ccc.JoyId.CkbSigner` (popup). |
| `apps/web/src/lib/fundingWallet.ts` | Adapts the CCC signer to the SDK's `FundingWallet` contract. |
| `apps/web/src/lib/chainProvider.ts` | Trusted CKB JSON-RPC `ChainProvider` (independent of the LSP). |
| `apps/web/src/lib/registration.ts` | Posts the SDK-built proof to the API. |
| `apps/web/src/lib/fiber.ts` | Assembles `fiberlsp` with storage, chain provider, and confirm callback. |
| `apps/web/src/lib/config.ts` | Env + Fibt `NetworkConfig`. |
| `apps/web/vite.config.ts` | SDK WASM handling, `node:fs/promises` stub, `/api` dev proxy. |
| `apps/web/src/stubs/node-fs-promises.ts` | Browser stub for the SDK's Node-only branch. |
| `apps/web/.env.example` | Browser config template. |

### How the pieces fit

- **`getFundingTerms`** asks the connected signer for its address, uses that lock
  as `fundingLockScript`, and supplies the **JoyID known-script cell deps** (not
  secp256k1). `remoteFundingAmount` is `100 CKB` because the LSP auto-contributes
  and fully reserves `MIN_OCCUPIED_CAPACITY (99) + DEFAULT_MIN_SHUTDOWN_FEE (1)`.
- **`verifyFunding`** checks `outputs[0].capacity === fundingAmount +
  remoteFundingAmount` and approves every input in order. This is an early guard
  only; the SDK independently re-verifies against trusted chain data.
- **`signFundingTransaction`** rebuilds a CCC transaction, completes input extra
  info, opens the JoyID popup via `signOnlyTransaction`, and returns only the new
  witnesses. The SDK's `sameRaw` check rejects any raw-body mutation.
- The SDK persists tenant/openings/payments in `BrowserStorage` (IndexedDB,
  passphrase-encrypted). A page reload can resume an interrupted opening.

## 5. Run it (manual browser test)

Prerequisites:

- Node **24** (`nvm use 24`), pnpm 10.x.
- A running Hosted LSP (`v0.11.0-rc1`) with RPC reachable by the API.
- A JoyID **testnet** wallet funded from the CKB testnet faucet, with enough CKB
  for the channel plus fees (default channel `5000 CKB`; usable local balance is
  `5000 − 100 = 4900 CKB`).

```sh
nvm use 24
cd /Users/admin/hackathon/Reune
pnpm install
```

API env (`apps/api/.env`):

```sh
cp apps/api/.env.example apps/api/.env
# set OPERATOR_TOKEN (operator Biscuit token for lsp_register_tenant)
# set LSP_RPC_URL (default http://127.0.0.1:8227)
# set WEB_ORIGIN to the web origin (default http://localhost:5173)
```

Web env (`apps/web/.env`):

```sh
cp apps/web/.env.example apps/web/.env
# set VITE_LSP_NODE_PUBKEY = LSP public node id WITHOUT 0x
# leave VITE_API_BASE_URL empty to use the Vite same-origin proxy
```

Start (two terminals):

```sh
pnpm --filter @reune/api dev     # Fastify on 127.0.0.1:8787
pnpm --filter @reune/web dev     # Vite on localhost:5173
```

> If port 5173 is already in use, run
> `pnpm --filter @reune/web dev -- --port 5180 --strictPort` and set
> `WEB_ORIGIN=http://localhost:5180` in `apps/api/.env`.

Then in the browser at `http://localhost:5173`:

1. **Connect JoyID** — a popup authorizes the app; the wallet address and balance
   appear.
2. **Register / restore tenant** — the SDK builds the registration proof; the API
   forwards it to the LSP with the operator token. A tenant id appears.
3. **Open channel** — the LSP freezes the funding tx; a second JoyID popup signs
   it; the channel should reach `ChannelReady` with local balance ≈
   `channel − 100 CKB`.

Pass criteria: channel reaches `ready`, and the funding transaction commits
on-chain.

**Performed and passed 2026-12-11** (see §6). Do not generalize this beyond the
funding path; the checkout flow is separate.

## 6. Verified so far

All checks run locally with Node 24.24.0 and pnpm 10.34.4.

| Check | Result |
|---|---|
| `pnpm -r typecheck` (api + web) | Pass |
| `pnpm --filter @reune/web build` | Pass; emits `fiber_lsp_sdk_wasm_bg-*.wasm` |
| API smoke: `/api/health` | `200 {"ok":true}` |
| API smoke: invalid registration payload | `400 {"error":"invalid_params"}` |
| API smoke: `/api/lsp` allow-listed method, no token | `401 {"error":"missing_tenant_token"}` |
| API smoke: `/api/lsp` disallowed `lsp_register_tenant` | `400 {"error":"method_not_allowed"}` |
| API smoke: allow-listed + fake token | Forwarded upstream (`200` from LSP, `-32999 Unauthorized`) |
| Vite dev: SDK resolves, `wasm.js` stubbed + WASM served | Pass (`application/wasm`) |
| Vite dev: same-origin `/api/health` via proxy | `200 {"ok":true}` |
| Vite dev: same-origin `/api/lsp` via proxy, no token | `401` |
| CCC runtime surface | `ccc.JoyId.CkbSigner`, `ClientPublicTestnet`, `KnownScript.JoyId` present |
| JoyID known-script lookup | Returns 5 cell deps for `JoyId` |
| Live flow (attempt 2) | JoyID connect + tenant registration on the fresh LSP passed; open rejected at SDK verification (`Unapproved funding dependency`, fixed) |
| Live flow (attempt 3) | JoyID signing completed; LSP rejected the funding tx (`Resolve failed Unknown(OutPoint(…))`) because of stale JoyID type-ID dep outpoints (fixed) |
| JoyID dep resolution | `client.getCellDeps(known.cellDeps)` rewrites the 2 stale type-ID outpoints to live cells (`0x862537e6…:0`, `0x05836e21…:2`); confirmed via `get_live_cell` |
| Live flow (attempt 4) | All deps resolved; JoyID signed the funding tx, but CKB rejected it: `min fee rate 1000 shannons/KW, requiring ≥1179 shannons, fee provided 897` (fixed) |
| **Live flow (attempt 5)** | **PASS.** Tenant `d9f95b86…` registered; channel `0x81f2ea6f…` reached `ChannelReady` (`ready=true`); funding tx `0xe24d17ec…` committed on-chain (block `0xfcede3bf…`), fee 1794 shannons, 6 cell deps |

### Funding-dependency allow-list (fixed)

The first live open attempts failed at SDK verification with **"Unapproved
funding dependency"**. Root cause: the hosted LSP funds its `remoteFundingAmount`
(100 CKB) from its **own on-chain input**, which is locked by its
secp256k1-blake160 wallet. The frozen funding tx therefore carries **6** cell
deps — the 5 JoyID deps supplied via
`FundingTerms.fundingLockScriptCellDeps` **plus** the secp256k1-blake160 dep
group. The SDK only approves deps in
`network.fundingCellDeps ∪ terms.fundingLockScriptCellDeps`, and
`FIBT_NETWORK.fundingCellDeps` was empty, so the node's own input dep was
rejected.

Fix: `FIBT_NETWORK.fundingCellDeps` now contains CKB testnet's
secp256k1-blake160 dep group (`0xf8de3bb4…ee5d37:0x0`, `dep_group`). Verified
headlessly against a real JoyID funding lock: the built tx has 6 cell deps and
`unapproved: []` after the fix. Typecheck and production build pass.

**Caveat:** this assumes the LSP's funding lock is secp256k1-blake160 (true for
this deployment). Revisit if the LSP is reconfigured with a different lock.

### Stale JoyID type-ID cell deps (fixed)

Attempt 3 got all the way through JoyID witness signing, but the LSP rejected the
funding tx with
`TransactionFailedToResolve: Resolve failed Unknown(OutPoint(0x4a596d31…))`.

Root cause: CCC's JoyID known-script entry includes cell deps that are **type-ID
cells**, and the live JoyID lock code cell has moved since the configured
outpoints were recorded. The configured `0x4a596d31…:0` (JoyID lock) and
`:1` (aux) now return `get_live_cell` → `unknown`. CCC normally resolves a dep
with a `type` on-chain before use; our adapter mapped `info.cellDep` directly and
dropped the `type`, so the LSP submitted the spent outpoints verbatim.

Fix: `getFundingTerms` now uses
`await client.getCellDeps(known.cellDeps)` and maps the **resolved** deps into
`fundingLockScriptCellDeps`. Verified against live testnet: the two stale
outpoints resolve to live cells `0x862537e6…:0` and `0x05836e21…:2`. Typecheck
and production build pass. (This fix was superseded by the passing run in §6.)

### Funding tx under-pays the minimum fee after JoyID signing (fixed)

Attempt 4 passed both dependency checks and completed JoyID signing, but the LSP
could not submit the funding tx:

```
PoolRejectedTransactionByMinFeeRate: the min fee rate is 1000 shannons/KW,
requiring a transaction fee of at least 1179 shannons, but the fee provided is
only 897
```

Root cause: the LSP computes the funding fee from the **unsigned** tx it freezes,
using `funding_fee_rate`. The fee is paid by the funding inputs' witnesses, which
the wallet fills in afterward. JoyID's lock witness is larger than the placeholder
the LSP sized against, so the signed tx grows past the estimate and the effective
fee rate drops below the node minimum.

Measured: the unsigned estimate was **0.897 KW** (897 shannons at 1000/KW), while
the signed tx was **1.179 KW** (1179 shannons required) — ~31% larger. The Node
harness did not hit this because it signs with a **secp256k1** key whose witness
matches the LSP's estimate; this is specific to the larger JoyID witness.

Fix: `getFundingTerms` now submits `fundingFeeRate: 2000n` (2x the minimum). That
yields ~1794 shannons on the 0.897 KW estimate, ~52% above the 1179 shannons the
signed tx requires. The over-payment is a few thousand shannons, far below
`maxFundingFee` (1 CKB). `commitmentFeeRate`/`closeFeeRate` stay at 1000/KW
because they do not sign a JoyID-locked funding input.

### Live run attempt 5 — PASS (2026-12-11)

After the fee fix and a clean LSP reset, the browser run passed end-to-end for the
funding path:

- Tenant `d9f95b86…` registered through the API proxy; JoyID connected and signed
  the frozen funding transaction.
- Channel `0x81f2ea6f…` reached **`ChannelReady`** with `ready=true`,
  `pending_channel_count=0`, `failure_detail=null`.
- Funding outpoint `0xe24d17ec…:0`; `get_transaction` on `testnet.ckb.dev` returns
  `status=committed` (block `0xfcede3bf…`).
- The committed tx has 2 inputs, 3 outputs, the 5100 CKB channel output under the
  Fiber FundingLock, and **6 cell deps** (confirms the funding-dep fix).
- Fee paid: **1794 shannons** (the 2000/KW rate applied to the 0.897 KW estimate),
  above the 1179-shannon minimum the signed 1.179 KW tx required.
- Local channel balance `4900 CKB` (5000 funded − 100 reserved), remote usable
  `0`; the LSP shows the channel as `is_acceptor=true`, `enabled=true`.

This proves the browser → hosted-tenant → JoyID-signed funding → `ChannelReady`
path. It does **not** prove the checkout/payment leg in the browser (still only
the Node harness), `sub_key` JoyID credentials, multi-input funding, or
reload-mid-open recovery.

## 7. Not proven yet (do not assume)

- **Real JoyID popup end-to-end.** Proven for a **main-key** JoyID credential on
  the funding path (attempt 5). Sub-key and other credential types remain
  unverified.
- **`sub_key` credentials.** CCC's JoyID `signOnlyTransaction` uses
  `prepareSighashAllWitness(script, 0, client)` and does not handle COTA subkey
  unlock. Main-key JoyID works; sub-key behavior is unverified. Capture the
  credential `keyType` during any future test.
- **Multi-input funding.** Only the simplest coin-selection case is exercised by
  the adapter's structural checks; confirm with a wallet that has fragmented UTXOs.
- **Restart recovery inside the browser.** `BrowserStorage` persists, but a reload
  mid-open has not been tested.
- **Payment/merchant leg in the browser.** Only proven in the Node harness.
- **Hosting/HTTPS.** JoyID popups need a secure context; `localhost` is allowed,
  a public deployment needs TLS and a real origin.
- **Production readiness.** The API has no user auth, rate limiting, audit log,
  or hardened CORS.

## 8. Risks and security notes

- **Operator token**: only in `apps/api/.env` (git-ignored). Never send it to the
  browser. The registration endpoint is privileged: anyone who can reach it can
  register tenants using the operator token. Add authentication and rate limiting
  before any public exposure.
- **Tenant token**: a bearer secret stored client-side by `BrowserStorage`.
  `localStorage` only holds the tenant id; the credential lives in encrypted
  IndexedDB. Clearing site data wipes it.
- **`onConfirm` auto-approves** SDK confirmations in the spike. Product code must
  prompt the user before opening a channel or paying.
- **`/api/lsp` allow-list**: only the 12 methods the SDK needs; `lsp_register_tenant`
  and admin methods are denied. The proxy forwards the tenant token, never the
  operator token.
- **No PII** is collected or put on-chain.
- **Failure cleanup**: a failed pre-submit opening can reserve funding inputs in
  the node's coin selector; retries may fail until orphan channels are abandoned.
- **Popup blockers** can break the flow; tell users to allow popups for the origin.
- **Testnet only.** Disposable keys and faucet funds; never reuse beyond the
  hackathon.

## 9. Next steps

1. ~~Run the manual browser test; record the result.~~ **Done 2026-12-11**
   (attempt 5, §6): `ChannelReady`, funding tx committed on-chain.
2. Implement the **in-browser payment leg** (tenant pays a merchant invoice) and
   verify the same JoyID/tenant path can settle a payment, not just open a channel.
3. Implement the persistent PostgreSQL `Storage` (V7) and test restart recovery.
4. Build the merchant settlement worker (V6).
5. Start the ticket-script devnet spike (V10).
