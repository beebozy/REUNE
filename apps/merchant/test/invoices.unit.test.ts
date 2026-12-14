// Invoice service tests. These use an in-memory record store and a fake Fiber
// port, so they exercise idempotency, liquidity gating, failure handling, and
// cancellation without a database or a live node.

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type {
  CreateInvoiceInput,
  InvoiceState,
  InvoiceStatus,
  InvoiceTerms,
  MerchantFiberPort,
  MerchantHealth,
} from "../src/fiber/types.js";
import {
  InvoiceService,
  MerchantInvoiceError,
} from "../src/invoices/service.js";
import {
  INVOICE_SCOPE,
  InvoiceStore,
  invoiceRequestHash,
  type StoredInvoiceRecord,
} from "../src/invoices/store.js";
import type { RecordStore, StoredRecord } from "../src/store/records.js";

const ORDER_ID = "1a0f3f8e-0b2c-4d4e-9f10-123456789abc";
const PAYMENT_HASH = `0x${"ab".repeat(32)}`;
const UDT = {
  codeHash: `0x${"11".repeat(32)}`,
  hashType: "data2" as const,
  args: `0x${"22".repeat(32)}`,
};

class MemoryRecordStore implements RecordStore {
  private readonly rows = new Map<
    string,
    { value: unknown; version: bigint; updatedAt: Date }
  >();

  constructor(private readonly clock: { now: Date }) {}

  private key(scope: string, key: string): string {
    return `${scope}\u0000${key}`;
  }

  async get<T>(scope: string, key: string): Promise<StoredRecord<T> | null> {
    const row = this.rows.get(this.key(scope, key));
    if (!row) return null;
    return {
      value: structuredClone(row.value) as T,
      version: row.version,
      updatedAt: row.updatedAt,
    };
  }

  async list<T>(
    scope: string,
  ): Promise<Array<{ key: string } & StoredRecord<T>>> {
    const out: Array<{ key: string } & StoredRecord<T>> = [];
    for (const [compound, row] of this.rows) {
      const [rowScope, key] = compound.split("\u0000");
      if (rowScope !== scope) continue;
      out.push({
        key,
        value: structuredClone(row.value) as T,
        version: row.version,
        updatedAt: row.updatedAt,
      });
    }
    return out;
  }

  async create<T>(scope: string, key: string, value: T): Promise<boolean> {
    const compound = this.key(scope, key);
    if (this.rows.has(compound)) return false;
    this.rows.set(compound, {
      value: structuredClone(value),
      version: 0n,
      updatedAt: new Date(this.clock.now),
    });
    return true;
  }

  async compareAndSet<T>(
    scope: string,
    key: string,
    expectedVersion: bigint,
    value: T,
  ): Promise<boolean> {
    const compound = this.key(scope, key);
    const row = this.rows.get(compound);
    if (!row || row.version !== expectedVersion) return false;
    this.rows.set(compound, {
      value: structuredClone(value),
      version: row.version + 1n,
      updatedAt: new Date(this.clock.now),
    });
    return true;
  }
}

class FakeFiber implements MerchantFiberPort {
  healthState: MerchantHealth = {
    ok: true,
    rpcUrl: "http://127.0.0.1:8327",
    nodeVersion: "0.11.0-rc1",
    chainHash: null,
    syncedToGraph: true,
    channelReady: true,
    readyChannelCount: 1,
    remoteBalance: 1_000_000n,
    totalRemoteBalance: 1_000_000n,
  };
  createCalls = 0;
  cancelCalls = 0;
  failNextCreate = false;
  lastCreateInput: CreateInvoiceInput | null = null;
  readonly invoices = new Map<string, InvoiceState>();

  async health(): Promise<MerchantHealth> {
    return this.healthState;
  }

  async createInvoice(input: CreateInvoiceInput): Promise<InvoiceTerms> {
    this.createCalls += 1;
    this.lastCreateInput = input;
    if (this.failNextCreate) {
      this.failNextCreate = false;
      throw new Error("node rejected the invoice");
    }
    const terms: InvoiceTerms = {
      invoice: `fibt1${this.createCalls}`,
      paymentHash: PAYMENT_HASH,
      amountUnits: input.amountUnits,
      currency: "Fibt",
      udtTypeScript: input.udtTypeScript ?? null,
      expiresAt: new Date(Date.now() + input.expirySeconds * 1000),
    };
    this.invoices.set(terms.paymentHash, { ...terms, status: "Open" });
    return terms;
  }

  async getInvoice(paymentHash: string): Promise<InvoiceState> {
    const invoice = this.invoices.get(paymentHash);
    if (!invoice) throw new Error("unknown invoice");
    return invoice;
  }

  async cancelInvoice(paymentHash: string): Promise<InvoiceStatus> {
    this.cancelCalls += 1;
    const invoice = this.invoices.get(paymentHash);
    if (!invoice) throw new Error("unknown invoice");
    invoice.status = "Cancelled";
    return "Cancelled";
  }
}

function harness(options: { udtEnabled?: boolean; staleAfterMs?: number } = {}) {
  const clock = { now: new Date("2026-01-01T00:00:00Z") };
  const records = new MemoryRecordStore(clock);
  const store = new InvoiceStore(records, {
    now: () => clock.now,
    staleAfterMs: options.staleAfterMs,
  });
  const fiber = new FakeFiber();
  const service = new InvoiceService({
    fiber,
    store,
    currency: "Fibt",
    expirySeconds: 900,
    finalExpiryDeltaMs: 9_600_000,
    udtEnabled: options.udtEnabled ?? false,
  });
  return { clock, records, store, fiber, service };
}

const baseRequest = {
  orderId: ORDER_ID,
  amountUnits: 1_000n,
  currency: "Fibt" as const,
  udtTypeScript: null,
};

