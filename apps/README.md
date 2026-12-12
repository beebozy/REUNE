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
  `WEB_ORIGIN`.
- `apps/web/.env`: `VITE_LSP_NODE_PUBKEY` (LSP public node id, no `0x`). Leave
  `VITE_API_BASE_URL` empty to use the same-origin dev proxy.

Never commit `.env` files.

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
```

## Status and security

The spike is **scaffolded and statically verified; the live JoyID flow has not
been run yet.** The API has no user auth or rate limiting and is meant for
localhost only. The operator token stays server-side; the browser only ever holds
its own tenant token. See the doc above before deploying anything.
