import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";

import type { Database } from "../db/client.js";
import { events, tickets } from "../db/schema.js";
import type { TicketChainReader } from "../ticket/chain.js";
import { bytesToHex, hexToBytes } from "../ticket/payload.js";
import { createQrToken, QrTokenError, verifyQrToken } from "../ticket/qr.js";
import {
  isTicketVerificationRequestError,
  verifyTicketRecord,
} from "../ticket/verification.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Deps {
  db: Database;
  checkinToken: string | null;
  chainReader?: TicketChainReader;
  qrSecret?: string | null;
  minConfirmations?: number;
}

function hasStaffToken(authorization: string | undefined, expected: string | null): boolean {
  return Boolean(expected) && authorization === `Bearer ${expected}`;
}

export function registerTicketRoutes(app: FastifyInstance, deps: Deps) {
  app.get<{ Params: { id: string } }>(
    "/api/tickets/:id",
    async (request, reply) => {
      if (!UUID_PATTERN.test(request.params.id)) {
        return reply.code(400).send({ error: "INVALID_TICKET_ID" });
      }
      const [ticket] = await deps.db
        .select()
        .from(tickets)
        .where(eq(tickets.id, request.params.id))
        .limit(1);
      if (!ticket) return reply.code(404).send({ error: "TICKET_NOT_FOUND" });
      return { ticket: serializeTicket(ticket) };
    },
  );

  // On-chain verification: combines the ledger record with the live CKB Cell
  // and returns the official-ticket predicate result.
  app.get<{ Params: { id: string } }>(
    "/api/tickets/:id/verification",
    async (request, reply) => {
      if (!deps.chainReader) {
        return reply.code(503).send({ error: "ticket_verification_not_configured" });
      }
      try {
        const result = await verifyTicketRecord(deps.db, deps.chainReader, {
          ticketId: request.params.id,
          minConfirmations: deps.minConfirmations ?? 3,
        });
        return result;
      } catch (error) {
        if (isTicketVerificationRequestError(error)) {
          return reply
            .code(error.statusCode)
            .send({ error: error.code, message: error.message });
        }
        request.log.error({ err: error }, "ticket verification failed");
        return reply.code(502).send({ error: "ticket_verification_failed" });
      }
    },
  );

  // Mint the static server-signed admission token embedded in the ticket QR.
  app.post<{ Params: { id: string } }>(
    "/api/tickets/:id/qr",
    async (request, reply) => {
      if (!UUID_PATTERN.test(request.params.id)) {
        return reply.code(400).send({ error: "INVALID_TICKET_ID" });
      }
      if (!deps.qrSecret) {
        return reply.code(503).send({ error: "qr_not_configured" });
      }
      const [ticket] = await deps.db
        .select()
        .from(tickets)
        .where(eq(tickets.id, request.params.id))
        .limit(1);
      if (!ticket) return reply.code(404).send({ error: "TICKET_NOT_FOUND" });
      if (ticket.status !== "ISSUED" && ticket.status !== "CHECKED_IN") {
        return reply.code(409).send({
          error: "TICKET_NOT_ADMISSIBLE",
          status: ticket.status,
        });
      }
      const [event] = await deps.db
        .select()
        .from(events)
        .where(eq(events.id, ticket.eventId))
        .limit(1);
      if (!event) {
        return reply.code(404).send({ error: "EVENT_NOT_FOUND" });
      }

      const nowSeconds = Math.floor(Date.now() / 1000);
      const expiresAt = Math.max(
        Math.floor(event.endsAt.getTime() / 1000) + 24 * 60 * 60,
        nowSeconds + 60 * 60,
      );
      const token = createQrToken({
        ticketUid: bytesToHex(ticket.ticketUid).toLowerCase(),
        eventId: ticket.eventId,
        orderId: ticket.orderId,
        expiresAt,
        secret: deps.qrSecret,
      });
      return {
        ticketId: ticket.id,
        token,
        expiresAt: new Date(expiresAt * 1000).toISOString(),
      };
    },
  );

  // Staff check-in by signed QR token. Static signed token + one-time redemption
  // (ADR-0008): verifies signature, expiry, event/order/ticket binding, state.
  app.post<{ Body: { token?: unknown } }>(
    "/api/check-in",
    async (request, reply) => {
      if (!deps.checkinToken) {
        return reply.code(503).send({ error: "checkin_not_configured" });
      }
      if (!hasStaffToken(request.headers.authorization, deps.checkinToken)) {
        return reply.code(401).send({ error: "unauthorized" });
      }
      if (!deps.qrSecret) {
        return reply.code(503).send({ error: "qr_not_configured" });
      }
      const token = request.body?.token;
      if (typeof token !== "string" || token.trim() === "") {
        return reply.code(400).send({ error: "INVALID_TOKEN" });
      }

      let payload;
      try {
        payload = verifyQrToken(token.trim(), { secret: deps.qrSecret });
      } catch (error) {
        if (error instanceof QrTokenError) {
          const status = error.code === "INVALID_SIGNATURE" || error.code === "TOKEN_EXPIRED"
            ? 401
            : 400;
          return reply.code(status).send({ error: error.code, message: error.message });
        }
        throw error;
      }

      const [ticket] = await deps.db
        .select()
        .from(tickets)
        .where(
          eq(
            tickets.ticketUid,
            hexToBytes(payload.ticket_uid),
          ),
        )
        .limit(1);
      if (!ticket) {
        return reply.code(404).send({ error: "TICKET_NOT_FOUND" });
      }
      if (
        ticket.eventId.toLowerCase() !== payload.event_id ||
        ticket.orderId.toLowerCase() !== payload.order_id
      ) {
        return reply
          .code(409)
          .send({ error: "TICKET_TOKEN_MISMATCH", message: "QR token does not match this ticket." });
      }

      const now = new Date();
      const [updated] = await deps.db
        .update(tickets)
        .set({ status: "CHECKED_IN", checkedInAt: now, updatedAt: now })
        .where(and(eq(tickets.id, ticket.id), eq(tickets.status, "ISSUED")))
        .returning();
      if (updated) {
        return {
          ok: true,
          ticketId: updated.id,
          eventId: updated.eventId,
          checkedInAt: now.toISOString(),
          ticket: serializeTicket(updated),
        };
      }

      if (ticket.status === "CHECKED_IN") {
        return reply.code(409).send({
          error: "ALREADY_CHECKED_IN",
          checkedInAt: ticket.checkedInAt?.toISOString() ?? null,
        });
      }
      return reply.code(409).send({
        error: "TICKET_NOT_ADMISSIBLE",
        status: ticket.status,
      });
    },
  );

  // Staff check-in (MVP): bearer token + ticket id. Local single-use admission.
  app.post<{ Params: { id: string } }>(
    "/api/tickets/:id/check-in",
    async (request, reply) => {
      if (!deps.checkinToken) return reply.code(503).send({ error: "checkin_not_configured" });
      if (!hasStaffToken(request.headers.authorization, deps.checkinToken)) {
        return reply.code(401).send({ error: "unauthorized" });
      }
      if (!UUID_PATTERN.test(request.params.id)) {
        return reply.code(400).send({ error: "INVALID_TICKET_ID" });
      }

      const now = new Date();
      const [updated] = await deps.db
        .update(tickets)
        .set({ status: "CHECKED_IN", checkedInAt: now, updatedAt: now })
        .where(and(eq(tickets.id, request.params.id), eq(tickets.status, "ISSUED")))
        .returning();
      if (updated) return { ok: true, ticketId: updated.id, checkedInAt: now.toISOString() };

      const [ticket] = await deps.db
        .select()
        .from(tickets)
        .where(eq(tickets.id, request.params.id))
        .limit(1);
      if (!ticket) return reply.code(404).send({ error: "TICKET_NOT_FOUND" });
      if (ticket.status === "CHECKED_IN") {
        return reply.code(409).send({
          error: "ALREADY_CHECKED_IN",
          checkedInAt: ticket.checkedInAt?.toISOString() ?? null,
        });
      }
      return reply.code(409).send({ error: "TICKET_NOT_ADMISSIBLE", status: ticket.status });
    },
  );
}

function serializeTicket(ticket: typeof tickets.$inferSelect) {
  return {
    ...ticket,
    ticketUid: `0x${Buffer.from(ticket.ticketUid).toString("hex")}`,
    recipientLockHash: `0x${Buffer.from(ticket.recipientLockHash).toString("hex")}`,
    typeCodeHash: ticket.typeCodeHash ? `0x${Buffer.from(ticket.typeCodeHash).toString("hex")}` : null,
    typeArgs: ticket.typeArgs ? `0x${Buffer.from(ticket.typeArgs).toString("hex")}` : null,
    issuanceTxHash: ticket.issuanceTxHash ? `0x${Buffer.from(ticket.issuanceTxHash).toString("hex")}` : null,
    ckbOutpointTxHash: ticket.ckbOutpointTxHash
      ? `0x${Buffer.from(ticket.ckbOutpointTxHash).toString("hex")}`
      : null,
    createdAt: ticket.createdAt.toISOString(),
    updatedAt: ticket.updatedAt.toISOString(),
    issuedAt: ticket.issuedAt?.toISOString() ?? null,
    checkedInAt: ticket.checkedInAt?.toISOString() ?? null,
    cancelledAt: ticket.cancelledAt?.toISOString() ?? null,
  };
}
