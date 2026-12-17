# Reune VPS Deployment

Target: one Ubuntu 24.04 VPS (static public IPv4, Docker Engine + Compose) running
PostgreSQL, the Hosted LSP, the standalone merchant Fiber node, the merchant
worker, the API, the job worker, the issuer worker, and Caddy. The frontend is
deployed separately on Vercel.

## What runs where

| Service | Container | Public exposure |
|---|---|---|
| PostgreSQL | `postgres` | none (compose network only) |
| Hosted LSP (`fnn` v0.11.0-rc1) | `lsp` | P2P TCP `8228`; RPC `8227` on VPS loopback |
| Merchant Fiber node (`fnn` v0.11.0-rc1) | `merchant-node` | P2P TCP `8328`; RPC `8327` on VPS loopback |
| Merchant worker | `merchant-worker` | `8790` on VPS loopback |
| Reune API | `api` | HTTPS via Caddy (`API_DOMAIN`) |
| Payment/expiry job worker | `api-worker` | none |
| CKB ticket issuer | `issuer-worker` | none |
| HTTPS reverse proxy | `caddy` | TCP `80`, `443` |

## 1. VPS prerequisites

- Ubuntu 24.04, ideally 4 vCPU / 8 GB RAM / 75 GB disk.
- Docker Engine and the Compose plugin.
- Static public IPv4.
- Firewall / security group inbound:
  - `80/tcp`, `443/tcp` (Caddy / HTTPS)
  - `8228/tcp` (LSP Fiber P2P)
  - `8328/tcp` (merchant Fiber P2P)
- Do **not** open `8227`, `8327`, `8787`, `8790`, or `5432` publicly.
- `python3`, `curl`, `openssl` (present on Ubuntu).
- Optional on the VPS: `biscuit` CLI (`biscuit-cli 0.6.0-beta.2`) for generating
  the LSP Biscuit keypair and operator token. You can also generate them locally
  and copy the files.

DNS: point `API_DOMAIN` (e.g. `api.yourdomain.com`) with an A record at
`VPS_PUBLIC_IP` before starting Caddy, so it can obtain a TLS certificate.

## 2. Configure `.env`

```sh
cd deploy
cp .env.example .env
chmod 600 .env
$EDITOR .env
```

Fill in:

- `VPS_PUBLIC_IP` — static public IPv4. Rendered into both nodes'
  `announced_addrs` and used to connect the merchant node to the LSP.
- `API_DOMAIN` — API HTTPS hostname.
- `WEB_ORIGIN` — exact Vercel frontend origin (e.g. `https://reune.vercel.app`).
- `POSTGRES_PASSWORD` — URL-safe password (used in `DATABASE_URL`).
- `LSP_FIBER_KEY_PASSWORD`, `MERCHANT_FIBER_KEY_PASSWORD` — distinct strong
  passwords that encrypt each node's CKB key. Back them up: losing the password
  loses access to the node's CKB funds.
- `MERCHANT_API_SECRET` — `openssl rand -hex 32`.
- `CHECKIN_TOKEN` — random staff check-in bearer token.
- `OPERATOR_TOKEN` — leave empty; `setup.sh` generates it.
- `ISSUER_PRIVATE_KEY` — the 32-byte hex key whose lock hash matches the active
  ticket deployment's `issuerLockHash`
  (`packages/ticket-script/deployment/db-record.json`). Testnet only.
- `CHANNEL_CKB` — initial LSP → merchant public channel capacity (inbound
  liquidity for the merchant), default `50000`.

## 3. Prepare node CKB keys (two separate testnet wallets)

Each Fiber node needs a funded CKB testnet key file at `<data>/ckb/key`.
Use a **separate** wallet for each node; do not reuse keys.

Generate a wallet per node (locally or on the VPS):

```sh
ckb-cli account new
# fund the printed testnet address from the CKB testnet faucet
ckb-cli account export --lock-arg <LOCK_ARG> --extended-privkey-path ./exported-key
head -n 1 ./exported-key > ./node-key
rm ./exported-key
```

Place the raw private key line in:

