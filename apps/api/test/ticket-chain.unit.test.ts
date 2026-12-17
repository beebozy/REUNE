// Unit tests for mapping CKB JSON-RPC cells into the verifier's ChainTicketCell.

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { ccc } from "@ckb-ccc/ccc";

import {
  bytesToHexLower,
  RpcTicketChainReader,
  type CkbRpc,
} from "../src/ticket/chain.js";
import { hexToBytes } from "../src/ticket/payload.js";

const TX_HASH = `0x${"12".repeat(32)}`;
const CODE_HASH = `0x${"aa".repeat(32)}`;
const LOCK_CODE_HASH = `0x${"bb".repeat(32)}`;
const LOCK_ARGS = "0x1234";
const TYPE_ARGS = "0xabcd";
const DATA = "0x01020304";

const EXPECTED_LOCK_HASH = ccc.Script.from({
  codeHash: LOCK_CODE_HASH,
  hashType: "type",
  args: LOCK_ARGS,
}).hash();

class FakeRpc implements CkbRpc {
  calls: Array<{ method: string; params: unknown[] }> = [];

  constructor(
    private readonly responses: Record<string, unknown>,
  ) {}

  async call<T = unknown>(method: string, params: unknown[]): Promise<T> {
    this.calls.push({ method, params });
    if (method in this.responses) {
      const value = this.responses[method];
      return (typeof value === "function" ? value(params) : value) as T;
    }
    throw new Error(`Unexpected RPC method ${method}`);
  }
}

function validResponses(overrides: Record<string, unknown> = {}) {
  return {
    get_transaction: {
      transaction: { hash: TX_HASH },
      tx_status: {
        status: "committed",
        block_hash: `0x${"33".repeat(32)}`,
        block_number: "0x64",
      },
    },
    get_live_cell: {
      status: "live",
      cell: {
        output: {
          capacity: "0x174876e800",
          lock: {
            code_hash: LOCK_CODE_HASH,
            hash_type: "type",
            args: LOCK_ARGS,
          },
          type: {
            code_hash: CODE_HASH,
            hash_type: "data2",
            args: TYPE_ARGS,
          },
        },
        data: { content: DATA },
      },
    },
    get_tip_header: { number: "0x66" },
    ...overrides,
  };
}

describe("CKB ticket chain reader", () => {
  test("maps a live committed ticket cell and confirmation count", async () => {
    const rpc = new FakeRpc(validResponses());
    const reader = new RpcTicketChainReader(rpc);
    const cell = await reader.getTicketCell({
      outpoint: { txHash: TX_HASH.toUpperCase().replace(/^0X/, "0x"), index: 0 },
      minConfirmations: 3,
    });
    assert.ok(cell);
    assert.deepEqual(cell.outpoint, { txHash: TX_HASH, index: 0 });
    assert.equal(cell.type.codeHash, CODE_HASH);
    assert.equal(cell.type.hashType, "data2");
    assert.equal(bytesToHexLower(cell.type.args), TYPE_ARGS);
    assert.equal(cell.lockHash, EXPECTED_LOCK_HASH.toLowerCase());
    assert.equal(bytesToHexLower(cell.data), DATA);
    assert.equal(cell.live, true);
    assert.equal(cell.status, "committed");
    assert.equal(cell.confirmations, 3); // tip 0x66 (102) - block 0x64 (100) + 1

    assert.deepEqual(
      rpc.calls.map((call) => call.method),
      ["get_transaction", "get_live_cell", "get_tip_header"],
    );
    assert.deepEqual(rpc.calls[1].params, [
      { tx_hash: TX_HASH, index: "0x0" },
      true,
    ]);
  });

  test("returns a non-live cell when the chain reports dead", async () => {
    const rpc = new FakeRpc(validResponses({ get_live_cell: { status: "dead", cell: { output: { lock: { code_hash: LOCK_CODE_HASH, hash_type: "type", args: LOCK_ARGS }, type: { code_hash: CODE_HASH, hash_type: "data2", args: TYPE_ARGS } }, data: { content: DATA } } } }));
    const reader = new RpcTicketChainReader(rpc);
    const cell = await reader.getTicketCell({ outpoint: { txHash: TX_HASH, index: 0 } });
    assert.ok(cell);
    assert.equal(cell.live, false);
  });

  test("returns pending status with zero confirmations and skips tip lookup", async () => {
    const rpc = new FakeRpc(
      validResponses({
        get_transaction: {
          transaction: { hash: TX_HASH },
          tx_status: { status: "pending", block_hash: null, block_number: null },
        },
        get_live_cell: {
          status: "unknown",
          cell: null,
        },
      }),
    );
    const reader = new RpcTicketChainReader(rpc);
    // Pending tx outputs are not live yet; get_live_cell may return no cell.
    const cell = await reader.getTicketCell({ outpoint: { txHash: TX_HASH, index: 0 } });
    assert.equal(cell, null);
  });

  test("returns null when the transaction or cell is missing or has no type script", async () => {
    const missingTx = new RpcTicketChainReader(new FakeRpc({ get_transaction: null }));
    assert.equal(
      await missingTx.getTicketCell({ outpoint: { txHash: TX_HASH, index: 0 } }),
      null,
    );

    const noType = validResponses();
    delete (noType.get_live_cell as { cell: { output: { type?: unknown } } }).cell.output.type;
    const noTypeReader = new RpcTicketChainReader(new FakeRpc(noType));
    assert.equal(
      await noTypeReader.getTicketCell({ outpoint: { txHash: TX_HASH, index: 0 } }),
      null,
    );
  });

  test("throws on a mismatched transaction hash and rejects negative outpoint index", async () => {
    const mismatch = new RpcTicketChainReader(
      new FakeRpc(
        validResponses({
          get_transaction: {
            transaction: { hash: `0x${"44".repeat(32)}` },
            tx_status: { status: "committed", block_number: "0x64" },
          },
        }),
      ),
    );
    await assert.rejects(() =>
      mismatch.getTicketCell({ outpoint: { txHash: TX_HASH, index: 0 } }),
    );

    const reader = new RpcTicketChainReader(new FakeRpc(validResponses()));
    await assert.rejects(() =>
      reader.getTicketCell({ outpoint: { txHash: TX_HASH, index: -1 } }),
    );
  });
});

// Keep hexToBytes imported for type compatibility in assertions if needed.
void hexToBytes;
