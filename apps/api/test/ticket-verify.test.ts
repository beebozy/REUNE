// Unit tests for the official-ticket predicate and payload codecs.
//
// These run without a chain or a database. They encode the exact checks the
// backend must perform before calling a Cell an official Reune ticket.

import assert from "node:assert/strict";
import test from "node:test";

import {
  bytesToHex,
  ckbBlake2b256,
  encodeTicketArgs,
  encodeTicketData,
  hexToBytes,
  metadataHashFromCanonicalJson,
  parseTicketData,
  TicketCodecError,
} from "../src/ticket/payload.js";
import {
  TicketVerificationError,
  verifyCanaryTicket,
  verifyOfficialTicket,
  type ChainTicketCell,
  type DeploymentRecord,
  type IssuanceRecord,
  type OutPoint,
  type TicketVerificationErrorCode,
  type VerifyOptions,
} from "../src/ticket/verify.js";

const CODE_HASH = `0x${"aa".repeat(32)}`;
const ISSUER = `0x${"11".repeat(32)}`;
const RECIPIENT = `0x${"22".repeat(32)}`;
const TYPE_ID = `0x${"33".repeat(32)}`;
const EVENT_ID = `0x${"44".repeat(32)}`;
const TICKET_TYPE_ID = `0x${"55".repeat(16)}`;
const TICKET_UID = `0x${"66".repeat(32)}`;
const METADATA_HASH = `0x${"77".repeat(32)}`;
const MINT_TX_HASH = `0x${"88".repeat(32)}`;
const OUTPOINT: OutPoint = { txHash: MINT_TX_HASH, index: 0 };
const NOW = 1_800_000_000;

function makeRecord(overrides: Partial<IssuanceRecord> = {}): IssuanceRecord {
  return {
    ticketUid: TICKET_UID,
    eventId: EVENT_ID,
    ticketTypeId: TICKET_TYPE_ID,
    metadataHash: METADATA_HASH,
    recipientLockHash: RECIPIENT,
    expectedTypeArgs: encodeTicketArgs({
      typeId: TYPE_ID,
      recipientLockHash: RECIPIENT,
      issuerLockHash: ISSUER,
    }),
    outpoint: OUTPOINT,
    issuanceTxHash: MINT_TX_HASH,
    ...overrides,
  };
}

function makeDeployment(
  overrides: Partial<DeploymentRecord> = {},
): DeploymentRecord {
  return {
    network: "testnet",
    status: "active",
    codeHash: CODE_HASH,
    hashType: "data2",
    issuerLockHash: ISSUER,
    ...overrides,
  };
}

function makeCell(overrides: Partial<ChainTicketCell> = {}): ChainTicketCell {
  const record = makeRecord();
  return {
    outpoint: OUTPOINT,
    type: {
      codeHash: CODE_HASH,
      hashType: "data2",
      args: record.expectedTypeArgs,
    },
    lockHash: RECIPIENT,
    data: encodeTicketData({
      version: 1,
      eventId: EVENT_ID,
      ticketTypeId: TICKET_TYPE_ID,
      ticketUid: TICKET_UID,
      issuedAt: BigInt(NOW - 60),
      metadataHash: METADATA_HASH,
    }),
    live: true,
    status: "committed",
    confirmations: 6,
    ...overrides,
  };
}

function options(overrides: Partial<VerifyOptions> = {}): VerifyOptions {
  return {
    network: "testnet",
    minConfirmations: 3,
    now: NOW,
    ...overrides,
  };
}

function expectCode(
  fn: () => unknown,
  code: TicketVerificationErrorCode,
): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof TicketVerificationError);
    assert.equal(error.code, code);
    return true;
  });
}

test("valid committed ticket is recognized as official", () => {
  const cell = makeCell();
  const result = verifyOfficialTicket(
    cell,
    makeRecord(),
    makeDeployment(),
    options(),
  );

  assert.equal(result.official, true);
  assert.equal(result.data.ticketUid, TICKET_UID);
  assert.equal(result.args.issuerLockHash, ISSUER);
});

test("retired deployment remains recognized for existing tickets", () => {
  const result = verifyOfficialTicket(
    makeCell(),
    makeRecord(),
    makeDeployment({ status: "retired" }),
    options(),
  );
  assert.equal(result.official, true);
});

