import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";

import { isAssetNetwork } from "../assets/asset.js";
import { isAssetError } from "../assets/errors.js";
import { AuthError, verifySignedCheckoutIntent, type SignedCheckoutRequest } from "../auth/signed-intent.js";
import type { Database } from "../db/client.js";
import { orders, payments, tickets, users } from "../db/schema.js";
import { isOrderError } from "../orders/errors.js";
import { createOrder, getOrder } from "../orders/service.js";
import { MerchantClient } from "../merchant/client.js";
import { MerchantClientError } from "../merchant/client.js";
import { isPaymentError } from "../payments/errors.js";
import { createInvoiceForOrder, verifyAndSettlePayment } from "../payments/service.js";

interface Deps {
  db: Database;
  merchant: MerchantClient;
  udtEnabled: boolean;
}

function badRequest(message: string) {
  return { error: "invalid_request", message };
}

async function getOrCreateUser(db: Database, address: string, lockHash: Uint8Array) {
  const [existing] = await db.select().from(users).where(eq(users.primaryLockHash, lockHash)).limit(1);
  if (existing) return existing;
  const [created] = await db
    .insert(users)
    .values({ primaryAddress: address, primaryLockHash: lockHash })
    .onConflictDoNothing()
    .returning();
  if (created) return created;
  const [again] = await db.select().from(users).where(eq(users.primaryLockHash, lockHash)).limit(1);
  if (!again) throw new Error("Failed to create user");
  return again;
}

