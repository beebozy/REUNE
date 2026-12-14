// Job handlers owned by the API process.
//
// `EXPIRE_RESERVATION` releases held inventory only after confirming that the
// invoice cannot settle. `RECONCILE_PAYMENT` polls the merchant worker as a
// backstop for missed node events. Both are idempotent and safe to retry.
//
// Ticket issuance is intentionally not handled here: that belongs to the issuer
// worker, which is the only process allowed to hold the CKB issuer key.

import { and, eq, sql } from "drizzle-orm";

import type { Database } from "../db/client.js";
import { orders, payments, ticketTypes } from "../db/schema.js";
import {
  enqueueJob,
  jobPayloadString,
} from "./repository.js";
import type { ClaimedJob, JobHandler, JobType } from "./types.js";
import type { MerchantClientPort } from "../merchant/types.js";
import { verifyAndSettlePayment } from "../payments/service.js";

const EXTEND_ON_RECEIVED_MS = 5 * 60 * 1000;
const DEFAULT_POLL_INTERVAL_MS = 15 * 1000;
const DEFAULT_RECEIVED_GRACE_MS = 30 * 60 * 1000;

export interface JobHandlerDeps {
  db: Database;
  merchant: MerchantClientPort;
  udtEnabled: boolean;
  now?: () => Date;
  pollIntervalMs?: number;
  receivedGraceMs?: number;
}

interface ReleaseResult {
  released: boolean;
  reason?: "not_active" | "settlement_possible";
}

async function releaseOrderReservation(
  db: Database,
  orderId: string,
  options: {
    now: Date;
    paymentStatus?: "EXPIRED" | "CANCELLED";
  },
): Promise<ReleaseResult> {
  return db.transaction(async (tx) => {
    const [order] = await tx
      .select()
      .from(orders)
      .where(eq(orders.id, orderId))
      .for("update")
      .limit(1);
    if (!order) return { released: false, reason: "not_active" };

    if (!["RESERVED", "PAYMENT_PENDING"].includes(order.status)) {
      return { released: false, reason: "not_active" };
    }

    const [payment] = await tx
      .select()
      .from(payments)
      .where(eq(payments.orderId, order.id))
      .for("update")
      .limit(1);

    if (payment && (payment.status === "RECEIVED" || payment.status === "PAID")) {
      // Never release inventory while settlement is still possible.
      return { released: false, reason: "settlement_possible" };
    }

    const released = await tx
      .update(ticketTypes)
      .set({
        reserved: sql`${ticketTypes.reserved} - 1`,
        version: sql`${ticketTypes.version} + 1`,
        updatedAt: options.now,
      })
      .where(
        and(
          eq(ticketTypes.id, order.ticketTypeId),
          sql`${ticketTypes.reserved} >= 1`,
        ),
      )
      .returning({ id: ticketTypes.id });

    if (released.length === 0) {
      throw new Error(
        `Order ${order.id} is active but its ticket type has no reservation to release.`,
      );
    }

    await tx
      .update(orders)
      .set({
        status: "EXPIRED",
        closedAt: options.now,
        updatedAt: options.now,
      })
      .where(eq(orders.id, order.id));

    if (payment && options.paymentStatus) {
      await tx
        .update(payments)
        .set({
          status: options.paymentStatus,
          rawStatus:
            options.paymentStatus === "EXPIRED" ? "Expired" : "Cancelled",
          updatedAt: options.now,
        })
        .where(
          and(
            eq(payments.id, payment.id),
            sql`${payments.status} in ('OPEN','RECEIVED')`,
          ),
        );
    }

    return { released: true };
  });
}

async function scheduleReservationExpiry(
  db: Database,
  orderId: string,
  runAt: Date,
): Promise<void> {
  // The running job may itself be the job for this deadline (an early wake-up);
  // include the scheduling time so it cannot dedupe against itself. Duplicate
  // expiry checks are harmless because release is guarded by order status.
  await enqueueJob(db, {
    type: "EXPIRE_RESERVATION",
    payload: { orderId },
    dedupeKey: `expire:${orderId}:${runAt.getTime()}:${Date.now()}`,
    runAt,
  });
}

async function scheduleReconcile(
  db: Database,
  paymentHash: string,
  runAt: Date,
): Promise<void> {
  await enqueueJob(db, {
    type: "RECONCILE_PAYMENT",
    payload: { paymentHash },
    dedupeKey: `reconcile:${paymentHash}:${runAt.getTime()}`,
    runAt,
  });
}

function requireOrderId(job: ClaimedJob): string {
  const orderId = jobPayloadString(job.payload, "orderId");
  if (!orderId) {
    throw new Error(`Job ${job.id} is missing its orderId payload.`);
  }
  return orderId;
}

function requirePaymentHash(job: ClaimedJob): string {
  const paymentHash = jobPayloadString(job.payload, "paymentHash");
  if (!paymentHash) {
    throw new Error(`Job ${job.id} is missing its paymentHash payload.`);
  }
  return paymentHash;
}