test("candidate deployment is not recognized as official", () => {
  expectCode(
    () =>
      verifyOfficialTicket(
        makeCell(),
        makeRecord(),
        makeDeployment({ status: "candidate" }),
        options(),
      ),
    "DEPLOYMENT_NOT_ACTIVE",
  );
});

test("canary verification accepts a candidate deployment", () => {
  const result = verifyCanaryTicket(
    makeCell(),
    makeRecord(),
    makeDeployment({ status: "candidate" }),
    options(),
  );
  assert.equal(result.official, true);
});

test("canary verification requires a candidate deployment", () => {
  expectCode(
    () =>
      verifyCanaryTicket(
        makeCell(),
        makeRecord(),
        makeDeployment({ status: "active" }),
        options(),
      ),
    "DEPLOYMENT_NOT_CANDIDATE",
  );
});

test("rejected deployment is never recognized", () => {
  expectCode(
    () =>
      verifyOfficialTicket(
        makeCell(),
        makeRecord(),
        makeDeployment({ status: "rejected" }),
        options(),
      ),
    "DEPLOYMENT_NOT_ACTIVE",
  );
});

test("revoked deployment is never recognized", () => {
  expectCode(
    () =>
      verifyOfficialTicket(
        makeCell(),
        makeRecord(),
        makeDeployment({ status: "revoked" }),
        options(),
      ),
    "DEPLOYMENT_NOT_ACTIVE",
  );
});

test("deployment network must match", () => {
  expectCode(
    () =>
      verifyOfficialTicket(
        makeCell(),
        makeRecord(),
        makeDeployment({ network: "devnet" }),
        options(),
      ),
    "UNKNOWN_NETWORK",
  );
});

test("unknown code hash is rejected", () => {
  const cell = makeCell();
  cell.type.codeHash = `0x${"bb".repeat(32)}`;
  expectCode(
    () => verifyOfficialTicket(cell, makeRecord(), makeDeployment(), options()),
    "UNKNOWN_CODE_HASH",
  );
});

test("wrong hash type is rejected", () => {
  const cell = makeCell();
  cell.type.hashType = "data";
  expectCode(
    () => verifyOfficialTicket(cell, makeRecord(), makeDeployment(), options()),
    "UNKNOWN_HASH_TYPE",
  );
});

test("malformed type args are rejected", () => {
  const cell = makeCell();
  cell.type.args = new Uint8Array(95);
  expectCode(
    () => verifyOfficialTicket(cell, makeRecord(), makeDeployment(), options()),
    "INVALID_TYPE_ARGS",
  );
});

test("type args must match the issuance record exactly", () => {
  const cell = makeCell();
  cell.type.args = encodeTicketArgs({
    typeId: TYPE_ID,
    recipientLockHash: RECIPIENT,
    issuerLockHash: ISSUER,
  });
  cell.type.args[0] ^= 0xff;
  expectCode(
    () => verifyOfficialTicket(cell, makeRecord(), makeDeployment(), options()),
    "TYPE_ARGS_MISMATCH",
  );
});

test("a known code hash with an unknown issuer is rejected", () => {
  const attacker = `0x${"99".repeat(32)}`;
  const args = encodeTicketArgs({
    typeId: TYPE_ID,
    recipientLockHash: RECIPIENT,
    issuerLockHash: attacker,
  });
  const record = makeRecord({ expectedTypeArgs: args });
  const cell = makeCell({ type: { codeHash: CODE_HASH, hashType: "data2", args } });

  expectCode(
    () => verifyOfficialTicket(cell, record, makeDeployment(), options()),
    "UNKNOWN_ISSUER",
  );
});

test("record recipient must match the args recipient", () => {
  const wrongRecipient = `0x${"cc".repeat(32)}`;
  expectCode(
    () =>
      verifyOfficialTicket(
        makeCell(),
        makeRecord({ recipientLockHash: wrongRecipient }),
        makeDeployment(),
        options(),
      ),
    "RECIPIENT_MISMATCH",
  );
});

test("output lock must match the args recipient", () => {
  const cell = makeCell({ lockHash: `0x${"cc".repeat(32)}` });
  expectCode(
    () => verifyOfficialTicket(cell, makeRecord(), makeDeployment(), options()),
    "RECIPIENT_MISMATCH",
  );
});

