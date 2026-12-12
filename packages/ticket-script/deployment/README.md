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

`manifest.json` is a **draft**. The binary fields describe the locally built
prototype:

- size: 25,664 bytes
- SHA-256: `709edad0aa9de0c54c98fe91bbbe2095feb55246b74a61fd2d13c531237e0513`
- CKB data hash: `0xe218c4c487a1836105325e2cf95984f9b1ed28bd749828640330ccb2760424e3`

The deployment, issuer, and approval fields are intentionally empty. Nothing has
been deployed.
