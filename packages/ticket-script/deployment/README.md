# Ticket Script Deployment

This directory holds the deployment manifest and preflight checks for the ticket
type script. It does **not** contain keys and does **not** deploy anything.

```text
deployment/
├── manifest.json   # deployment record; currently a draft
├── preflight.sh    # verifies the manifest against the built binary
└── README.md
```

## Manifest lifecycle

| Status | New issuance | Official recognition | Use |
|---|---|---|---|
| `draft` | no | no | Before deployment |
| `candidate` | canary only | no (internal `verifyCanaryTicket` only) | Canary validation |
| `active` | yes | yes | Public operation |
| `retired` | no | yes, for existing ledger tickets | Planned migration |
| `rejected` | no | no | Failed canary |
| `revoked` | no | no | Security failure |

A candidate deployment is deliberately not official. The internal canary path
uses `verifyCanaryTicket`; the public path uses `verifyOfficialTicket`, which
rejects `candidate`, `rejected`, and `revoked`.

## Preflight

```sh
cd packages/ticket-script
make test
make build
./deployment/preflight.sh
```

The preflight recomputes the binary size, SHA-256, and CKB data hash and compares
them with `manifest.json`. It also checks the args/data schemas and the manifest
status invariants. It fails if `ckb-cli` is unavailable unless
`ALLOW_MISSING_CKB_CLI=1` is set.

## Filling the manifest after deployment

Do this only after the canary procedure is approved:

1. Copy the code hash, hash type, and cell dep from
   `deployment/scripts.json` (written by `offckb deploy`).
2. Copy the deploy transaction hash and output index from the migration file.
3. Set `issuer.lock_hash` to the pinned Reune issuer lock hash. This must match
   the `issuer_lock_hash` in every ticket's args.
4. Set `deployment.cell_locked_to` to the lock that owns the code cell.
5. Set `status` to `candidate` and fill `approved_by`/`approved_at`.
6. Run `./preflight.sh` again.

Never put a private key, mnemonic, seed phrase, tenant token, or signed
transaction in this directory. The deployer private key comes from the secret
manager at runtime.

## Current state

`manifest.json` records the **testnet** deployment:

- size: 25,664 bytes
- SHA-256: `709edad0aa9de0c54c98fe91bbbe2095feb55246b74a61fd2d13c531237e0513`
- CKB data hash / code hash: `0xe218c4c487a1836105325e2cf95984f9b1ed28bd749828640330ccb2760424e3`
- hash type: `data2`
- code cell dep: `0x3c98bc3f491ef476b7d1e9c2ee57b81946600842a92714ca8fa5ef88a9aca7c8:0`
- issuer lock hash: `0xa9249d7085f74cd0a159d5c17926a6a9200d5243f9829b44caa553f8010d223d`

`deployment/scripts.json` is the record written by `offckb deploy`. The manifest
status is `active` for the testnet MVP; a mainnet deployment needs its own
manifest and a separate approval. No key material belongs in this directory.

`deployment/db-record.json` is the same public data in the shape the API uses to
record the deployment:

```sh
cd apps/api
pnpm db:record-deployment
```

This inserts or updates the `ticket_script_deployments` row. Only an `active`
row is used for new issuance, and only one deployment per network may be active.

## Issuer worker

Issuance is performed by a separate process so the API and merchant node never
hold the issuer key:

```sh
cd apps/api
ISSUER_PRIVATE_KEY=... ISSUER_ENABLE_BROADCAST=true pnpm worker:issuer
```

The worker refuses to start unless the signing key's lock hash matches the
pinned `issuer.lock_hash`, and `ISSUER_ENABLE_BROADCAST=true` is an explicit
opt-in to signing and spending CKB. The key is read from the environment only.