export function createExpireReservationHandler(
  deps: JobHandlerDeps,
): JobHandler {
  const now = deps.now ?? (() => new Date());
  return async (job) => {
    const orderId = requireOrderId(job);
    const at = now();

    const [order] = await deps.db
      .select()
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);
    if (!order) return;
    if (!["RESERVED", "PAYMENT_PENDING"].includes(order.status)) return;

    if (order.reservationExpiresAt.getTime() > at.getTime()) {
      // The reservation was extended after this check was scheduled.
      await scheduleReservationExpiry(
        deps.db,
        order.id,
        order.reservationExpiresAt,
      );
      return;
    }

    if (!order.paymentHash) {
      await releaseOrderReservation(deps.db, order.id, { now: at });
      return;
    }

    let state;
    try {
      state = await deps.merchant.getInvoice(order.paymentHash);
    } catch (error) {
      // If the worker or node cannot prove the invoice's state, keep the
      // reservation and retry. Releasing here could free inventory that still
      // settles. The job becomes DEAD after its attempt budget for an operator.
      throw error;
    }

    if (state.status === "Paid") {
      await verifyAndSettlePayment(deps.db, deps.merchant, {
        paymentHash: order.paymentHash,
        udtEnabled: deps.udtEnabled,
        now: at,
      });
      return;
    }

    if (state.status === "Received") {
      const graceMs = deps.receivedGraceMs ?? DEFAULT_RECEIVED_GRACE_MS;
      const invoiceDeadline = order.invoiceExpiresAt?.getTime() ?? at.getTime();
      if (at.getTime() > invoiceDeadline + graceMs) {
        throw new Error(
          `Invoice ${order.paymentHash} has been Received past the settlement grace period.`,
        );
      }
      const extended = new Date(at.getTime() + EXTEND_ON_RECEIVED_MS);
      await verifyAndSettlePayment(deps.db, deps.merchant, {
        paymentHash: order.paymentHash,
        udtEnabled: deps.udtEnabled,
        now: at,
      });
      await deps.db
        .update(orders)
        .set({ reservationExpiresAt: extended, updatedAt: at })
        .where(
          and(
            eq(orders.id, order.id),
            sql`${orders.status} in ('RESERVED','PAYMENT_PENDING')`,
          ),
        );
      await scheduleReservationExpiry(deps.db, order.id, extended);
      await scheduleReconcile(
        deps.db,
        order.paymentHash,
        new Date(at.getTime() + (deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS)),
      );
      return;
    }

    if (state.status === "Open") {
      // The invoice is still payable. Cancel it first; only release inventory
      // after the node confirms cancellation.
      await deps.merchant.cancelInvoice(order.paymentHash);
      await releaseOrderReservation(deps.db, order.id, {
        now: at,
        paymentStatus: "CANCELLED",
      });
      return;
    }

    // Expired or Cancelled: the invoice can no longer settle.
    await releaseOrderReservation(deps.db, order.id, {
      now: at,
      paymentStatus: state.status === "Expired" ? "EXPIRED" : "CANCELLED",
    });
  };
}

export function createReconcilePaymentHandler(
  deps: JobHandlerDeps,
): JobHandler {
  const now = deps.now ?? (() => new Date());
  const pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;

  return async (job) => {
    const paymentHash = requirePaymentHash(job);
    const at = now();

    const result = await verifyAndSettlePayment(deps.db, deps.merchant, {
      paymentHash,
      udtEnabled: deps.udtEnabled,
      now: at,
    });

    if (result.invoiceStatus === "Paid") return;
    if (
      ["PAID", "TICKET_ISSUED", "ISSUANCE_FAILED", "PAID_UNFULFILLED", "EXPIRED", "PAYMENT_FAILED", "CANCELLED"].includes(
        result.orderStatus,
      )
    ) {
      return;
    }

    const [order] = await deps.db
      .select()
      .from(orders)
      .where(eq(orders.paymentHash, paymentHash))
      .limit(1);
    if (!order) return;

    if (result.invoiceStatus === "Open") {
      // Past the invoice deadline the expiry handler owns cancellation. Stop
      // polling so an abandoned invoice does not chain jobs forever.
      if (order.invoiceExpiresAt && at.getTime() > order.invoiceExpiresAt.getTime()) {
        return;
      }
    } else if (result.invoiceStatus === "Received") {
      const graceMs = deps.receivedGraceMs ?? DEFAULT_RECEIVED_GRACE_MS;
      const deadline = order.invoiceExpiresAt?.getTime() ?? at.getTime();
      if (at.getTime() > deadline + graceMs) {
        throw new Error(
          `Invoice ${paymentHash} has been Received past the settlement grace period.`,
        );
      }
    } else {
      return;
    }

    await scheduleReconcile(
      deps.db,
      paymentHash,
      new Date(at.getTime() + pollIntervalMs),
    );
  };
}

export function createJobHandlers(
  deps: JobHandlerDeps,
): Partial<Record<JobType, JobHandler>> {
  return {
    EXPIRE_RESERVATION: createExpireReservationHandler(deps),
    RECONCILE_PAYMENT: createReconcilePaymentHandler(deps),
  };
}
