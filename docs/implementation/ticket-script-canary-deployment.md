# Ticket Script Canary Deployment Runbook

> Status: **prepared, not executed.** The script has not been deployed. Do not
> run the deployment commands until the approver signs off and the issuer worker
> prerequisite is met.

This runbook covers deploying the immutable ticket type script to CKB testnet,
validating exactly one canary ticket, running the negative recognition checks,
and promoting or rejecting the deployment.

## 0. Preconditions and approval

| Item | Required |
|---|---|
| Network | `testnet` only (ADR-0002) |
| Ticket script | Reviewed prototype at `packages/ticket-script` |
| Tests | `make test` and `pnpm --filter @reune/api test` pass |
| Manifest | `packages/ticket-script/deployment/manifest.json` filled and preflighted |
| Deployer wallet | Testnet CKB, funded for the code Cell + fee |
| Issuer wallet | Testnet CKB, funded independently for canary tickets |
| Issuer lock | Real signature-requiring lock, server-side key |
| Approver | Named human; recorded in the manifest |
| Canary limit | 5 tickets, 1 event, 24 hours |

**Blocking prerequisite:** the issuer worker is not implemented yet. The canary
cannot mint until the worker can build, sign, persist, broadcast, and confirm an
issuance transaction. The verification layer
(`apps/api/src/ticket/`) is implemented and tested; the worker and database
schema are the next backend increment.

## 1. Freeze the build

```sh
cd packages/ticket-script
make test
make build
./deployment/preflight.sh
cd ../..
pnpm --filter @reune/api typecheck
pnpm --filter @reune/api test
```

Record in the manifest and the deployment ticket:

- the commit hash of the exact source;
- the binary SHA-256 and CKB data hash;
- the Rust/Cargo/clang versions;
- the date and operator.

The repository currently has all work uncommitted. Commit the reviewed source
and manifest before deployment so the code hash has a reproducible origin.

## 2. Fund the wallets

These are separate wallets; do not reuse one balance for both.

### Deployer

The code Cell occupies roughly:

```text
8 (capacity field)
+ 25,664 (binary data)
+ deployer lock script (32 + 1 + args)
= about 25,7xx CKB
```

Fund at least **26,000 CKB** plus transaction fees and change reserve. Use the
operator's normal testnet funding process.

### Issuer

For the 5-ticket canary at 320 CKB per ticket (313 CKB occupied + 7 CKB margin):

```text
5 × 320 = 1,600 CKB
+ issuance fees and change reserve
= fund at least 2,000 CKB
```

The issuer wallet must be funded separately from the deployer, the merchant
Fiber node, and the attendee. Receive-side channel balance is not issuer
capacity.

### Attendee

Use a controlled test lock for the canary. The attendee does not need CKB to
receive the ticket; the issuer funds the Cell. If the canary also exercises
payment, the attendee needs channel local balance separately.

## 3. Deploy the code Cell

The script is deployed **immutable** (no Type ID). `offckb deploy` records
`hash_type: data2` when Type ID is disabled. Do not spend the code Cell
afterward; if it is spent, the script becomes unavailable.

```sh
mkdir -p /tmp/reune-canary/bin
cp packages/ticket-script/build/release/ticket-script /tmp/reune-canary/bin/

export DEPLOYER_PRIVATE_KEY="$(secret-tool-or-vault-read ...)"

offckb deploy \
  --network testnet \
  --target /tmp/reune-canary/bin/ticket-script \
  --output packages/ticket-script/deployment \
  --privkey "$DEPLOYER_PRIVATE_KEY"
```

Do not pass `--type-id`; the MVP script is immutable. Do not pass `-y` until the
approver has confirmed the exact binary hash and network. Remove
`DEPLOYER_PRIVATE_KEY` from the shell after use.

For a long-lived deployment, consider an unspendable (zero) lock via `ckb-cli`
instead of the deployer lock. That is a production hardening step, not required
for the canary.

## 4. Record and preflight the deployment

`offckb deploy` writes:

```text
packages/ticket-script/deployment/scripts.json
packages/ticket-script/deployment/testnet/ticket-script/deployment.toml
packages/ticket-script/deployment/testnet/ticket-script/migrations/<date>.json
```

Use those files to fill:

- `deployment.code_hash`
- `deployment.hash_type`
- `deployment.dep` (`txHash`, `index`)
- `deployment.deploy_tx_hash`
- `deployment.cell_locked_to`
- `issuer.lock_hash`
- `status = "candidate"`
- `approved_by`, `approved_at`

Then run:

```sh
./packages/ticket-script/deployment/preflight.sh
```

The code hash in the manifest must match `scripts.json`. The issuer lock hash is
the **pinned** Reune issuer; every canary ticket's args must carry it.

## 5. Verify the code Cell

```sh
ckb-cli rpc get_live_cell \
  --tx-hash "$CODE_TX_HASH" \
  --index "$CODE_INDEX" \
  --with-data \
  --output-format json
```

Accept only if:

- the transaction is committed;
- the Cell is live;
- the output data hash equals the manifest `binary.ckb_data_hash`;
- the lock is the recorded `cell_locked_to`;
- the Cell has no type script (immutable data deployment);
- the code Cell remains unspent.

Record the block number and confirmation count.

## 6. Insert the candidate deployment