- `deploy/data/lsp/ckb/key` — Hosted LSP wallet. Needs enough on-chain CKB for
  the merchant channel (`CHANNEL_CKB`), plus 100 CKB reserved per attendee
  tenant channel (`remoteFundingAmount`). Testnet only.
- `deploy/data/merchant/ckb/key` — merchant node wallet (small fee buffer).

```sh
chmod 600 deploy/data/lsp/ckb/key deploy/data/merchant/ckb/key
```

Fiber encrypts each key on first boot using the corresponding
`*_FIBER_KEY_PASSWORD`.

## 4. Generate Biscuit keys / operator token and render configs

```sh
cd deploy
./scripts/setup.sh
```

This script:

- generates `config/lsp/biscuit-private-key`,
  `config/lsp/biscuit-public-key`, and `config/lsp/operator-token` if missing
  (requires `biscuit` CLI), and writes the operator token into `.env` when
  `OPERATOR_TOKEN` is empty;
- renders `config/lsp/config.yml` and `config/merchant/config.yml` from
  `config/*/config.yml.template`, substituting `VPS_PUBLIC_IP`,
  `BISCUIT_PUBLIC_KEY`, and `CKB_RPC_URL`;
- verifies both `data/*/ckb/key` files exist.

If `biscuit` is not installed on the VPS, generate locally and copy into
`deploy/config/lsp/`:

```sh
biscuit keypair
# save the `Private key: ed25519-private/...` value (without the label) to biscuit-private-key
# save the `Public key: ed25519/...` value (without the label) to biscuit-public-key
biscuit generate --private-key "$(cat biscuit-private-key)" operator.bc > operator-token
# operator.bc must contain:
#   read("lsp"); write("lsp"); read("node");
#   read("channels"); write("channels"); read("peers"); write("peers");
```

Then re-run `./scripts/setup.sh` (it will use the existing files and fill
`OPERATOR_TOKEN` in `.env`).

Generated configs and keys are gitignored — never commit them.

## 5. Build images and initialize the database

From `deploy/`:

```sh
docker compose build
docker compose up -d postgres
docker compose run --rm --no-deps api pnpm --filter @reune/api db:migrate
docker compose run --rm --no-deps api pnpm --filter @reune/api db:seed-demo
docker compose run --rm --no-deps api pnpm --filter @reune/api db:record-deployment
docker compose up -d
```

Notes:

- `docker compose build` compiles `fnn` v0.11.0-rc1 from the pinned upstream tag
  once (shared by `lsp` and `merchant-node`) and builds the shared Node app
  image for `api`, `api-worker`, `issuer-worker`, and `merchant-worker`. The
  first Fiber build is slow and CPU/RAM heavy; give it time.
- `db:record-deployment` records the already-deployed CKB testnet ticket script
  deployment (`packages/ticket-script/deployment/db-record.json`). Without it
  the issuer worker refuses to start.
- `db:seed-demo` seeds the demo catalog used by the live checkout mappings.

Watch startup:

```sh
docker compose ps
docker compose logs -f lsp merchant-node api merchant-worker api-worker issuer-worker
```

## 6. Bootstrap the Fiber topology

After both nodes are running (and both wallets are funded):

```sh
./scripts/bootstrap-fiber.sh
```

It will:

1. wait for the LSP and merchant node RPC endpoints;
2. connect the merchant node to the LSP public P2P address
   (`/ip4/<VPS_PUBLIC_IP>/tcp/8228` using the LSP pubkey);
3. check whether a ready public LSP → merchant channel already provides at
   least `CHANNEL_CKB` of merchant inbound `remote_balance`;
4. if not, call `open_channel` from the LSP trampoline node to the merchant node
   with `public: true`, then wait for `ChannelReady`;
5. print the LSP public node id for the Vercel env var.

Verify everything:

```sh
./scripts/check-health.sh
```

Expected: API `{ ok: true }`, merchant worker `ok: true` with a ready channel
and positive `remoteBalance`, LSP status showing `public_node_id`.

If `open_channel` fails, the LSP wallet likely needs more on-chain testnet CKB
(`CHANNEL_CKB` plus fees).

