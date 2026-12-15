# Local Hosted LSP Runbook

> Scope: run the Hosted LSP on one development machine, register one hosted
> tenant from the browser, open a channel, and verify the spike page. This does
> **not** start the merchant node or issue tickets yet.

## 1. Prerequisites

- Rust 1.95+ and Cargo (for building Fiber `v0.11.0-rc1`).
- `ckb-cli` and `biscuit-cli 0.6.0-beta.2`.
- A CKB **testnet** RPC endpoint (public or local). Fiber requires CKB
  `v0.209.0+`.
- A funded CKB testnet wallet for the LSP node.
- Node 24 for the Reune web/API packages (Node 20 currently typechecks/builds but
  the SDK requests 24).
- PostgreSQL if you want the checkout/ticket routes; not required for the LSP
  spike page.

## 2. Build Fiber

The repository validates against `v0.11.0-rc1`. Build that tag rather than using
a newer `latest` image:

```sh
git clone https://github.com/nervosnetwork/fiber.git
cd fiber
git checkout v0.11.0-rc1
cargo build --release
```

The binary is `target/release/fnn`.

## 3. Create the LSP directory and wallet

```sh
mkdir -p ~/reune-lsp/ckb
cp config/testnet/config.yml ~/reune-lsp/config.yml
```

Create/import the LSP wallet key. Fiber expects the raw private key in
`<base>/ckb/key`:

```sh
ckb-cli account new
# fund the printed testnet address from the CKB testnet faucet
ckb-cli account export --lock-arg <LOCK_ARG> --extended-privkey-path ./ckb/exported-key
head -n 1 ./ckb/exported-key > ./ckb/key
rm ./ckb/exported-key
chmod 600 ./ckb/key
```

## 4. Generate Biscuit keys and the operator token

```sh
cd ~/reune-lsp
biscuit keypair
```

Save the private key in a protected file:

```sh
# ed25519-private/...
printf '%s\n' '<PRIVATE_KEY>' > ./biscuit-private-key
chmod 600 ./biscuit-private-key
```

Create an operator permission file. Keep it least-privilege; `write("lsp")` is
required for tenant registration, `read("lsp")` for status:

```sh
cat > ./operator.bc <<'EOF'
read("lsp");
write("lsp");
read("node");
read("channels");
write("channels");
read("peers");
write("peers");
EOF
```

Generate the operator token:

```sh
biscuit generate \
  --private-key "$(cat ./biscuit-private-key)" \
  ./operator.bc
```

Put the output in `apps/api/.env` as `OPERATOR_TOKEN`. Never commit it.

## 5. Configure the LSP

Edit `~/reune-lsp/config.yml`:

```yaml
services:
  - fiber
  - rpc
  - ckb
  - lsp

fiber:
  listening_addr: "/ip4/127.0.0.1/tcp/8228"
  announce_listening_addr: false
  chain: testnet

rpc:
  listening_addr: "127.0.0.1:8227"
  biscuit_public_key: "ed25519/<PUBLIC_KEY>"
  biscuit_private_key_path: "/Users/<you>/reune-lsp/biscuit-private-key"

lsp:
  token_ttl_secs: 2592000
  max_active_tenants: 16
  max_buffer_duration_ms: 604800000

ckb:
  rpc_url: "https://testnet.ckbapp.dev/"
```

For local-only testing, binding P2P to loopback is fine: the merchant node will
connect outbound later, and the LSP can reach public bootnodes outbound. Do not
set `announced_addrs` until you have a public IP/port.

## 6. Start and verify

```sh
cd ~/reune-lsp
FIBER_SECRET_KEY_PASSWORD='<strong-password>' RUST_LOG=info \
  /path/to/fiber/target/release/fnn -c config.yml -d .
```

Verify the operator RPC:

```sh
curl -s http://127.0.0.1:8227 \
  -H 'content-type: application/json' \
  -H "authorization: Bearer $OPERATOR_TOKEN" \
  -d '{"jsonrpc":"2.0","id":1,"method":"lsp_get_status","params":[]}'
```

Expected: `public_node_id`, `registered_tenants`, `active_tenants`.

## 7. Configure Reune

`apps/api/.env`:

```env
LSP_RPC_URL=http://127.0.0.1:8227
OPERATOR_TOKEN=<operator token>
WEB_ORIGIN=http://localhost:5173
# Optional for the spike; required for checkout/tickets:
DATABASE_URL=postgres://admin@127.0.0.1:5432/reune
```

`apps/web/.env`:

