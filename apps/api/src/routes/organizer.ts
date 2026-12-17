// Organizer event management routes. Requires a wallet session whose lock hash
// is on the organizer_wallets allowlist.

import type { FastifyInstance, FastifyReply } from "fastify";

import {
  authenticateSession,
  isAuthSessionError,
  type AuthenticatedSession,
} from "../auth/session.js";
import type { Database } from "../db/client.js";
import {
  createOrganizerEvent,
  getOrganizerEvent,
  isOrganizerError,
  listOrganizerEvents,
  OrganizerError,
  updateOrganizerEvent,
  type OrganizerEventInput,
} from "../events/organizer.js";

interface Deps {
  db: Database;
}

async function requireOrganizer(
  db: Database,
  authorization: string | undefined,
): Promise<AuthenticatedSession> {
  const session = await authenticateSession(db, authorization);
  if (!session.user.isOrganizer) {
    throw new OrganizerError(
      "ORGANIZER_FORBIDDEN",
      "This wallet is not on the organizer allowlist.",
    );
  }
  return session;
}

function handleError(error: unknown, reply: FastifyReply) {
  if (isAuthSessionError(error)) {
    return reply
      .code(error.statusCode)
      .send({ error: error.code, message: error.message });
  }
  if (isOrganizerError(error)) {
    return reply
      .code(error.statusCode)
      .send({ error: error.code, message: error.message });
  }
  throw error;
}

export function registerOrganizerRoutes(app: FastifyInstance, deps: Deps) {
  app.get("/api/organizer/events", async (request, reply) => {
    try {
      const session = await requireOrganizer(
        deps.db,
        request.headers.authorization,
      );
      const events = await listOrganizerEvents(deps.db, session.user.id);
      return { events };
    } catch (error) {
      return handleError(error, reply);
    }
  });

  app.get<{ Params: { id: string } }>(
    "/api/organizer/events/:id",
    async (request, reply) => {
      try {
        const session = await requireOrganizer(
          deps.db,
          request.headers.authorization,
        );
        const event = await getOrganizerEvent(
          deps.db,
          session.user.id,
          request.params.id,
        );
        return { event };
      } catch (error) {
        return handleError(error, reply);
      }
    },
  );

  app.post<{ Body: OrganizerEventInput }>(
    "/api/organizer/events",
    async (request, reply) => {
      try {
        const session = await requireOrganizer(
          deps.db,
          request.headers.authorization,
        );
        const event = await createOrganizerEvent(
          deps.db,
          session.user.id,
          request.body ?? {},
        );
        return reply.code(201).send({ event });
      } catch (error) {
        if (!isAuthSessionError(error) && !isOrganizerError(error)) {
          request.log.error({ err: error }, "organizer event create failed");
          return reply.code(500).send({ error: "event_create_failed" });
        }
        return handleError(error, reply);
      }
    },
  );

  app.patch<{ Params: { id: string }; Body: OrganizerEventInput }>(
    "/api/organizer/events/:id",
    async (request, reply) => {
      try {
        const session = await requireOrganizer(
          deps.db,
          request.headers.authorization,
        );
        const event = await updateOrganizerEvent(
          deps.db,
          session.user.id,
          request.params.id,
          request.body ?? {},
        );
        return { event };
      } catch (error) {
        if (!isAuthSessionError(error) && !isOrganizerError(error)) {
          request.log.error({ err: error }, "organizer event update failed");
          return reply.code(500).send({ error: "event_update_failed" });
        }
        return handleError(error, reply);
      }
    },
  );
}
