# Reune Ticket Script (prototype)

CKB type script for Reune's non-transferable ticket Cell. This package is a
**prototype for review**; it has **not been deployed** to devnet or testnet.

It implements **ADR-0010 option A**: direct attendee ownership with an
off-chain lifecycle. The on-chain Cell is an immutable issuance proof.

## Layout

```text
packages/ticket-script/
├── Cargo.toml                 # Rust workspace (contract + tests)
├── Makefile                   # build RISC-V binary, run CKB-VM tests
├── contract/
│   ├── Cargo.toml
│   └── src/main.rs            # the type script
└── tests/
    ├── Cargo.toml
    ├── src/lib.rs             # tx/cell/type-id helpers and fixtures
    └── tests/ticket_script.rs # CKB-VM integration tests
```

## Build and test

Requirements: Rust with the `riscv64imac-unknown-none-elf` target, `clang`, and
`llvm-objcopy`/`llvm-ar`.

```sh
cd packages/ticket-script
make prepare   # rustup target add riscv64imac-unknown-none-elf
make test      # build the RISC-V binary and run the CKB-VM tests
```

`make build` produces:

```text
build/release/ticket-script        # stripped deployable binary
build/release/ticket-script.debug  # unstripped debugging copy
```

The tests use `ckb-testtool` to execute the real RISC-V binary; they do not use
a native simulator or a Rust reimplementation of the rules.

## Contract rules

The script enforces:

1. **No spend of an existing ticket.** Any cell in this type-script group that
   appears in the inputs is rejected. This is what makes the ticket
   non-transferable and rules out on-chain burn/cancel/check-in.
2. **Exactly one ticket output per mint.** Zero or multiple outputs in the group
   are rejected.
3. **Canonical Type ID.** `args[0..32]` must equal
   `blake2b(first input || ticket output index as u64 LE)`.
4. **Recipient binding.** The ticket output lock hash must equal
   `args[32..64]`.
5. **Issuer authorization.** At least one input must be locked to
   `args[64..96]`. The issuer lock itself must require a real signature; an
   anyone-can-pay issuer lock would defeat the gate.

The script deliberately does **not** parse or validate the data payload. Data is
validated against the backend issuance record.

### Type-script args (96 bytes)

```text
[0..32)   type_id              canonical CKB Type ID
[32..64)  recipient_lock_hash  blake2b-256 of the attendee lock script
[64..96)  issuer_lock_hash     blake2b-256 of Reune's issuer lock script
```

### Cell data (121 bytes, fixed)

```text
version          u8           1
event_id         [u8; 32]    32
ticket_type_id   [u8; 16]    16
ticket_uid       [u8; 32]    32
issued_at        u64 LE       8
metadata_hash    [u8; 32]    32
total                       121
```

The script ignores this payload. The layout is a fixed-size Molecule-compatible
struct (fixed-size fields concatenate); the backend and indexer are responsible
for validating it.

## Capacity

The minimum is computed from the real lock/type/data shapes, not assumed:

| Component | Bytes | Notes |
|---|---:|---|
| Capacity field | 8 | `CellOutput` capacity |
| Data | 121 | fixed ticket payload |
| Lock | 55 | 32 code hash + 1 hash type + **22** JoyID args |
| Type script | 129 | 32 code hash + 1 hash type + 96 args |
| **Total** | **313** | **313 CKB = 31,300,000,000 shannons** |

CKB charges 1 CKB per byte of occupied cell structure, so the minimum ticket
capacity for the observed JoyID lock is **313 CKB**.

The JoyID args are 22 bytes, not 20: `0x0001` is a 2-byte algorithm/version
prefix followed by the 20-byte public-key hash. Counting only the hash
understates the minimum by 2 CKB.

### Budget at 313 CKB per ticket

| Budget | Tickets | Capacity used | Spare |
|---|---:|---:|---:|
| 120,000 CKB | **383** | 119,879 CKB | 121 CKB |
| 99,900 CKB | 319 | 99,847 CKB | 53 CKB |
| 9,900 CKB | 31 | 9,703 CKB | 197 CKB |

Important: the 120,000 CKB figure observed in the browser is the **attendee's
JoyID wallet capacity**, not an issuer wallet. The issuer must be funded
separately before it can issue tickets. The 99,900 CKB merchant figure and
9,900 CKB LSP figure are rough on-chain capacities; channel-committed funds may
reduce what is actually spendable.

### Recommendation

- For the observed JoyID lock, the exact minimum is **313 CKB**.
- Prefer computing the ticket output capacity **per issuance** from the actual
  recipient lock script and the 121-byte data, plus a small buffer (1–5 CKB).
  This maximizes inventory and supports attendees with longer lock scripts.
- If a fixed capacity is required for the demo, **320 CKB** covers the observed
  lock with a 7 CKB margin (375 tickets from 120,000 CKB). The design document's
  400–500 CKB example is safe but over-allocates 87–187 CKB per ticket (300 or
  240 tickets respectively).

## Lifecycle and capacity reclamation

Under option A:

