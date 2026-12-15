// Pure issuance derivations: canonical Type ID, chain event ID, ticket type ID,
// metadata hash, and payload encoding. No chain access.

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  deriveChainEventId,
  deriveMetadataHash,
  deriveTicketTypeId,
  deriveTypeId,
  TICKET_CELL_CAPACITY,
} from "../src/issuance/service.js";
import {
  bytesToHex,
  encodeTicketData,
  parseTicketData,
} from "../src/ticket/payload.js";

const TX_HASH = `0x${"11".repeat(32)}`;

describe("issuance planning", () => {
  test("ticket capacity covers the occupied ticket cell", () => {
    assert.equal(TICKET_CELL_CAPACITY, 31_300_000_000n);
  });

  test("chain event id is a deterministic 32-byte hash of the event UUID", () => {
    const id = "3f2f0f0e-1c2b-4a5d-8e9f-0a1b2c3d4e5f";
    const first = deriveChainEventId(id);
    const second = deriveChainEventId(id);
    assert.equal(first.length, 32);
    assert.equal(bytesToHex(first), bytesToHex(second));
    assert.notEqual(
      bytesToHex(first),
      bytesToHex(deriveChainEventId("3f2f0f0e-1c2b-4a5d-8e9f-0a1b2c3d4e50")),
    );
  });

  test("ticket type id is the raw 16-byte UUID", () => {
    const bytes = deriveTicketTypeId("3f2f0f0e-1c2b-4a5d-8e9f-0a1b2c3d4e5f");
    assert.equal(bytes.length, 16);
    assert.equal(
      bytesToHex(bytes),
      "0x3f2f0f0e1c2b4a5d8e9f0a1b2c3d4e5f",
    );
    assert.throws(() => deriveTicketTypeId("not-a-uuid"));
  });

  test("type id matches ckb-std's serialized CellInput layout (since first)", () => {
    const base = { txHash: TX_HASH, index: 3, since: 0 };
    const first = deriveTypeId(base, 0);
    assert.equal(first.length, 32);
    // preimage = since(u64 LE) || tx_hash || index(u32 LE) || output_index(u64 LE)
    assert.equal(
      bytesToHex(first),
      "0x5b3b6ef62183699148c2a33c5860e1d0250e09b610d7ccf69f516887ab664390",
    );
    assert.equal(
      bytesToHex(deriveTypeId({ ...base, since: 1 }, 0)),
      "0x70627fc4cc999026c332d2dc3b136c0e7a00f15b6b751ad3be48dedabca0552a",
    );
    assert.equal(
      bytesToHex(deriveTypeId(base, 1)),
      "0x1b5b8ebcf68a5748c73e96081f41334a15a599e68754d876ef87c1d74b41189e",
    );
    assert.equal(bytesToHex(first), bytesToHex(deriveTypeId(base, 0)));
    assert.notEqual(bytesToHex(first), bytesToHex(deriveTypeId(base, 1)));
    assert.notEqual(
      bytesToHex(first),
      bytesToHex(deriveTypeId({ ...base, since: 1 }, 0)),
    );
  });

  test("metadata hash binds the immutable identifiers", () => {
    const base = {
      eventId: "3f2f0f0e-1c2b-4a5d-8e9f-0a1b2c3d4e5f",
      ticketTypeId: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
      ticketUid: `0x${"22".repeat(32)}`,
    };
    const first = deriveMetadataHash(base);
    assert.equal(first.length, 32);
    assert.equal(bytesToHex(first), bytesToHex(deriveMetadataHash(base)));
    assert.notEqual(
      bytesToHex(first),
      bytesToHex(deriveMetadataHash({ ...base, ticketUid: `0x${"23".repeat(32)}` })),
    );
  });

  test("derived payload round-trips at 121 bytes", () => {
    const eventUuid = "3f2f0f0e-1c2b-4a5d-8e9f-0a1b2c3d4e5f";
    const typeUuid = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
    const ticketUid = `0x${"22".repeat(32)}`;
    const data = encodeTicketData({
      version: 1,
      eventId: bytesToHex(deriveChainEventId(eventUuid)),
      ticketTypeId: bytesToHex(deriveTicketTypeId(typeUuid)),
      ticketUid,
      issuedAt: 1_800_000_000n,
      metadataHash: bytesToHex(
        deriveMetadataHash({
          eventId: eventUuid,
          ticketTypeId: typeUuid,
          ticketUid,
        }),
      ),
    });
    assert.equal(data.length, 121);
    const decoded = parseTicketData(data);
    assert.equal(decoded.ticketUid, ticketUid);
    assert.equal(decoded.issuedAt, 1_800_000_000n);
    assert.equal(decoded.ticketTypeId, "0x9a8b7c6d5e4f4a3b8c2d1e0f9a8b7c6d");
  });
});
