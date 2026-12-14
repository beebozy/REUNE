// Merchant client boundary tests. These do not need a database or a real worker:
// `fetch` is replaced per test so response validation and error mapping are
// exercised directly.

import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";

import {
  MerchantClient,
  MerchantClientError,
} from "../src/merchant/client.js";

const PAYMENT_HASH = `0x${"ab".repeat(32)}`;

type FetchCall = { url: string; init: RequestInit | undefined };

const originalFetch = globalThis.fetch;
let calls: FetchCall[] = [];

afterEach(() => {
  globalThis.fetch = originalFetch;
  calls = [];
});

function stubFetch(
  handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
): void {
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const invoiceBody = {
  orderId: "1a0f3f8e-0b2c-4d4e-9f10-123456789abc",
  invoice: "fibt1invoice",
  paymentHash: PAYMENT_HASH,
  amountUnits: "1000",
  currency: "Fibt",
  udtTypeScript: null,
  expiresAt: "2030-01-01T00:10:00.000Z",
  reused: false,
};

function client(): MerchantClient {
  return new MerchantClient({
    baseUrl: "http://127.0.0.1:8790/",
    apiSecret: "test-secret-123456",
    timeoutMs: 1000,
  });
}

describe("merchant client", () => {
  test("createInvoice sends the shared secret and validates the response", async () => {
    stubFetch(() => json(invoiceBody, 201));

    const result = await client().createInvoice({
      orderId: invoiceBody.orderId,
      amountUnits: 1000n,
      currency: "Fibt",
      udtTypeScript: null,
    });

    assert.equal(result.reused, false);
    assert.equal(result.terms.paymentHash, PAYMENT_HASH);
    assert.equal(result.terms.amountUnits, 1000n);
    assert.ok(result.terms.expiresAt instanceof Date);

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "http://127.0.0.1:8790/invoices");
    const headers = calls[0].init?.headers as Record<string, string>;
    assert.equal(headers.authorization, "Bearer test-secret-123456");
    const body = JSON.parse(String(calls[0].init?.body)) as Record<string, unknown>;
    assert.equal(body.amountUnits, "1000");
    assert.equal(body.currency, "Fibt");
  });

  test("createInvoice rejects a different amount", async () => {
    stubFetch(() => json({ ...invoiceBody, amountUnits: "999" }, 201));

    await assert.rejects(
      client().createInvoice({
        orderId: invoiceBody.orderId,
        amountUnits: 1000n,
        currency: "Fibt",
        udtTypeScript: null,
      }),
      (error: unknown) =>
        error instanceof MerchantClientError &&
        error.code === "MERCHANT_INVALID_RESPONSE",
    );
  });

  test("getInvoice parses status and checks the hash", async () => {
    stubFetch(() => json({ ...invoiceBody, status: "Paid" }));

    const state = await client().getInvoice(PAYMENT_HASH);
    assert.equal(state.status, "Paid");
    assert.equal(state.paymentHash, PAYMENT_HASH);
  });

  test("getInvoice rejects a mismatched hash", async () => {
    stubFetch(() =>
      json({
        ...invoiceBody,
        paymentHash: `0x${"cd".repeat(32)}`,
        status: "Paid",
      }),
    );

    await assert.rejects(
      client().getInvoice(PAYMENT_HASH),
      (error: unknown) =>
        error instanceof MerchantClientError &&
        error.code === "MERCHANT_INVALID_RESPONSE",
    );
  });

  test("worker business errors map to typed client errors", async () => {
    stubFetch(() =>
      json(
        { error: "INVOICE_REQUEST_CONFLICT", message: "different terms" },
        409,
      ),
    );

    await assert.rejects(
      client().createInvoice({
        orderId: invoiceBody.orderId,
        amountUnits: 1000n,
        currency: "Fibt",
        udtTypeScript: null,
      }),
      (error: unknown) =>
        error instanceof MerchantClientError &&
        error.code === "INVOICE_REQUEST_CONFLICT" &&
        error.retryable === false,
    );
  });

  test("a rejected shared secret is not retryable", async () => {
    stubFetch(() => json({ error: "unauthorized" }, 401));

    await assert.rejects(client().health(), (error: unknown) => {
      return (
        error instanceof MerchantClientError &&
        error.code === "MERCHANT_UNAUTHORIZED" &&
        error.retryable === false
      );
    });
  });

  test("non-JSON responses are invalid, not payments", async () => {
    stubFetch(() => new Response("<html>oops</html>", { status: 200 }));

    await assert.rejects(
      client().getInvoice(PAYMENT_HASH),
      (error: unknown) =>
        error instanceof MerchantClientError &&
        error.code === "MERCHANT_INVALID_RESPONSE",
    );
  });

  test("network failures are retryable", async () => {
    stubFetch(() => {
      throw new Error("connect ECONNREFUSED");
    });

    await assert.rejects(
      client().getInvoice(PAYMENT_HASH),
      (error: unknown) =>
        error instanceof MerchantClientError &&
        error.code === "MERCHANT_UNAVAILABLE" &&
        error.retryable === true,
    );
  });

  test("health parses node and database readiness", async () => {
    stubFetch(() =>
      json({
        ok: true,
        database: true,
        node: {
          ok: true,
          rpcUrl: "http://127.0.0.1:8327",
          version: "0.11.0-rc1",
          chainHash: `0x${"11".repeat(32)}`,
          syncedToGraph: true,
          channelReady: true,
          readyChannelCount: 1,
          remoteBalance: "40000000000",
          totalRemoteBalance: "40000000000",
        },
        invoiceDefaults: {
          expirySeconds: 900,
          finalExpiryDeltaMs: 9600000,
        },
        udtEnabled: false,
      }),
    );

    const health = await client().health();
    assert.equal(health.ok, true);
    assert.equal(health.node.readyChannelCount, 1);
    assert.equal(health.node.remoteBalance, 40_000_000_000n);
    assert.equal(health.udtEnabled, false);
  });
});