## 7. Configure Vercel

In the Vercel project (monorepo root `.`):

- Install: `pnpm install --frozen-lockfile`
- Build: `pnpm --filter @reune/web build`
- Output: `apps/web/dist`
- Node 24
- SPA rewrite is in the root `vercel.json`.

Environment variables (Vite bakes these at build time — redeploy after changes):

```env
VITE_API_BASE_URL=https://<API_DOMAIN>
VITE_LSP_NODE_PUBKEY=<LSP public node id from bootstrap, no 0x>
VITE_CKB_RPC_URL=https://testnet.ckb.dev/rpc
VITE_CHANNEL_CKB=5000
VITE_LSP_REMOTE_FUNDING_CKB=100
VITE_MAX_PAYMENT_FEE_CKB=1
```

`VITE_LSP_REMOTE_FUNDING_CKB` must stay `100` for the default LSP reserve
configuration (`MIN_OCCUPIED_CAPACITY 99 + DEFAULT_MIN_SHUTDOWN_FEE 1`).

`WEB_ORIGIN` on the VPS must match the exact Vercel origin; restart `api` after
changing it:

```sh
docker compose up -d api caddy
```

## 8. Smoke test

1. Open the Vercel app and select a mapped paid event/ticket type.
2. Connect a faucet-funded JoyID testnet wallet; complete hosted tenant
   registration and channel open.
3. Pay the Fiber invoice and wait for the merchant `Paid` verification.
4. Confirm the ticket moves from `PENDING_ISSUANCE` to `ISSUED` (issuer worker
   must have `ISSUER_ENABLE_BROADCAST=true` and a funded issuer wallet).
5. Test staff check-in with `CHECKIN_TOKEN`.

## Operations and safety

- **Single writer:** run exactly one `lsp` and one `merchant-node` container per
  data directory/keys. Never scale these services or copy a running data dir.
- **Backups:** back up `deploy/data/lsp`, `deploy/data/merchant`,
  `deploy/config/lsp`, `deploy/.env`, and PostgreSQL
  (`docker compose exec -T postgres pg_dump -U <user> <db> > backup.sql`).
  Without the data dirs and key passwords, node channels/funds are lost.
- **Approve an organizer wallet** (after they share their CKB testnet address; the
  lock hash is derived automatically):
  ```sh
  docker compose run --rm --no-deps api \
    pnpm --filter @reune/api db:approve-organizer --address <ckt1...> --label "Organizer name"
  ```
  Add `--revoke` to remove an organizer from the allowlist.
- **Logs:** `docker compose logs -f <service>`.
- **LSP wallet balance:** each tenant channel reserves 100 CKB from the LSP
  wallet; top up the LSP wallet for more testers.
- **Merchant liquidity:** `GET http://127.0.0.1:8790/health` reports
  `channelReady` and `remoteBalance`. Open another LSP → merchant channel if it
  drops below your ticket price.
- **Manual RPC checks:**
  ```sh
  ./scripts/fiber-rpc.sh lsp lsp_get_status '[]'
  ./scripts/fiber-rpc.sh lsp list_channels '[{}]'
  ./scripts/fiber-rpc.sh merchant node_info '[]'
  ./scripts/fiber-rpc.sh merchant list_channels '[{}]'
  ```
- **Testnet only:** all keys here are disposable testnet keys. Do not reuse on
  mainnet.

## Firewall and security checklist

- Public: `80/tcp`, `443/tcp`, `8228/tcp`, `8328/tcp` only.
- Loopback-only host ports: `8227/tcp` (LSP RPC, Biscuit-auth), `8327/tcp`
  (merchant RPC), `8787/tcp` (API), `8790/tcp` (merchant worker).
- Database has no published port.
- The issuer key is passed only to `issuer-worker`, not the API or merchant
  containers.
- Keep `deploy/.env`, key files, node data dirs, and `config/lsp/biscuit-*`
  out of git; `.gitignore`/`.dockerignore` already exclude them.
- This is still a hackathon MVP: API auth/rate-limiting hardening is not yet
  implemented; share the URL with testers only for short demo windows.
