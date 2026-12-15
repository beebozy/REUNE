import assert from "node:assert/strict";
import { test } from "node:test";

import { MerchantFiberNodeClient } from "../src/fiber/node-client.js";

const HASH = `0x${"ab".repeat(32)}`;
const REAL_SHAPED_INVOICE =
  "fibt64993433601p654d226qhzgfw0pnm6vh980rwem3rsxm6qmsv9p4sdanpx27mvy";

function rawInvoice(address: string, currency = "Fibt") {
  return {
    invoice_address: address,
    invoice: {
      amount: "0x1836e2100",
      currency,
      udt_type_script: null,
      data: {
        payment_hash: HASH,
        timestamp: "0x1a268b814fa",
        attrs: [{ expiry_time: "0x384" }],
      },
    },
    status: "Open",
  };
}

test("node client accepts a real testnet invoice whose data starts with a digit", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    ({
      ok: true,
      status: 200,
      json: async () => ({
        jsonrpc: "2.0",
        id: 1,
        result: rawInvoice(REAL_SHAPED_INVOICE),
      }),
    }) as Response) as typeof fetch;

  try {
    const client = new MerchantFiberNodeClient({
      rpcUrl: "http://127.0.0.1:8327",
      network: "testnet",
    });
    const state = await client.getInvoice(HASH);
    assert.equal(state.invoice, REAL_SHAPED_INVOICE);
    assert.equal(state.currency, "Fibt");
    assert.equal(state.amountUnits, 6_500_000_000n);
    assert.equal(state.status, "Open");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("node client still rejects a mismatched currency", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    ({
      ok: true,
      status: 200,
      json: async () => ({
        jsonrpc: "2.0",
        id: 1,
        result: rawInvoice("fibd64993433601p654d226", "Fibd"),
      }),
    }) as Response) as typeof fetch;

  try {
    const client = new MerchantFiberNodeClient({
      rpcUrl: "http://127.0.0.1:8327",
      network: "testnet",
    });
    await assert.rejects(() => client.getInvoice(HASH), /not a Fibt invoice/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
