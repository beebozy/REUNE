// Wallet session authentication routes (ADR-0004).

import type { FastifyInstance } from "fastify";

import {
  authenticateSession,
  createLoginChallenge,
  isAuthSessionError,
  revokeSession,
  verifyLogin,
} from "../auth/session.js";
import type { Database } from "../db/client.js";

interface Deps {
  db: Database;
}

export function registerAuthRoutes(app: FastifyInstance, deps: Deps) {
  app.post<{ Body: { address?: unknown; lockHash?: unknown } }>(
    "/api/auth/challenge",
    async (request, reply) => {
      try {
        const challenge = await createLoginChallenge(deps.db, {
          address: request.body?.address,
          lockHash: request.body?.lockHash,
        });
        return reply.code(201).send(challenge);
      } catch (error) {
        if (isAuthSessionError(error)) {
          return reply
            .code(error.statusCode)
            .send({ error: error.code, message: error.message });
        }
        request.log.error({ err: error }, "auth challenge failed");
        return reply.code(500).send({ error: "auth_unavailable" });
      }
    },
  );

  app.post<{ Body: Record<string, unknown> }>(
    "/api/auth/verify",
    async (request, reply) => {
      try {
        const body = request.body ?? {};
        const session = await verifyLogin(deps.db, {
          address: body.address,
          lockHash: body.lockHash,
          nonce: body.nonce,
          signature: body.signature,
        });
        return reply.code(200).send(session);
      } catch (error) {
        if (isAuthSessionError(error)) {
          return reply
            .code(error.statusCode)
            .send({ error: error.code, message: error.message });
        }
        request.log.error({ err: error }, "auth verify failed");
        return reply.code(500).send({ error: "auth_unavailable" });
      }
    },
  );

  app.get("/api/auth/me", async (request, reply) => {
    try {
      const session = await authenticateSession(
        deps.db,
        request.headers.authorization,
      );
      return {
        user: session.user,
        expiresAt: session.expiresAt.toISOString(),
      };
    } catch (error) {
      if (isAuthSessionError(error)) {
        return reply
          .code(error.statusCode)
          .send({ error: error.code, message: error.message });
      }
      request.log.error({ err: error }, "auth me failed");
      return reply.code(500).send({ error: "auth_unavailable" });
    }
  });

  app.post("/api/auth/logout", async (request, reply) => {
    try {
      const session = await authenticateSession(
        deps.db,
        request.headers.authorization,
      );
      await revokeSession(deps.db, session.sessionId);
      return { ok: true };
    } catch (error) {
      if (isAuthSessionError(error)) {
        return reply
          .code(error.statusCode)
          .send({ error: error.code, message: error.message });
      }
      request.log.error({ err: error }, "auth logout failed");
      return reply.code(500).send({ error: "auth_unavailable" });
    }
  });
}
