// Public event discovery routes.

import type { FastifyInstance } from "fastify";

import type { Database } from "../db/client.js";
import {
  getPublishedEvent,
  listPublishedEvents,
} from "../events/service.js";

interface Deps {
  db: Database;
}

export function registerEventRoutes(app: FastifyInstance, deps: Deps) {
  app.get("/api/events", async (_request, reply) => {
    try {
      const events = await listPublishedEvents(deps.db);
      return { events };
    } catch (error) {
      app.log.error({ err: error }, "event listing failed");
      return reply.code(503).send({ error: "events_unavailable" });
    }
  });

  app.get<{ Params: { idOrSlug: string } }>(
    "/api/events/:idOrSlug",
    async (request, reply) => {
      try {
        const event = await getPublishedEvent(deps.db, request.params.idOrSlug);
        if (!event) {
          return reply.code(404).send({ error: "EVENT_NOT_FOUND" });
        }
        return { event };
      } catch (error) {
        app.log.error({ err: error }, "event lookup failed");
        return reply.code(503).send({ error: "events_unavailable" });
      }
    },
  );
}
