// PostgreSQL-backed checkout tests: order reservation, invoice creation,
// settlement, and reservation expiry. Requires TEST_DATABASE_URL pointing at a
// disposable database whose name ends in `_test`.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";

import { and, eq, sql } from "drizzle-orm";

import { AssetError } from "../src/assets/errors.js";
import {
  closeDatabase,
  createDatabase,
  type Database,
  type DatabaseConnection,
} from "../src/db/client.js";
import { runDatabaseMigrations } from "../src/db/migrate.js";
import { seedAssets } from "../src/db/seed.js";
import {
  assets,
  events,
  jobs,
  orders,
  payments,
  ticketTypePrices,
  ticketTypes,
  tickets,
  users,
} from "../src/db/schema.js";
import { createJobHandlers } from "../src/jobs/handlers.js";
import type { ClaimedJob } from "../src/jobs/types.js";
import type {
  CreateMerchantInvoiceInput,
  MerchantClientPort,
  MerchantInvoiceState,
  MerchantInvoiceStatus,
  MerchantInvoiceTerms,
  MerchantNodeHealth,
  MerchantWorkerHealth,
} from "../src/merchant/types.js";
import { OrderError } from "../src/orders/errors.js";
import {
  createOrder,
  type CreateOrderInput,
} from "../src/orders/service.js";
import { PaymentError } from "../src/payments/errors.js";
import {
  createInvoiceForOrder,
  verifyAndSettlePayment,
} from "../src/payments/service.js";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL?.trim();
if (!TEST_DATABASE_URL) {
  throw new Error(
    "TEST_DATABASE_URL is required. Point it at a disposable database whose name ends in _test.",
  );
}
const databaseName = new URL(TEST_DATABASE_URL).pathname.replace(/^\//, "");
if (!databaseName.endsWith("_test")) {
  throw new Error(
    "TEST_DATABASE_URL must point at a disposable database whose name ends in _test.",
  );
}

class FakeMerchant implements MerchantClientPort {
  terms: MerchantInvoiceTerms | null = null;
  status: MerchantInvoiceStatus = "Open";
  createCalls = 0;
  cancelCalls = 0;
  amountOverride: bigint | null = null;

  async health(): Promise<MerchantWorkerHealth> {
    const node: MerchantNodeHealth = {
      ok: true,
      rpcUrl: "http://127.0.0.1:8327",
      version: "0.11.0-rc1",
      chainHash: null,
      syncedToGraph: true,
      channelReady: true,
      readyChannelCount: 1,
      remoteBalance: 100_000_000_000n,
      totalRemoteBalance: 100_000_000_000n,
    };
    return {
      ok: true,
      database: true,
      node,
      invoiceDefaults: { expirySeconds: 900, finalExpiryDeltaMs: 9_600_000 },
      udtEnabled: false,
    };
  }

  async createInvoice(
    input: CreateMerchantInvoiceInput,
  ): Promise<{ terms: MerchantInvoiceTerms; reused: boolean }> {
    this.createCalls += 1;
    const terms: MerchantInvoiceTerms = {
      invoice: `fibt1${randomBytes(8).toString("hex")}`,
      paymentHash: `0x${randomBytes(32).toString("hex")}`,
      amountUnits: this.amountOverride ?? input.amountUnits,
      currency: input.currency,
      udtTypeScript: input.udtTypeScript,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    };
    this.terms = terms;
    return { terms, reused: this.createCalls > 1 };
  }

  async getInvoice(paymentHash: string): Promise<MerchantInvoiceState> {
    if (!this.terms || this.terms.paymentHash !== paymentHash) {
      throw new Error("Fake merchant does not know this invoice.");
    }
    return {
      ...this.terms,
      amountUnits: this.amountOverride ?? this.terms.amountUnits,
      status: this.status,
    };
  }

  async cancelInvoice(paymentHash: string): Promise<MerchantInvoiceStatus> {
    if (!this.terms || this.terms.paymentHash !== paymentHash) {
      throw new Error("Fake merchant does not know this invoice.");
    }
    this.cancelCalls += 1;
    this.status = "Cancelled";
    return "Cancelled";
  }
}

let sequence = 0;

describe("checkout and settlement (PostgreSQL)", () => {
  let connection: DatabaseConnection;
  let db: Database;
  let ckbAssetId: string;
  let ckbAssetRow: typeof assets.$inferSelect;

  before(async () => {
    connection = createDatabase(TEST_DATABASE_URL, { max: 2 });
    db = connection.db;

    await db.execute(sql`drop schema if exists public cascade`);
    await db.execute(sql`drop schema if exists drizzle cascade`);
    await db.execute(sql`create schema public`);
    // Drizzle's migrator creates its bookkeeping table inside `drizzle` but does
    // not create the schema itself, so recreate it after dropping everything.
    await db.execute(sql`create schema drizzle`);
    await runDatabaseMigrations(db);
    await seedAssets(db);

    [ckbAssetRow] = await db
      .select()
      .from(assets)
      .where(and(eq(assets.network, "testnet"), eq(assets.kind, "CKB")))
      .limit(1);
    assert.ok(ckbAssetRow);
    ckbAssetId = ckbAssetRow.id;
  });

  after(async () => {
    if (connection) {
      await closeDatabase(connection);
    }
  });

  async function seedSale(options: {
    capacity?: number;
    unitAmount?: bigint;
  } = {}) {
    sequence += 1;
    const [user] = await db
      .insert(users)
      .values({
        primaryAddress: `ckt1qcheckoutuser${sequence}`,
        primaryLockHash: new Uint8Array(randomBytes(32)),
      })
      .returning();

    const [event] = await db
      .insert(events)
      .values({
        organizerUserId: user.id,
        title: `Checkout Event ${sequence}`,
        slug: `checkout-event-${sequence}`,
        venue: "Test Venue",
        startsAt: new Date("2030-01-01T00:00:00Z"),
        endsAt: new Date("2030-12-31T00:00:00Z"),
        status: "PUBLISHED",
      })
      .returning();

    const [ticketType] = await db
      .insert(ticketTypes)
      .values({
        eventId: event.id,
        name: "General",
        capacity: options.capacity ?? 1,
      })
      .returning();

    await db.insert(ticketTypePrices).values({
      ticketTypeId: ticketType.id,
      assetId: ckbAssetId,
      unitAmount: options.unitAmount ?? 1_000n,
    });

    return { user, event, ticketType };
  }

  function orderInput(
    sale: Awaited<ReturnType<typeof seedSale>>,
    overrides: Partial<CreateOrderInput> = {},
  ) {
    sequence += 1;
    return {
      userId: sale.user.id,
      network: "testnet" as const,
      eventId: sale.event.id,
      ticketTypeId: sale.ticketType.id,
      assetSymbol: "CKB",
      recipientAddress: "ckt1qrecipient",
      recipientLockHash: new Uint8Array(32).fill((sequence % 200) + 1),
      checkoutIntent: {
        event: sale.event.id,
        ticket_type: sale.ticketType.id,
        quantity: 1,
      },
      checkoutSignature: `signature-${sequence}`,
      checkoutNonce: `nonce-${sequence}`,
      idempotencyKey: `idem-${sequence}`,
      udtEnabled: false,
      reservationSeconds: 900,
      ...overrides,
    };
  }

  async function reserve(sale: Awaited<ReturnType<typeof seedSale>>) {
    const input = orderInput(sale);
    const { order } = await createOrder(db, input);
    return { order, input };
  }

  test("order creation reserves inventory at the server price", async () => {
    const sale = await seedSale({ capacity: 2, unitAmount: 2_500n });
    const { order } = await reserve(sale);

    assert.equal(order.status, "RESERVED");
    assert.equal(order.unitPriceUnits, 2_500n);
    assert.equal(order.totalUnits, 2_500n);
    assert.equal(order.assetId, ckbAssetId);

    const [ticketType] = await db
      .select()
      .from(ticketTypes)
      .where(eq(ticketTypes.id, sale.ticketType.id));
    assert.equal(ticketType.reserved, 1);
    assert.equal(ticketType.sold, 0);

    const expireJobs = await db
      .select()
      .from(jobs)
      .where(
        and(
          eq(jobs.type, "EXPIRE_RESERVATION"),
          eq(jobs.status, "PENDING"),
        ),
      );
    assert.ok(expireJobs.some((job) => job.payload.orderId === order.id));
  });

  test("repeating the idempotency key returns the original order", async () => {
    const sale = await seedSale();
    const input = orderInput(sale);

    const first = await createOrder(db, input);
    const second = await createOrder(db, input);

    assert.equal(first.order.id, second.order.id);
    assert.equal(first.reused, false);
    assert.equal(second.reused, true);

    const [ticketType] = await db
      .select()
      .from(ticketTypes)
      .where(eq(ticketTypes.id, sale.ticketType.id));
    assert.equal(ticketType.reserved, 1);

    await assert.rejects(
      createOrder(db, { ...input, recipientAddress: "ckt1qother" }),
      (error: unknown) =>
        error instanceof OrderError &&
        error.code === "ORDER_IDEMPOTENCY_CONFLICT",
    );
  });

  test("a second active order for the same event is rejected", async () => {
    const sale = await seedSale({ capacity: 5 });
    await reserve(sale);

    await assert.rejects(
      createOrder(db, orderInput(sale)),
      (error: unknown) =>
        error instanceof OrderError && error.code === "ORDER_ALREADY_ACTIVE",
    );

    const [ticketType] = await db
      .select()
      .from(ticketTypes)
      .where(eq(ticketTypes.id, sale.ticketType.id));
    assert.equal(ticketType.reserved, 1);
  });

  test("sold-out inventory is rejected without reserving", async () => {
    const sale = await seedSale({ capacity: 1 });
    const first = await reserve(sale);
    assert.equal(first.order.status, "RESERVED");

    // A different user can still attempt the same event and must be rejected.
    sequence += 1;
    const [otherUser] = await db
      .insert(users)
      .values({
        primaryAddress: `ckt1qcheckoutuser${sequence}`,
        primaryLockHash: new Uint8Array(32).fill((sequence % 200) + 1),
      })
      .returning();

    await assert.rejects(
      createOrder(db, orderInput(sale, { userId: otherUser.id })),
      (error: unknown) =>
        error instanceof OrderError && error.code === "TICKET_SOLD_OUT",
    );
  });

  test("reusing a checkout nonce is rejected", async () => {
    const saleA = await seedSale();
    const saleB = await seedSale();
    const input = orderInput(saleA);
    await createOrder(db, input);

    await assert.rejects(
      createOrder(db, {
        ...orderInput(saleB),
        checkoutNonce: input.checkoutNonce,
      }),
      (error: unknown) =>
        error instanceof OrderError && error.code === "CHECKOUT_NONCE_REUSED",
    );
  });

  test("invoice creation persists payment and moves the order to PAYMENT_PENDING", async () => {
    const sale = await seedSale({ unitAmount: 4_000n });
    const { order } = await reserve(sale);
    const merchant = new FakeMerchant();

    const created = await createInvoiceForOrder(db, merchant, {
      orderId: order.id,
      udtEnabled: false,
    });

    assert.equal(created.amountUnits, 4_000n);
    assert.equal(created.currency, "Fibt");
    assert.equal(created.udtTypeScript, null);
    assert.equal(created.reused, false);
    assert.equal(merchant.createCalls, 1);

    const [storedOrder] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, order.id));
    assert.equal(storedOrder.status, "PAYMENT_PENDING");
    assert.equal(storedOrder.paymentHash, created.paymentHash);

    const [payment] = await db
      .select()
      .from(payments)
      .where(eq(payments.orderId, order.id));
    assert.equal(payment.status, "OPEN");
    assert.equal(payment.assetId, ckbAssetId);

    // A retry must reuse the stored invoice, not ask the worker again.
    const second = await createInvoiceForOrder(db, merchant, {
      orderId: order.id,
      udtEnabled: false,
    });
    assert.equal(second.paymentHash, created.paymentHash);
    assert.equal(second.reused, true);
    assert.equal(merchant.createCalls, 1);
  });

  test("an invoice with the wrong amount is never persisted", async () => {
    const sale = await seedSale({ unitAmount: 1_000n });
    const { order } = await reserve(sale);
    const merchant = new FakeMerchant();
    merchant.amountOverride = 999n;

    await assert.rejects(
      createInvoiceForOrder(db, merchant, {
        orderId: order.id,
        udtEnabled: false,
      }),
      (error: unknown) =>
        error instanceof AssetError &&
        error.code === "INVOICE_AMOUNT_MISMATCH",
    );

    const [storedOrder] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, order.id));
    assert.equal(storedOrder.status, "RESERVED");

    const rows = await db
      .select()
      .from(payments)
      .where(eq(payments.orderId, order.id));
    assert.equal(rows.length, 0);
  });

  test("Open and Received invoices do not issue a ticket", async () => {
    const sale = await seedSale();
    const { order } = await reserve(sale);
    const merchant = new FakeMerchant();
    const created = await createInvoiceForOrder(db, merchant, {
      orderId: order.id,
      udtEnabled: false,
    });

    merchant.status = "Open";
    const open = await verifyAndSettlePayment(db, merchant, {
      paymentHash: created.paymentHash,
      udtEnabled: false,
    });
    assert.equal(open.invoiceStatus, "Open");
    assert.equal(open.ticketId, null);

    merchant.status = "Received";
    const received = await verifyAndSettlePayment(db, merchant, {
      paymentHash: created.paymentHash,
      udtEnabled: false,
    });
    assert.equal(received.invoiceStatus, "Received");
    assert.equal(received.ticketId, null);

    const [payment] = await db
      .select()
      .from(payments)
      .where(eq(payments.paymentHash, created.paymentHash));
    assert.equal(payment.status, "RECEIVED");

    const ticketRows = await db
      .select()
      .from(tickets)
      .where(eq(tickets.orderId, order.id));
    assert.equal(ticketRows.length, 0);
  });

  test("a Paid invoice settles once and creates one issuance job", async () => {
    const sale = await seedSale({ capacity: 3, unitAmount: 1_500n });
    const { order } = await reserve(sale);
    const merchant = new FakeMerchant();
    const created = await createInvoiceForOrder(db, merchant, {
      orderId: order.id,
      udtEnabled: false,
    });
    merchant.status = "Paid";

    const settled = await verifyAndSettlePayment(db, merchant, {
      paymentHash: created.paymentHash,
      udtEnabled: false,
    });
    assert.equal(settled.invoiceStatus, "Paid");
    assert.equal(settled.orderStatus, "PAID");
    assert.equal(settled.changed, true);
    assert.ok(settled.ticketId);

    const duplicate = await verifyAndSettlePayment(db, merchant, {
      paymentHash: created.paymentHash,
      udtEnabled: false,
    });
    assert.equal(duplicate.changed, false);

    const [storedOrder] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, order.id));
    assert.equal(storedOrder.status, "PAID");
    assert.ok(storedOrder.paidAt);

    const [payment] = await db
      .select()
      .from(payments)
      .where(eq(payments.orderId, order.id));
    assert.equal(payment.status, "PAID");
    assert.ok(payment.settledAt);

    const [ticketType] = await db
      .select()
      .from(ticketTypes)
      .where(eq(ticketTypes.id, sale.ticketType.id));
    assert.equal(ticketType.reserved, 0);
    assert.equal(ticketType.sold, 1);

    const ticketRows = await db
      .select()
      .from(tickets)
      .where(eq(tickets.orderId, order.id));
    assert.equal(ticketRows.length, 1);
    assert.equal(ticketRows[0].status, "PENDING_ISSUANCE");
    assert.equal(ticketRows[0].ticketUid.length, 32);

    const issueJobs = await db
      .select()
      .from(jobs)
      .where(eq(jobs.type, "ISSUE_TICKET"));
    assert.equal(
      issueJobs.filter((job) => job.payload.ticketId === ticketRows[0].id).length,
      1,
    );
  });

  test("a Paid invoice with the wrong amount is rejected", async () => {
    const sale = await seedSale({ unitAmount: 1_000n });
    const { order } = await reserve(sale);
    const merchant = new FakeMerchant();
    const created = await createInvoiceForOrder(db, merchant, {
      orderId: order.id,
      udtEnabled: false,
    });
    merchant.status = "Paid";
    merchant.amountOverride = 5_000n;

    await assert.rejects(
      verifyAndSettlePayment(db, merchant, {
        paymentHash: created.paymentHash,
        udtEnabled: false,
      }),
      (error: unknown) =>
        error instanceof AssetError &&
        error.code === "INVOICE_AMOUNT_MISMATCH",
    );

    const [storedOrder] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, order.id));
    assert.equal(storedOrder.status, "PAYMENT_PENDING");
  });

  test("expiry cancels an Open invoice and releases the reservation", async () => {
    const sale = await seedSale({ unitAmount: 1_000n });
    const input = orderInput(sale, { reservationSeconds: 60 });
    const { order } = await createOrder(db, input);
    const merchant = new FakeMerchant();
    merchant.status = "Open";
    const created = await createInvoiceForOrder(db, merchant, {
      orderId: order.id,
      udtEnabled: false,
    });

    const handlers = createJobHandlers({
      db,
      merchant,
      udtEnabled: false,
      now: () => new Date(Date.now() + 3_600_000),
    });
    const job: ClaimedJob = {
      id: randomBytes(16).toString("hex"),
      type: "EXPIRE_RESERVATION",
      payload: { orderId: order.id },
      attempts: 1,
      maxAttempts: 5,
    };
    await handlers.EXPIRE_RESERVATION?.(job);

    assert.equal(merchant.cancelCalls, 1);

    const [storedOrder] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, order.id));
    assert.equal(storedOrder.status, "EXPIRED");
    assert.ok(storedOrder.closedAt);

    const [payment] = await db
      .select()
      .from(payments)
      .where(eq(payments.paymentHash, created.paymentHash));
    assert.equal(payment.status, "CANCELLED");

    const [ticketType] = await db
      .select()
      .from(ticketTypes)
      .where(eq(ticketTypes.id, sale.ticketType.id));
    assert.equal(ticketType.reserved, 0);
  });

  test("a late Paid invoice issues a ticket when capacity remains", async () => {
    const sale = await seedSale({ capacity: 2, unitAmount: 1_000n });
    const input = orderInput(sale, { reservationSeconds: 60 });
    const { order } = await createOrder(db, input);
    const merchant = new FakeMerchant();
    const created = await createInvoiceForOrder(db, merchant, {
      orderId: order.id,
      udtEnabled: false,
    });

    // Expire while the invoice is still Open.
    merchant.status = "Open";
    const handlers = createJobHandlers({
      db,
      merchant,
      udtEnabled: false,
      now: () => new Date(Date.now() + 3_600_000),
    });
    await handlers.EXPIRE_RESERVATION?.({
      id: randomBytes(16).toString("hex"),
      type: "EXPIRE_RESERVATION",
      payload: { orderId: order.id },
      attempts: 1,
      maxAttempts: 5,
    });

    const [expired] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, order.id));
    assert.equal(expired.status, "EXPIRED");

    // The node later reports the invoice as Paid.
    merchant.status = "Paid";
    const settled = await verifyAndSettlePayment(db, merchant, {
      paymentHash: created.paymentHash,
      udtEnabled: false,
    });
    assert.equal(settled.invoiceStatus, "Paid");
    assert.equal(settled.late, true);
    assert.equal(settled.orderStatus, "PAID");
    assert.ok(settled.ticketId);

    const [soldOut] = await db
      .select()
      .from(ticketTypes)
      .where(eq(ticketTypes.id, sale.ticketType.id));
    assert.equal(soldOut.reserved, 0);
    assert.equal(soldOut.sold, 1);
  });

  test("a Received invoice extends the reservation instead of releasing it", async () => {
    const sale = await seedSale({ unitAmount: 1_000n });
    const input = orderInput(sale, { reservationSeconds: 60 });
    const { order } = await createOrder(db, input);
    const merchant = new FakeMerchant();
    await createInvoiceForOrder(db, merchant, {
      orderId: order.id,
      udtEnabled: false,
    });
    merchant.status = "Received";

    // Fire the expiry check after the (60s) reservation deadline but well
    // inside the invoice settlement grace window, so the handler takes the
    // extend path instead of the early reschedule path.
    const at = new Date(Date.now() + 20 * 60 * 1000);
    const handlers = createJobHandlers({
      db,
      merchant,
      udtEnabled: false,
      now: () => at,
    });
    await handlers.EXPIRE_RESERVATION?.({
      id: randomBytes(16).toString("hex"),
      type: "EXPIRE_RESERVATION",
      payload: { orderId: order.id },
      attempts: 1,
      maxAttempts: 5,
    });

    const [storedOrder] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, order.id));
    assert.equal(storedOrder.status, "PAYMENT_PENDING");
    assert.ok(storedOrder.reservationExpiresAt.getTime() > Date.now());

    const [payment] = await db
      .select()
      .from(payments)
      .where(eq(payments.orderId, order.id));
    assert.equal(payment.status, "RECEIVED");

    const [ticketType] = await db
      .select()
      .from(ticketTypes)
      .where(eq(ticketTypes.id, sale.ticketType.id));
    assert.equal(ticketType.reserved, 1);
  });

  test("settling an unknown payment hash is rejected", async () => {
    const merchant = new FakeMerchant();
    await assert.rejects(
      verifyAndSettlePayment(db, merchant, {
        paymentHash: `0x${"ee".repeat(32)}`,
        udtEnabled: false,
      }),
      (error: unknown) =>
        error instanceof PaymentError && error.code === "PAYMENT_NOT_FOUND",
    );
  });
});