- **Mint** is on-chain and issuer-authorized.
- **Ownership** is the attendee lock; the type script also binds it in args.
- **Check-in, cancellation, revocation, and consumption** are authoritative
  off-chain in PostgreSQL. They do **not** spend the ticket Cell.
- **A cancelled ticket's inventory slot is reusable**, but its **CKB capacity is
  not reclaimed**. The Cell remains a permanently locked revoked artifact.
- **Any on-chain attempt to transfer, burn, cancel, consume, or reclaim the
  Cell is rejected** by the type script.

To reclaim capacity or mutate lifecycle state on-chain, **option B** (a
dual-authority attendee/issuer lock plus a lifecycle type script) is required.
It is not approved and is not implemented here.

## What the 96-byte args can and cannot support

| Requirement | Supported by 96-byte args? | Why |
|---|---|---|
| Unique ticket identity | Yes | `type_id` |
| Bind to attendee lock | Yes | `recipient_lock_hash` |
| Issuer-gated mint | Yes | `issuer_lock_hash` |
| Ownership verification | Yes | Args + output lock hash |
| Non-transferability | Yes | Script rejects all group inputs |
| On-chain cancellation | No | Attendee lock is the sole spender; no status field |
| On-chain check-in/consumption | No | Same; lifecycle is off-chain |
| Capacity reclamation | No | Cell cannot be spent under option A |

The 96 bytes are sufficient for option A. They are **necessary but not
sufficient** for option B.

## Security notes and known limitations

1. **The script cannot pin Reune's canonical issuer hash.** It only checks that
   an input matches the `issuer_lock_hash` declared in the ticket args. A third
   party can declare their own issuer hash and mint a valid-looking Cell. The
   API/indexer **must** reject any ticket whose `args[64..96]` differs from the
   issuer lock hash recorded at deployment. This is required by
   `docs/architecture/ckb-ticket-design.md` §8 and is covered by the
   `script_accepts_mint_with_self_declared_issuer` documentation test.
2. **Use a real signature-requiring issuer lock.** `always_success` is used only
   in tests to isolate type-script behavior.
3. **Data is not validated on-chain.** The backend must verify the ticket data
   against its issuance ledger.
4. **Type ID uniqueness is per mint, not per order.** Two different mint
   transactions can carry the same `ticket_uid` with different Type IDs. The
   backend must enforce one ticket identity per paid order and use a chain
   backstop before marking a ticket issued.
5. **Capacity is not reclaimed.** Plan the demo inventory with this in mind.
6. **No on-chain lifecycle.** Do not claim on-chain revocation or check-in.
7. **The deployment manifest is a draft.** The binary hash is recorded, but no
   code hash, dep outpoint, or issuer lock hash exists until an approved
   deployment is performed.

## Deployment preparation

The deployment manifest and preflight checks live in `deployment/`:

```sh
./deployment/preflight.sh
```

The manifest is currently a `draft`; it records the binary size, SHA-256, and
CKB data hash but no on-chain identifiers. See
`docs/implementation/ticket-script-canary-deployment.md` for the canary
procedure. Do not deploy before approval.

The backend recognition predicate is implemented in `apps/api/src/ticket/` and
tested in `apps/api/test/ticket-verify.test.ts`. It rejects unknown code hashes,
unknown issuers, candidate deployments, and tickets that are not in the ledger.

## Test coverage

`make test` runs 13 CKB-VM integration tests:

- Capacity breakdown and 120,000 CKB budget (313 CKB, 383 tickets).
- Valid issuer-authorized mint accepted; reports **34,615 cycles**.
- Non-issuer mint rejected.
- Mint with an unrelated declared issuer hash rejected.
- Mint with a wrong recipient rejected.
- Mint with an invalid Type ID rejected.
- Mint with malformed (95-byte) args rejected.
- Mint with duplicate ticket outputs rejected.
- Transfer of an existing ticket rejected.
- On-chain cancellation/burn of an existing ticket rejected.
- Spend with malformed args rejected (group-input check precedes args parsing).
- Control spend without the ticket type passes, proving the rejection is caused
  by the ticket type script.
- Self-declared-issuer mint accepted, documenting the app-level pinning
  requirement.

## Deviations / decisions to review

1. **313 CKB, not 311 CKB.** The real JoyID args are 22 bytes (2-byte prefix +
   20-byte hash), not 20 bytes. This raises the minimum by 2 CKB and changes the
   120,000 CKB budget from 385 to 383 tickets.
2. **The design's 400–500 CKB example is treated as an upper bound, not a
   target.** The exact 313 CKB minimum is much smaller.
3. **The script does not hardcode the canonical issuer.** This is consistent
   with §5/§8 of the design, but it means issuer pinning is an application
   responsibility. If we want the script itself to enforce Reune's issuer, we
   need a different args/deployment scheme and a design change.
4. **No data parser in the script.** Consistent with §5's "avoid parsing data
   unless needed".
5. **No on-chain cancellation/consumption.** Consistent with ADR-0010 option A;
   option B requires separate approval.