test("outpoint must match the issuance record", () => {
  const cell = makeCell({
    outpoint: { txHash: `0x${"dd".repeat(32)}`, index: 0 },
  });
  expectCode(
    () => verifyOfficialTicket(cell, makeRecord(), makeDeployment(), options()),
    "OUTPOINT_MISMATCH",
  );
});

test("issuance tx hash must match its outpoint", () => {
  expectCode(
    () =>
      verifyOfficialTicket(
        makeCell(),
        makeRecord({ issuanceTxHash: `0x${"dd".repeat(32)}` }),
        makeDeployment(),
        options(),
      ),
    "OUTPOINT_MISMATCH",
  );
});

test("data length must be exactly 121 bytes", () => {
  const cell = makeCell({ data: new Uint8Array(120) });
  expectCode(
    () => verifyOfficialTicket(cell, makeRecord(), makeDeployment(), options()),
    "INVALID_DATA",
  );
});

test("unsupported data version is rejected", () => {
  const cell = makeCell();
  cell.data[0] = 2;
  expectCode(
    () => verifyOfficialTicket(cell, makeRecord(), makeDeployment(), options()),
    "UNSUPPORTED_DATA_VERSION",
  );
});

test("data fields must match the issuance record", () => {
  expectCode(
    () =>
      verifyOfficialTicket(
        makeCell(),
        makeRecord({ ticketUid: `0x${"ee".repeat(32)}` }),
        makeDeployment(),
        options(),
      ),
    "DATA_MISMATCH",
  );
});

test("implausible issuance timestamp is rejected", () => {
  const cell = makeCell({
    data: encodeTicketData({
      version: 1,
      eventId: EVENT_ID,
      ticketTypeId: TICKET_TYPE_ID,
      ticketUid: TICKET_UID,
      issuedAt: BigInt(NOW + 3_600),
      metadataHash: METADATA_HASH,
    }),
  });
  expectCode(
    () => verifyOfficialTicket(cell, makeRecord(), makeDeployment(), options()),
    "INVALID_ISSUED_AT",
  );
});

test("non-live Cell is rejected", () => {
  expectCode(
    () =>
      verifyOfficialTicket(
        makeCell({ live: false }),
        makeRecord(),
        makeDeployment(),
        options(),
      ),
    "NOT_LIVE",
  );
});

test("uncommitted transaction is rejected", () => {
  expectCode(
    () =>
      verifyOfficialTicket(
        makeCell({ status: "pending" }),
        makeRecord(),
        makeDeployment(),
        options(),
      ),
    "NOT_COMMITTED",
  );
});

test("confirmation policy is enforced", () => {
  expectCode(
    () =>
      verifyOfficialTicket(
        makeCell({ confirmations: 2 }),
        makeRecord(),
        makeDeployment(),
        options({ minConfirmations: 3 }),
      ),
    "INSUFFICIENT_CONFIRMATIONS",
  );
});

test("metadata hash uses CKB blake2b-256 with canonical JSON", () => {
  assert.equal(
    metadataHashFromCanonicalJson('{"a":1}'),
    "0x03d1ca56b6e557dd49580127b0448582463cde7b0bb20e444bd3620015b5a6c1",
  );
  assert.notEqual(
    metadataHashFromCanonicalJson('{"a":1}'),
    metadataHashFromCanonicalJson('{"a":2}'),
  );
});

test("payload codec round-trips the fixed layout", () => {
  const data = {
    version: 1,
    eventId: EVENT_ID,
    ticketTypeId: TICKET_TYPE_ID,
    ticketUid: TICKET_UID,
    issuedAt: 1_799_999_000n,
    metadataHash: METADATA_HASH,
  };
  const encoded = encodeTicketData(data);
  assert.equal(encoded.length, 121);
  assert.deepEqual(parseTicketData(encoded), data);
});

test("hex codec rejects odd-length input", () => {
  assert.throws(
    () => hexToBytes("0xabc"),
    (error: unknown) =>
      error instanceof TicketCodecError && error.code === "INVALID_HEX",
  );
});

test("ckbBlake2b256 returns 32 bytes", () => {
  assert.equal(bytesToHex(ckbBlake2b256(new Uint8Array([1, 2, 3]))).length, 66);
});