describe("merchant invoice service", () => {
  test("creates one invoice and reuses it for an identical request", async () => {
    const { service, fiber, store } = harness();

    const first = await service.createInvoice(baseRequest);
    assert.equal(first.reused, false);
    assert.equal(first.terms.amountUnits, 1_000n);
    assert.equal(fiber.createCalls, 1);

    const second = await service.createInvoice(baseRequest);
    assert.equal(second.reused, true);
    assert.equal(second.terms.paymentHash, first.terms.paymentHash);
    assert.equal(fiber.createCalls, 1);

    const ready = await store.listReady();
    assert.equal(ready.length, 1);
    assert.equal(ready[0].orderId, ORDER_ID);
  });

  test("rejects different terms for an order that already has an invoice", async () => {
    const { service, fiber } = harness();

    await service.createInvoice(baseRequest);

    await assert.rejects(
      service.createInvoice({ ...baseRequest, amountUnits: 2_000n }),
      (error: unknown) =>
        error instanceof Error && error.name === "InvoiceStoreError",
    );
    assert.equal(fiber.createCalls, 1);
  });

  test("rejects a UDT invoice while UDTs are disabled", async () => {
    const { service, fiber } = harness({ udtEnabled: false });

    await assert.rejects(
      service.createInvoice({ ...baseRequest, udtTypeScript: UDT }),
      (error: unknown) =>
        error instanceof MerchantInvoiceError &&
        error.code === "UDT_DISABLED",
    );
    assert.equal(fiber.createCalls, 0);
  });

  test("rejects a currency that does not match the deployment", async () => {
    const { service } = harness();

    await assert.rejects(
      service.createInvoice({ ...baseRequest, currency: "Fibd" }),
      (error: unknown) =>
        error instanceof MerchantInvoiceError &&
        error.code === "NETWORK_MISMATCH",
    );
  });

  test("blocks on insufficient inbound liquidity and allows a later retry", async () => {
    const { service, fiber } = harness();
    fiber.healthState = { ...fiber.healthState, remoteBalance: 0n };

    await assert.rejects(
      service.createInvoice(baseRequest),
      (error: unknown) =>
        error instanceof MerchantInvoiceError &&
        error.code === "LIQUIDITY_UNAVAILABLE",
    );
    assert.equal(fiber.createCalls, 0);

    fiber.healthState = { ...fiber.healthState, remoteBalance: 1_000_000n };
    const result = await service.createInvoice(baseRequest);
    assert.equal(result.reused, false);
    assert.equal(fiber.createCalls, 1);
  });

  test("records a node rejection and retries after the failure", async () => {
    const { service, fiber } = harness();
    fiber.failNextCreate = true;

    await assert.rejects(
      service.createInvoice(baseRequest),
      (error: unknown) =>
        error instanceof MerchantInvoiceError &&
        error.code === "MERCHANT_NODE_REJECTED",
    );

    const retried = await service.createInvoice(baseRequest);
    assert.equal(retried.reused, false);
    assert.equal(fiber.createCalls, 2);
  });

  test("treats a fresh CREATING record as work already in progress", async () => {
    const { service, store, fiber } = harness();
    const requestHash = invoiceRequestHash({
      amountUnits: baseRequest.amountUnits,
      currency: baseRequest.currency,
      udtTypeScript: null,
    });
    await store.begin(ORDER_ID, requestHash);

    await assert.rejects(
      service.createInvoice(baseRequest),
      (error: unknown) =>
        error instanceof Error && error.name === "InvoiceStoreError",
    );
    assert.equal(fiber.createCalls, 0);
  });

  test("retries a stale CREATING record", async () => {
    const { service, store, fiber, clock } = harness({ staleAfterMs: 1_000 });
    const requestHash = invoiceRequestHash({
      amountUnits: baseRequest.amountUnits,
      currency: baseRequest.currency,
      udtTypeScript: null,
    });
    await store.begin(ORDER_ID, requestHash);

    clock.now = new Date(clock.now.getTime() + 5_000);
    const result = await service.createInvoice(baseRequest);
    assert.equal(result.reused, false);
    assert.equal(fiber.createCalls, 1);
  });

  test("cancels an Open invoice and returns terminal invoices unchanged", async () => {
    const { service, fiber } = harness();
    await service.createInvoice(baseRequest);
    assert.equal(await service.cancelInvoice(PAYMENT_HASH), "Cancelled");
    assert.equal(fiber.cancelCalls, 1);

    // A terminally cancelled invoice is not cancelled a second time.
    assert.equal(await service.cancelInvoice(PAYMENT_HASH), "Cancelled");
    assert.equal(fiber.cancelCalls, 1);
  });

  test("refuses to cancel an invoice that is Paid or Received", async () => {
    const { service, fiber } = harness();
    await service.createInvoice(baseRequest);

    const invoice = fiber.invoices.get(PAYMENT_HASH);
    assert.ok(invoice);
    invoice.status = "Paid";

    await assert.rejects(
      service.cancelInvoice(PAYMENT_HASH),
      (error: unknown) =>
        error instanceof MerchantInvoiceError &&
        error.code === "INVOICE_NOT_CANCELLABLE",
    );
    assert.equal(fiber.cancelCalls, 0);
  });

  test("rejects a malformed order id before touching the store or node", async () => {
    const { service, records, fiber } = harness();

    await assert.rejects(
      service.createInvoice({ ...baseRequest, orderId: "not-a-uuid" }),
      (error: unknown) =>
        error instanceof MerchantInvoiceError &&
        error.code === "INVALID_REQUEST",
    );
    assert.equal(fiber.createCalls, 0);
    assert.deepEqual(
      await records.list<StoredInvoiceRecord>(INVOICE_SCOPE),
      [],
    );
  });
});