export function registerCheckoutRoutes(app: FastifyInstance, deps: Deps) {
  app.post<{ Body: SignedCheckoutRequest & { idempotencyKey: string } }>(
    "/api/orders",
    async (request, reply) => {
      const body = request.body as any;
      try {
        if (!isAssetNetwork(body?.intent?.network)) return reply.code(400).send(badRequest("Invalid network."));
        const { userIdLockHash, address } = await verifySignedCheckoutIntent(body, body.intent.network);
        const user = await getOrCreateUser(deps.db, address, userIdLockHash);
        const intent = body.intent;
        const result = await createOrder(deps.db, {
          userId: user.id,
          network: intent.network,
          eventId: intent.eventId,
          ticketTypeId: intent.ticketTypeId,
          assetId: intent.assetId ?? null,
          recipientAddress: intent.recipientAddress,
          recipientLockHash: Buffer.from(intent.recipientLockHash.slice(2), "hex"),
          checkoutIntent: intent as unknown as Record<string, unknown>,
          checkoutSignature: JSON.stringify(body.signature),
          checkoutNonce: intent.nonce,
          idempotencyKey: body.idempotencyKey,
          udtEnabled: deps.udtEnabled,
        });
        return reply.code(result.reused ? 200 : 201).send({
          order: serializeOrder(result.order),
          reused: result.reused,
        });
      } catch (error) {
        return handleError(error, reply);
      }
    },
  );

  app.post<{ Params: { id: string }; Body: SignedCheckoutRequest }>(
    "/api/orders/:id/invoice",
    async (request, reply) => {
      const body = request.body as any;
      try {
        if (!isAssetNetwork(body?.intent?.network)) return reply.code(400).send(badRequest("Invalid network."));
        const { userIdLockHash } = await verifySignedCheckoutIntent(body, body.intent.network);
        const user = await getOrCreateUser(deps.db, body.user.address, userIdLockHash);
        const order = await getOrder(deps.db, { orderId: request.params.id, userId: user.id });
        const created = await createInvoiceForOrder(deps.db, deps.merchant, {
          orderId: order.id,
          userId: user.id,
          udtEnabled: deps.udtEnabled,
        });
        return reply.code(created.reused ? 200 : 201).send({
          ...created,
          amountUnits: created.amountUnits.toString(),
          expiresAt: created.expiresAt.toISOString(),
        });
      } catch (error) {
        return handleError(error, reply);
      }
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/orders/:id",
    async (request, reply) => {
      try {
        const [order] = await deps.db.select().from(orders).where(eq(orders.id, request.params.id)).limit(1);
        if (!order) return reply.code(404).send({ error: "ORDER_NOT_FOUND" });
        const [payment] = await deps.db.select().from(payments).where(eq(payments.orderId, order.id)).limit(1);
        const [ticket] = await deps.db.select().from(tickets).where(eq(tickets.orderId, order.id)).limit(1);
        return {
          order: serializeOrder(order),
          payment: payment ? serializePayment(payment) : null,
          ticket: ticket ? serializeTicket(ticket) : null,
        };
      } catch (error) {
        return handleError(error, reply);
      }
    },
  );

  // Manual refresh/payment verification (MVP). Authoritative only on merchant Paid.
  app.post<{ Params: { paymentHash: string } }>(
    "/api/payments/:paymentHash/refresh",
    async (request, reply) => {
      try {
        const result = await verifyAndSettlePayment(deps.db, deps.merchant, {
          paymentHash: request.params.paymentHash,
          udtEnabled: deps.udtEnabled,
        });
        return { ...result };
      } catch (error) {
        return handleError(error, reply);
      }
    },
  );
}

function serializeOrder(order: typeof orders.$inferSelect) {
  return {
    ...order,
    unitPriceUnits: order.unitPriceUnits.toString(),
    totalUnits: order.totalUnits.toString(),
    recipientLockHash: `0x${Buffer.from(order.recipientLockHash).toString("hex")}`,
    reservationExpiresAt: order.reservationExpiresAt.toISOString(),
    invoiceExpiresAt: order.invoiceExpiresAt?.toISOString() ?? null,
    paidAt: order.paidAt?.toISOString() ?? null,
    closedAt: order.closedAt?.toISOString() ?? null,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
  };
}

function serializePayment(payment: typeof payments.$inferSelect) {
  return {
    ...payment,
    amountUnits: payment.amountUnits.toString(),
    udtArgs: payment.udtArgs ? `0x${Buffer.from(payment.udtArgs).toString("hex")}` : null,
    udtCodeHash: payment.udtCodeHash ? `0x${Buffer.from(payment.udtCodeHash).toString("hex")}` : null,
    settledAt: payment.settledAt?.toISOString() ?? null,
    createdAt: payment.createdAt.toISOString(),
    updatedAt: payment.updatedAt.toISOString(),
  };
}

function serializeTicket(ticket: typeof tickets.$inferSelect) {
  return {
    ...ticket,
    ticketUid: `0x${Buffer.from(ticket.ticketUid).toString("hex")}`,
    recipientLockHash: `0x${Buffer.from(ticket.recipientLockHash).toString("hex")}`,
    typeCodeHash: ticket.typeCodeHash ? `0x${Buffer.from(ticket.typeCodeHash).toString("hex")}` : null,
    typeArgs: ticket.typeArgs ? `0x${Buffer.from(ticket.typeArgs).toString("hex")}` : null,
    issuanceTxHash: ticket.issuanceTxHash ? `0x${Buffer.from(ticket.issuanceTxHash).toString("hex")}` : null,
    ckbOutpointTxHash: ticket.ckbOutpointTxHash ? `0x${Buffer.from(ticket.ckbOutpointTxHash).toString("hex")}` : null,
    createdAt: ticket.createdAt.toISOString(),
    updatedAt: ticket.updatedAt.toISOString(),
    issuedAt: ticket.issuedAt?.toISOString() ?? null,
    checkedInAt: ticket.checkedInAt?.toISOString() ?? null,
    cancelledAt: ticket.cancelledAt?.toISOString() ?? null,
  };
}

function handleError(error: unknown, reply: any) {
  if (error instanceof AuthError) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  if (isOrderError(error)) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  if (isPaymentError(error)) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  if (isAssetError(error)) return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  if (error instanceof MerchantClientError) {
    const status = error.code === "MERCHANT_UNAVAILABLE" || error.code === "MERCHANT_NODE_UNAVAILABLE" ? 503 : 409;
    return reply.code(status).send({ error: error.code, message: error.message, retryable: error.retryable });
  }
  throw error;
}
