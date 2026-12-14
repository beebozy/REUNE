import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";

import type { Database } from "../db/client.js";
import { tickets } from "../db/schema.js";

interface Deps {
  db: Database;
  checkinToken: string | null;
}

export function registerTicketRoutes(app: FastifyInstance, deps: Deps) {
  app.get<{ Params: { id: string } }>(
    "/api/tickets/:id",
    async (request, reply) => {
      const [ticket] = await deps.db.select().from(tickets).where(eq(tickets.id, request.params.id)).limit(1);
      if (!ticket) return reply.code(404).send({ error: "TICKET_NOT_FOUND" });
      return { ticket: serializeTicket(ticket) };
    },
  );

  // Staff check-in (MVP): bearer token + ticket id. Local single-use admission.
  // On-chain live-cell ownership verification can be added after issuance wiring.
  app.post<{ Params: { id: string } }>(
    "/api/tickets/:id/check-in",
    async (request, reply) => {
      if (!deps.checkinToken) return reply.code(503).send({ error: "checkin_not_configured" });
      const auth = request.headers.authorization;
      if (auth !== `Bearer ${deps.checkinToken}`) return reply.code(401).send({ error: "unauthorized" });

      const now = new Date();
      const [updated] = await deps.db
        .update(tickets)
        .set({ status: "CHECKED_IN", checkedInAt: now, updatedAt: now })
        .where(and(eq(tickets.id, request.params.id), eq(tickets.status, "ISSUED")))
        .returning();
      if (updated) return { ok: true, ticketId: updated.id, checkedInAt: now.toISOString() };

      const [ticket] = await deps.db.select().from(tickets).where(eq(tickets.id, request.params.id)).limit(1);
      if (!ticket) return reply.code(404).send({ error: "TICKET_NOT_FOUND" });
      if (ticket.status === "CHECKED_IN") return reply.code(409).send({ error: "ALREADY_CHECKED_IN", checkedInAt: ticket.checkedInAt?.toISOString() ?? null });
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
    ckbOutpointTxHash: ticket.ckbOutpointTxHash ? `0x${Buffer.from(ticket.ckbOutpointTxHash).toString("hex")}` : null,
    createdAt: ticket.createdAt.toISOString(),
    updatedAt: ticket.updatedAt.toISOString(),
    issuedAt: ticket.issuedAt?.toISOString() ?? null,
    checkedInAt: ticket.checkedInAt?.toISOString() ?? null,
    cancelledAt: ticket.cancelledAt?.toISOString() ?? null,
  };
}
