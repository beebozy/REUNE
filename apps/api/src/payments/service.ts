// Payment and settlement orchestration.
//
// The API owns order/payment state; the merchant worker owns the merchant node.
// Invoice creation happens outside a database transaction (the worker call is
// slow) and is idempotent by order id. Settlement is authoritative only when
// the merchant node reports the invoice as `Paid`; `Open` and `Received` never
// authorize issuance.
//
// Marking an order paid and creating the ticket happen in one transaction. The
// ticket issuance job is enqueued in the same transaction with a dedupe key, so
// a retry or crash between commit and job execution cannot create two tickets.

import { randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";

import {
  assertInvoiceMatchesOrder,
  assetDescriptorFromRow,
  networkCurrency,
} from "../assets/asset.js";
import type { AssetDescriptor, UdtTypeScript } from "../assets/types.js";
import type { Database } from "../db/client.js";
import {
  assets,
  orders,
  payments,
  ticketTypes,
  tickets,
} from "../db/schema.js";
import { enqueueJob } from "../jobs/repository.js";
import type { MerchantClientPort, MerchantInvoiceStatus } from "../merchant/types.js";
import { PaymentError } from "./errors.js";

const HASH_PATTERN = /^0x[0-9a-f]{64}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RESERVATION_BUFFER_MS = 2 * 60 * 1000;

export interface CreateInvoiceInput {
  orderId: string;
  userId?: string;
  udtEnabled: boolean;
  description?: string;
  now?: Date;
}

export interface CreatedInvoice {
  orderId: string;
  paymentHash: string;
  invoice: string;
  amountUnits: bigint;
  currency: string;
  udtTypeScript: UdtTypeScript | null;
  expiresAt: Date;
  reused: boolean;
  orderStatus: string;
}

type OrderRow = typeof orders.$inferSelect;
type PaymentRow = typeof payments.$inferSelect;

function hexToBytes(hex: string): Uint8Array {
  const body = hex.startsWith("0x") ? hex.slice(2) : hex;
  return Uint8Array.from(Buffer.from(body, "hex"));
}

function udtColumns(script: UdtTypeScript | null): {
  udtCodeHash: Uint8Array | null;
  udtHashType: string | null;
  udtArgs: Uint8Array | null;
} {
  if (!script) {
    return { udtCodeHash: null, udtHashType: null, udtArgs: null };
  }
  return {
    udtCodeHash: hexToBytes(script.codeHash),
    udtHashType: script.hashType,
    udtArgs: hexToBytes(script.args),
  };
}

function storedUdtScript(payment: PaymentRow): UdtTypeScript | null {
  if (!payment.udtCodeHash) return null;
  return {
    codeHash: `0x${Buffer.from(payment.udtCodeHash).toString("hex")}`,
    hashType: payment.udtHashType as UdtTypeScript["hashType"],
    args: `0x${Buffer.from(payment.udtArgs ?? new Uint8Array()).toString("hex")}`,
  };
}

async function loadAsset(
  db: Database,
  assetId: string,
): Promise<AssetDescriptor> {
  const [row] = await db
    .select()
    .from(assets)
    .where(eq(assets.id, assetId))
    .limit(1);
  if (!row) {
    throw new PaymentError(
      "PAYMENT_MISMATCH",
      "The order references an asset that no longer exists.",
    );
  }
  return assetDescriptorFromRow(row);
}

function toCreatedInvoice(
  payment: PaymentRow,
  reused: boolean,
  orderStatus: string,
  expiresAt: Date,
): CreatedInvoice {
  return {
    orderId: payment.orderId,
    paymentHash: payment.paymentHash,
    invoice: payment.invoice,
    amountUnits: payment.amountUnits,
    currency: payment.currency,
    udtTypeScript: storedUdtScript(payment),
    expiresAt,
    reused,
    orderStatus,
  };
}

/**
 * Create (or recover) the merchant invoice for an existing order and persist
 * the payment. Safe to retry: the merchant worker returns the original invoice
 * for the same order id.
 */
export async function createInvoiceForOrder(
  db: Database,
  merchant: MerchantClientPort,
  input: CreateInvoiceInput,
): Promise<CreatedInvoice> {
  if (!UUID_PATTERN.test(input.orderId)) {
    throw new PaymentError(
      "INVALID_PAYMENT_INPUT",
      "orderId must be a UUID.",
    );
  }

  const [order] = await db
    .select()
    .from(orders)
    .where(eq(orders.id, input.orderId))
    .limit(1);
  if (!order) {
    throw new PaymentError("PAYMENT_NOT_FOUND", "Order was not found.");
  }
  if (input.userId !== undefined && order.userId !== input.userId) {
    throw new PaymentError("PAYMENT_NOT_FOUND", "Order was not found.");
  }

  const [existing] = await db
    .select()
    .from(payments)
    .where(eq(payments.orderId, order.id))
    .limit(1);
  if (existing) {
    if (existing.status === "PAID") {
      return toCreatedInvoice(
        existing,
        true,
        order.status,
        order.invoiceExpiresAt ?? new Date(),
      );
    }
    if (existing.status === "OPEN" || existing.status === "RECEIVED") {
      return toCreatedInvoice(
        existing,
        true,
        order.status,
        order.invoiceExpiresAt ?? new Date(),
      );
    }
    throw new PaymentError(
      "PAYMENT_TERMINAL",
      `Payment is already ${existing.status}.`,
    );
  }

  if (order.status !== "RESERVED") {
    throw new PaymentError(
      "PAYMENT_NOT_PAYABLE",
      `Order is ${order.status} and cannot accept a new invoice.`,
    );
  }

  const asset = await loadAsset(db, order.assetId);
  const currency = networkCurrency(asset.network);

  const created = await merchant.createInvoice({
    orderId: order.id,
    amountUnits: order.totalUnits,
    currency,
    udtTypeScript: asset.udtTypeScript,
    description:
      input.description ??
      `Reune ticket for order ${order.id.slice(0, 8)}`,
  });

  // Verify the worker's terms against the order *before* persisting a payable
  // invoice. A mismatch is a hard failure, never a fallback to another asset.
  assertInvoiceMatchesOrder({
    asset,
    orderTotalUnits: order.totalUnits,
    invoice: {
      amountUnits: created.terms.amountUnits,
      currency: created.terms.currency,
      udtTypeScript: created.terms.udtTypeScript,
    },
    udtEnabled: input.udtEnabled,
  });

  const now = input.now ?? new Date();
  const reservationExpiresAt = new Date(
    created.terms.expiresAt.getTime() + RESERVATION_BUFFER_MS,
  );

  const result = await db.transaction(async (tx) => {
    const [lockedOrder] = await tx
      .select()
      .from(orders)
      .where(eq(orders.id, order.id))
      .for("update")
      .limit(1);

    if (!lockedOrder) {
      throw new PaymentError("PAYMENT_NOT_FOUND", "Order was not found.");
    }

    const [racePayment] = await tx
      .select()
      .from(payments)
      .where(eq(payments.orderId, lockedOrder.id))
      .limit(1);
    if (racePayment) {
      if (racePayment.paymentHash !== created.terms.paymentHash) {
        throw new PaymentError(
          "PAYMENT_MISMATCH",
          "A different invoice was persisted concurrently.",
        );
      }
      return {
        payment: racePayment,
        orderStatus: lockedOrder.status,
        reused: true,
      };
    }

    if (lockedOrder.status !== "RESERVED") {
      throw new PaymentError(
        "PAYMENT_NOT_PAYABLE",
        `Order is ${lockedOrder.status} and cannot accept a new invoice.`,
      );
    }

    const [payment] = await tx
      .insert(payments)
      .values({
        orderId: lockedOrder.id,
        paymentHash: created.terms.paymentHash,
        invoice: created.terms.invoice,
        assetId: lockedOrder.assetId,
        amountUnits: created.terms.amountUnits,
        currency: created.terms.currency,
        ...udtColumns(created.terms.udtTypeScript),
        status: "OPEN",
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    if (!payment) {
      throw new Error("Payment insert returned no row.");
    }

    await tx
      .update(orders)
      .set({
        status: "PAYMENT_PENDING",
        paymentHash: payment.paymentHash,
        invoice: payment.invoice,
        invoiceExpiresAt: created.terms.expiresAt,
        reservationExpiresAt,
        updatedAt: now,
      })
      .where(eq(orders.id, lockedOrder.id));

    // A backstop poll independent of node events. The dedupe key includes the
    // scheduled slot so a still-active payment can chain the next poll without
    // colliding with the job currently running.
    const reconcileAt = new Date(now.getTime() + 10_000);
    await enqueueJob(tx as unknown as Database, {
      type: "RECONCILE_PAYMENT",
      payload: { paymentHash: payment.paymentHash },
      dedupeKey: `reconcile:${payment.paymentHash}:${reconcileAt.getTime()}`,
      runAt: reconcileAt,
    });

    // The reservation now ends with the invoice (plus a settlement buffer).
    // Schedule a new expiry check; a stale check will simply reschedule.
    await enqueueJob(tx as unknown as Database, {
      type: "EXPIRE_RESERVATION",
      payload: { orderId: lockedOrder.id },
      dedupeKey: `expire:${lockedOrder.id}:${reservationExpiresAt.getTime()}`,
      runAt: reservationExpiresAt,
    });

    return { payment, orderStatus: "PAYMENT_PENDING", reused: false };
  });

  return {
    orderId: result.payment.orderId,
    paymentHash: result.payment.paymentHash,
    invoice: result.payment.invoice,
    amountUnits: result.payment.amountUnits,
    currency: result.payment.currency,
    udtTypeScript: storedUdtScript(result.payment),
    expiresAt: created.terms.expiresAt,
    reused: result.reused,
    orderStatus: result.orderStatus,
  };
}

export interface VerifyPaymentInput {
  paymentHash: string;
  udtEnabled: boolean;
  now?: Date;
}

export interface SettlementResult {
  /** Merchant invoice status that was observed. */
  invoiceStatus: MerchantInvoiceStatus;
  /** Order status after any transition. */
  orderStatus: string;
  /** True when this call transitioned money state. */
  changed: boolean;
  ticketId: string | null;
  /** True when a payment arrived after the order had already expired. */
  late: boolean;
  /** True when the payment was kept but no ticket could be issued. */
  unfulfilled: boolean;
}

/**
 * Query the merchant worker and settle the payment if (and only if) the node
 * reports `Paid` with matching asset and amount.
 */
export async function verifyAndSettlePayment(
  db: Database,
  merchant: MerchantClientPort,
  input: VerifyPaymentInput,
): Promise<SettlementResult> {
  if (!HASH_PATTERN.test(input.paymentHash)) {
    throw new PaymentError(
      "INVALID_PAYMENT_INPUT",
      "paymentHash must be 32-byte hex.",
    );
  }

  const [payment] = await db
    .select()
    .from(payments)
    .where(eq(payments.paymentHash, input.paymentHash.toLowerCase()))
    .limit(1);
  if (!payment) {
    throw new PaymentError("PAYMENT_NOT_FOUND", "Payment was not found.");
  }

  const [order] = await db
    .select()
    .from(orders)
    .where(eq(orders.id, payment.orderId))
    .limit(1);
  if (!order) {
    throw new PaymentError("PAYMENT_NOT_FOUND", "Order was not found.");
  }

  if (payment.status === "PAID") {
    return {
      invoiceStatus: "Paid",
      orderStatus: order.status,
      changed: false,
      ticketId: null,
      late: false,
      unfulfilled: order.status === "PAID_UNFULFILLED",
    };
  }

  const state = await merchant.getInvoice(input.paymentHash);
  if (state.paymentHash !== payment.paymentHash) {
    throw new PaymentError(
      "PAYMENT_MISMATCH",
      "Merchant node returned a different payment hash.",
    );
  }

  if (state.status === "Open" || state.status === "Received") {
    if (state.status === "Received" && payment.status === "OPEN") {
      await db
        .update(payments)
        .set({ status: "RECEIVED", rawStatus: state.status, updatedAt: input.now ?? new Date() })
        .where(
          and(
            eq(payments.id, payment.id),
            eq(payments.status, "OPEN"),
          ),
        );
    }
    return {
      invoiceStatus: state.status,
      orderStatus: order.status,
      changed: false,
      ticketId: null,
      late: false,
      unfulfilled: false,
    };
  }

  if (state.status === "Expired" || state.status === "Cancelled") {
    const now = input.now ?? new Date();
    await db
      .update(payments)
      .set({
        status: state.status === "Expired" ? "EXPIRED" : "CANCELLED",
        rawStatus: state.status,
        updatedAt: now,
      })
      .where(
        and(
          eq(payments.id, payment.id),
          sql`${payments.status} in ('OPEN','RECEIVED')`,
        ),
      );
    return {
      invoiceStatus: state.status,
      orderStatus: order.status,
      changed: false,
      ticketId: null,
      late: false,
      unfulfilled: false,
    };
  }

  // Paid. Verify against the order's asset snapshot before moving money state.
  const asset = await loadAsset(db, order.assetId);
  assertInvoiceMatchesOrder({
    asset,
    orderTotalUnits: order.totalUnits,
    invoice: {
      amountUnits: state.amountUnits,
      currency: state.currency,
      udtTypeScript: state.udtTypeScript,
    },
    udtEnabled: input.udtEnabled,
  });

  return markPaid(db, {
    orderId: order.id,
    paymentHash: payment.paymentHash,
    now: input.now ?? new Date(),
  });
}

interface MarkPaidInput {
  orderId: string;
  paymentHash: string;
  now: Date;
}

async function markPaid(
  db: Database,
  input: MarkPaidInput,
): Promise<SettlementResult> {
  return db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(orders)
      .where(eq(orders.id, input.orderId))
      .for("update")
      .limit(1);
    if (!order) {
      throw new PaymentError("PAYMENT_NOT_FOUND", "Order was not found.");
    }

    const [payment] = await tx
      .select()
      .from(payments)
      .where(eq(payments.orderId, input.orderId))
      .for("update")
      .limit(1);
    if (!payment) {
      throw new PaymentError("PAYMENT_NOT_FOUND", "Payment was not found.");
    }
    if (payment.paymentHash !== input.paymentHash) {
      throw new PaymentError(
        "PAYMENT_MISMATCH",
        "Payment hash does not belong to this order.",
      );
    }
    if (payment.amountUnits !== order.totalUnits) {
      throw new PaymentError(
        "PAYMENT_MISMATCH",
        "Payment amount does not match the order total.",
      );
    }

    if (payment.status === "PAID") {
      return {
        invoiceStatus: "Paid" as const,
        orderStatus: order.status,
        changed: false,
        ticketId: null,
        late: false,
        unfulfilled: order.status === "PAID_UNFULFILLED",
      };
    }

    if (
      !["OPEN", "RECEIVED", "EXPIRED", "CANCELLED"].includes(payment.status)
    ) {
      throw new PaymentError(
        "PAYMENT_TERMINAL",
        `Payment cannot transition from ${payment.status} to PAID.`,
      );
    }

    // Only these states can still fulfil a ticket. A paid order in a later
    // state is idempotent: do not touch inventory or create a second ticket.
    const alreadyFulfilled = [
      "PAID",
      "TICKET_ISSUED",
      "ISSUANCE_FAILED",
    ].includes(order.status);
    const late =
      order.status === "EXPIRED" ||
      order.status === "PAYMENT_FAILED" ||
      order.status === "CANCELLED";

    let nextOrderStatus: string = "PAID";
    let ticketId: string | null = null;
    let unfulfilled = false;

    if (alreadyFulfilled || order.status === "PAID_UNFULFILLED") {
      nextOrderStatus = order.status;
      unfulfilled = order.status === "PAID_UNFULFILLED";
      await tx
        .update(payments)
        .set({
          status: "PAID",
          rawStatus: "Paid",
          settledAt: input.now,
          updatedAt: input.now,
        })
        .where(eq(payments.id, payment.id));

      if (!unfulfilled) {
        const [existingTicket] = await tx
          .select({ id: tickets.id })
          .from(tickets)
          .where(eq(tickets.orderId, order.id))
          .limit(1);
        ticketId = existingTicket?.id ?? null;
      }

      return {
        invoiceStatus: "Paid" as const,
        orderStatus: nextOrderStatus,
        changed: order.status === "PAID",
        ticketId,
        late: false,
        unfulfilled,
      };
    }

    // Reserve -> sold for a normal payment. A late payment must check remaining
    // capacity because the reservation was already released.
    if (late) {
      const sold = await tx
        .update(ticketTypes)
        .set({
          sold: sql`${ticketTypes.sold} + 1`,
          version: sql`${ticketTypes.version} + 1`,
          updatedAt: input.now,
        })
        .where(
          and(
            eq(ticketTypes.id, order.ticketTypeId),
            sql`${ticketTypes.capacity} - ${ticketTypes.sold} >= 1`,
          ),
        )
        .returning({ id: ticketTypes.id });

      if (sold.length === 0) {
        nextOrderStatus = "PAID_UNFULFILLED";
        unfulfilled = true;
      }
    } else {
      const converted = await tx
        .update(ticketTypes)
        .set({
          reserved: sql`${ticketTypes.reserved} - 1`,
          sold: sql`${ticketTypes.sold} + 1`,
          version: sql`${ticketTypes.version} + 1`,
          updatedAt: input.now,
        })
        .where(
          and(
            eq(ticketTypes.id, order.ticketTypeId),
            sql`${ticketTypes.reserved} >= 1`,
          ),
        )
        .returning({ id: ticketTypes.id });

      if (converted.length === 0) {
        // The reservation counter is inconsistent. Do not silently oversell.
        throw new PaymentError(
          "PAYMENT_MISMATCH",
          "Ticket inventory reservation is inconsistent.",
        );
      }
    }

    await tx
      .update(orders)
      .set({
        status: nextOrderStatus,
        paidAt: input.now,
        updatedAt: input.now,
      })
      .where(eq(orders.id, order.id));

    await tx
      .update(payments)
      .set({
        status: "PAID",
        rawStatus: "Paid",
        settledAt: input.now,
        updatedAt: input.now,
      })
      .where(eq(payments.id, payment.id));

    if (!unfulfilled) {
      const [existingTicket] = await tx
        .select({ id: tickets.id })
        .from(tickets)
        .where(eq(tickets.orderId, order.id))
        .limit(1);

      if (existingTicket) {
        ticketId = existingTicket.id;
      } else {
        const [ticket] = await tx
          .insert(tickets)
          .values({
            orderId: order.id,
            eventId: order.eventId,
            ticketTypeId: order.ticketTypeId,
            serial: 1,
            ticketUid: randomBytes(32),
            status: "PENDING_ISSUANCE",
            recipientAddress: order.recipientAddress,
            recipientLockHash: order.recipientLockHash,
            createdAt: input.now,
            updatedAt: input.now,
          })
          .returning({ id: tickets.id });

        if (!ticket) {
          throw new Error("Ticket insert returned no row.");
        }
        ticketId = ticket.id;

        await enqueueJob(tx as unknown as Database, {
          type: "ISSUE_TICKET",
          payload: { ticketId: ticket.id, orderId: order.id },
          dedupeKey: `issue:${ticket.id}`,
        });
      }
    }

    return {
      invoiceStatus: "Paid" as const,
      orderStatus: nextOrderStatus,
      changed: true,
      ticketId,
      late,
      unfulfilled,
    };
  });
}

/** Load an order and its payment for status endpoints and reconciliation. */
export async function getOrderWithPayment(
  db: Database,
  orderId: string,
): Promise<{ order: OrderRow; payment: PaymentRow | null }> {
  if (!UUID_PATTERN.test(orderId)) {
    throw new PaymentError("INVALID_PAYMENT_INPUT", "orderId must be a UUID.");
  }
  const [order] = await db
    .select()
    .from(orders)
    .where(eq(orders.id, orderId))
    .limit(1);
  if (!order) {
    throw new PaymentError("PAYMENT_NOT_FOUND", "Order was not found.");
  }
  const [payment] = await db
    .select()
    .from(payments)
    .where(eq(payments.orderId, order.id))
    .limit(1);
  return { order, payment: payment ?? null };
}

/**
 * Cancel an unpaid invoice so an abandoned reservation can be released. Returns
 * the observed terminal status; already-terminal invoices are not an error.
 */
export async function cancelInvoice(
  merchant: MerchantClientPort,
  paymentHash: string,
): Promise<MerchantInvoiceStatus> {
  if (!HASH_PATTERN.test(paymentHash)) {
    throw new PaymentError(
      "INVALID_PAYMENT_INPUT",
      "paymentHash must be 32-byte hex.",
    );
  }
  return merchant.cancelInvoice(paymentHash);
}