Once the backend schema exists, insert one row:

```sql
INSERT INTO ticket_script_deployments (
  network, label, status, code_hash, hash_type,
  dep_tx_hash, dep_index, issuer_lock_hash, approved_by
) VALUES (
  'testnet', 'ticket-script-canary', 'candidate',
  decode('...', 'hex'), 'data2',
  decode('...', 'hex'), 0, decode('...', 'hex'), 'approver'
);
```

The partial unique index allows only one `active` deployment per network; a
candidate does not conflict with the active deployment.

## 7. Issue exactly one canary ticket

Use the issuer worker to issue to the controlled attendee lock. The transaction
must have:

- inputs: issuer-owned CKB Cells;
- exactly one ticket output in the ticket type-script group;
- ticket output lock = attendee lock;
- type args = `type_id || recipient_lock_hash || issuer_lock_hash`;
- data = 121-byte version-1 payload;
- capacity = computed occupied capacity (313 CKB for the observed JoyID lock)
  plus a small margin;
- witnesses: issuer signature only.

Before broadcast, persist the signed transaction and expected args. After
commit, verify the live Cell.

### Canary acceptance checks

Run the internal canary verifier:

```ts
verifyCanaryTicket(cell, issuanceRecord, candidateDeployment, {
  network: "testnet",
  minConfirmations: 3,
});
```

Accept only if all of these hold:

- [ ] Type code hash and hash type match the candidate deployment.
- [ ] Type args are exactly 96 bytes and match the issuance record.
- [ ] Args issuer equals the pinned issuer.
- [ ] Args recipient, output lock, and ledger recipient agree.
- [ ] Outpoint and mint transaction match the ledger.
- [ ] Data is 121 bytes, version 1.
- [ ] Event, ticket type, ticket UID, and metadata hash match the ledger.
- [ ] Issuance timestamp is plausible.
- [ ] Cell is live and the transaction is committed.
- [ ] At least 3 confirmations.
- [ ] No second Cell with the same `ticket_uid` exists at another outpoint.

The candidate ticket is **not** official and must not be shown to users. It is
recognized only by `verifyCanaryTicket` and only for this internal check.

## 8. Negative checks

The canary must prove that lookalike tickets are rejected.

| Check | Expected result |
|---|---|
| Same type code hash, different issuer in args | `UNKNOWN_ISSUER` |
| Unknown type code hash | `UNKNOWN_CODE_HASH` |
| Wrong hash type | `UNKNOWN_HASH_TYPE` |
| Wrong recipient lock | `RECIPIENT_MISMATCH` |
| Wrong outpoint or mint tx | `OUTPOINT_MISMATCH` |
| Data length 120 or 122 | `INVALID_DATA` |
| Data version 2 | `UNSUPPORTED_DATA_VERSION` |
| Event/ticket/UID/metadata mismatch | `DATA_MISMATCH` |
| Uncommitted transaction | `NOT_COMMITTED` |
| Cell spent or not live | `NOT_LIVE` |
| Fewer than 3 confirmations | `INSUFFICIENT_CONFIRMATIONS` |
| Spend of an existing ticket | Rejected by the type script |
| Candidate ticket through the public verifier | `DEPLOYMENT_NOT_ACTIVE` |

`apps/api/test/ticket-verify.test.ts` covers the recognition checks. The
type-script spend rejection is covered by
`packages/ticket-script/tests/tests/ticket_script.rs`. If the fee budget allows,
also submit one on-chain transfer attempt and confirm the type script rejects it.

## 9. Promote

Promote only after every canary check passes.

1. Set `status = "active"`, `approved_by`, `approved_at` in the manifest.
2. Run `./preflight.sh`.
3. Update the database row to `active` inside a transaction.
4. Issue one ticket through the public API path and verify it with
   `verifyOfficialTicket`.
5. Keep the canary limit at 5 tickets for 24 hours.
6. Monitor issuance success, confirmation latency, cycles, and any
   `UNKNOWN_CODE_HASH` / `UNKNOWN_ISSUER` rejections.
7. After the window, either keep the deployment active or retire it with a
   documented reason.

## 10. Reject or roll back

| Situation | Action |
|---|---|
| Canary check fails before promotion | Set status `rejected`; no recognition; no further issuance; record the reason |
| Deployed code is wrong but no tickets exist | Set status `rejected`; deploy a new candidate |
| Vulnerability found after promotion | Set status `revoked`; stop issuance and recognition; open an incident; decide reissue/migration |
| Planned replacement | Set old status `retired` (existing tickets remain recognized); deploy new candidate, canary, promote |
| Deployer key or code Cell compromised | Treat as security incident; stop issuance; deploy a new code hash; do not reuse the old |

Never overwrite a code hash or mutate a deployment row's code hash. A new
deployment is a new row and a new manifest. The code hash is the identity.

## 11. Post-canary record

Record:

- deployment row id and status;
- code hash, hash type, dep outpoint;
- deploy tx hash and block;
- issuer lock hash and wallet address;
- canary ticket UID, outpoint, mint tx, confirmation block;
- negative-check results;
- approver, timestamps, and any deviations;
- remaining issuer balance and projected ticket capacity.

Capacity is not reclaimed under ADR-0010 option A. The canary tickets' CKB stays
locked even if the tickets are cancelled off-chain.
