# Reune Phase-0 validation harness

This directory contains the **disposable** harness used to validate the
riskiest part of Reune before building product code: an attendee paying a
merchant invoice through a hosted Fiber LSP, with the attendee's wallet holding
the channel funding keys.

It is not product code and is not imported by the app. It exists so the
validated flow is reproducible and reviewable.

## What it proves

| Step | What happens |
| --- | --- |
| V2 | Registers a hosted tenant against the LSP (`lsp_register_tenant` proof) using the operator Biscuit token. |
| V3/V4 | Opens a private channel via external funding: the node freezes an `unsigned_funding_tx`, the wallet verifies and signs only the witnesses, the funding tx commits on-chain, and the channel reaches `ChannelReady`. |
| V4b | Pays a merchant invoice routed `attendee tenant → LSP → standalone merchant`. |

The wallet in this harness is a CCC secp256k1 **private-key** signer. It uses
the same CCC `signOnlyTransaction` path as JoyID, so it de-risks V3, but it does
not exercise the JoyID browser redirect.

## Prerequisites

- Node.js **>= 24** (the SDK engine requirement).
- A running LSP `fnn` exposing JSON-RPC (default `http://127.0.0.1:8227`).
- An operator Biscuit token for that LSP.
- A faucet-funded testnet CKB wallet (the attendee) plus its private key.
- Optionally: a running merchant `fnn` and a fresh merchant invoice.

See `docs/implementation/fiber-validation-plan.md` for the exact pins,
topology, and recorded results.

## Run

```bash
cd validation
npm install

cp .env.example .env
# edit .env with your local testnet values

set -a; source .env; set +a
npm run harness
```

Then, for the full topology, create a merchant invoice and pass it:

```bash
MERCHANT_INVOICE="$(cat /path/to/merchant-invoice.txt)" \
CHANNEL_CKB=5000 \
npm run harness
```

## Secrets

`OPERATOR_TOKEN` and `ATTENDEE_PRIVATE_KEY` are testnet secrets. They are read
from the environment only and must never be committed. `.env` and `*.key` /
`*.token` files are ignored by the repository `.gitignore`.

The keys used in Phase 0 are disposable. Do not reuse them.

## Operational notes (learned the hard way)

- **Reserved CKB:** the LSP auto-contributes 100 CKB per channel
  (`MIN_OCCUPIED_CAPACITY 99 CKB + DEFAULT_MIN_SHUTDOWN_FEE 1 CKB`), fully
  reserved. The attendee's usable balance is `funding − 100 CKB`, and
  `terms.remoteFundingAmount` must be `100 CKB` for a default LSP.
- **Payer liveness:** settlement is interactive. Keep the payer online until the
  payment is `complete` (not merely `status=Success`); exiting on `Inflight`
  strands the TLC.
- **Orphan channels:** a failed pre-submit opening can keep funding inputs
  reserved in the node's coin selector. Clean up non-ready channels with
  `abandon_channel` before retrying.
