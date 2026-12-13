# apps/

Two-package workspace for the JoyID funding spike:

- `apps/api` — Fastify service. Holds the LSP operator token and proxies the
  browser's LSP JSON-RPC calls (the LSP has no CORS).
- `apps/web` — Vite + React spike. Wires CCC's JoyID popup signer into the
  `fiber-lsp-sdk` `FundingWallet` contract to open a hosted Fiber channel.

Full context, verification status, and risks:
[`docs/implementation/joyid-funding-spike.md`](../docs/implementation/joyid-funding-spike.md).

## Prerequisites

- Node **24** (`nvm use 24`) — the SDK requires it.
- pnpm 10.x.
- PostgreSQL 15+ for the database foundation (`DATABASE_URL`).
- A running Hosted LSP (`v0.11.0-rc1`) with RPC reachable by the API.
- A JoyID **testnet** wallet funded from the CKB testnet faucet.

## Setup

```sh
pnpm install

cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env
```

Fill in:

- `apps/api/.env`: `OPERATOR_TOKEN` (operator Biscuit token), `LSP_RPC_URL`,
  `WEB_ORIGIN`, `DATABASE_URL`, and keep `UDT_ENABLED=false`.
- `apps/web/.env`: `VITE_LSP_NODE_PUBKEY` (LSP public node id, no `0x`). Leave
  `VITE_API_BASE_URL` empty to use the same-origin dev proxy.

Never commit `.env` files.

## Database

Create a local database and apply the committed forward-only migrations:

```sh
createdb reune
DATABASE_URL=postgres://localhost:5432/reune pnpm --filter @reune/api db:migrate
DATABASE_URL=postgres://localhost:5432/reune pnpm --filter @reune/api db:seed
```

`db:seed` registers the native CKB asset for `devnet` and `testnet`. It does not
seed or enable any UDT. UDT rows are modeled in the schema but stay unavailable
unless `UDT_ENABLED=true` and an operator has registered an active asset with its
exact type script.

Schema changes are generated, reviewed as SQL, and committed:

```sh
pnpm --filter @reune/api db:generate
```

`GET /api/assets?network=testnet` returns the enabled assets. With the default
configuration this is CKB only. If `DATABASE_URL` is unset the endpoint returns
`503 database_not_configured`; the rest of the proxy still starts.

## Run

```sh
# terminal 1 — API on 127.0.0.1:8787
pnpm --filter @reune/api dev

# terminal 2 — web on localhost:5173
pnpm --filter @reune/web dev
```

If port 5173 is busy, run the web app on another port and update `WEB_ORIGIN`:

```sh
pnpm --filter @reune/web dev -- --port 5180 --strictPort
# apps/api/.env: WEB_ORIGIN=http://localhost:5180
```

Then open the web app and: connect JoyID → register tenant → open channel.
The channel should reach `ChannelReady` after the second JoyID popup.

## Verify

```sh
pnpm -r typecheck
pnpm --filter @reune/web build

# Unit tests (no database)
pnpm --filter @reune/api test

# PostgreSQL-backed tests; the database name must end in _test and is reset
createdb reune_test
TEST_DATABASE_URL=postgres://localhost:5432/reune_test \
  pnpm --filter @reune/api test:db
```

## Status and security

The database foundation and asset seams are implemented: forward-only
migrations, an asset registry seeded with CKB, per-asset pricing, and an asset
service that rejects unknown, inactive, wrong-network, and disabled-UDT assets.
**UDT activation is disabled.** The merchant worker, order/checkout flow, issuer
worker, and web asset selector do not exist yet.

The JoyID channel-funding spike is **scaffolded and statically verified; the live
JoyID flow has not been rerun in this increment.** The API has no user auth or
rate limiting and is meant for localhost only. The operator token stays
server-side; the browser only ever holds its own tenant token. See the doc below
before deploying anything.