```env
VITE_LSP_NODE_PUBKEY=<public_node_id from lsp_get_status, without 0x>
VITE_CKB_RPC_URL=https://testnet.ckb.dev/rpc
VITE_CHANNEL_CKB=5000
VITE_LSP_REMOTE_FUNDING_CKB=100
```

Start:

```sh
pnpm --filter @reune/api dev
pnpm --filter @reune/web dev
```

Open `http://localhost:5173/lsp.html` (dev-only spike page; the product UI stays
at `/`).

## 8. Spike checkpoints

1. **Connect JoyID** with a funded testnet wallet.
2. **Register tenant** — the API forwards the proof to the LSP with the operator
   token.
3. **Open channel** — JoyID signs the frozen funding transaction; wait for
   `ready=true` and a committed funding tx.
4. **Pay invoice** — paste a Fiber invoice from a merchant node or another
   tenant; the page polls `get_payment` until success.

If step 2 fails with `registration_failed`, check `LSP_RPC_URL`, the operator
token permissions, and the LSP logs. If step 3 fails, check CKB balance, the
JoyID cell deps, and the funding fee.

## 9. Live checkout wiring (paid events)

The product UI keeps its local demo catalog, but paid ticket types listed in
`apps/web/src/product/lib/liveCatalog.ts` are wired to the real API/Fiber flow.
Free tickets and unlisted demo rows still use the local claim path.

1. Seed the backend demo catalog (matches the frontend ids with deterministic
   UUIDs):

   ```sh
   pnpm --filter @reune/api db:seed-demo
   ```

2. Start the merchant worker and merchant Fiber node (see the merchant README
   and `.env.example`), and give the merchant inbound liquidity. The API only
   registers `/api/orders*` and `/api/payments*` when both `MERCHANT_WORKER_URL`
   and `MERCHANT_API_SECRET` are configured.

3. Set the API env:

   ```env
   DATABASE_URL=postgres://admin@127.0.0.1:5432/reune
   MERCHANT_WORKER_URL=http://127.0.0.1:8790
   MERCHANT_API_SECRET=<shared secret>
   CHECKIN_TOKEN=<staff check-in token>
   ISSUER_PRIVATE_KEY=<funded issuer key>
   ISSUER_ENABLE_BROADCAST=true
   ```

4. Start the API, web and issuer worker:

   ```sh
   pnpm --filter @reune/api dev
   pnpm --filter @reune/api worker
   pnpm --filter @reune/api worker:issuer
   pnpm --filter @reune/web dev
   ```

5. Open a paid event (for example `/events/neon-frequencies`), choose a paid
   ticket and continue to checkout. On the payment page:

   - Connect CKB wallet runs JoyID connect + hosted-tenant setup + channel open.
   - Pay signs the checkout intent, creates the backend order/invoice, pays the
     Fiber invoice from the hosted channel, polls the API refresh endpoint until
     the merchant reports `Paid`, and records the ticket in the wallet.
   - Issuance is async: if the ticket is still `PENDING_ISSUANCE`, the pass shows
     "Issuing on CKB" until the issuer worker broadcasts and confirms it.

The product UI and the `/lsp.html` spike share the same tenant localStorage key
and BrowserStorage, so an attendee tenant/channel created on the spike page is
reused by the product payment page.

## 10. Troubleshooting (local)

- **`checkout_not_configured`** — the API needs `DATABASE_URL`,
  `MERCHANT_WORKER_URL` (default `http://127.0.0.1:8790`) and
  `MERCHANT_API_SECRET` matching the merchant worker, then a restart.
- **`Invoice address is not a Fibt invoice`** — fixed in the merchant worker:
  testnet invoices use HRP `fibt` followed by data, not the literal `fibt1`.
- **`invalid signing content: commitment validation: TLC removed without a
  locally authorized resolution`** — the LSP tried to cancel a TLC because the
  merchant was unreachable. A **private** LSP→merchant channel is not used by
  the public router without a hop hint; open a **public** channel from the LSP
  trampoline node to the merchant node (or include a hop hint). The tenant
  channel that rejected the cancel signature can remain stuck; use a fresh
  tenant/channel (clear site data for the origin) for the next test.
- **Health shows a different RPC URL than expected** — check the merchant
  worker `.env`; the worker reports `MERCHANT_FIBER_RPC_URL` in `/health`.

## 11. What comes next

- Run the merchant Fiber node on separate ports/keys and configure the merchant
  worker.
- Give the merchant inbound liquidity (LSP opens/contributes to a channel).
- Confirm the issuer worker has a funded key and `ISSUER_ENABLE_BROADCAST=true`.
- Test the product UI end to end on testnet: paid event → JoyID → channel →
  Fiber payment → merchant `Paid` → ticket issuance.
