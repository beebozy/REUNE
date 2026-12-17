// Reune API — privileged backend proxy.
//
// Why this service exists:
//   - The browser can prove tenant ownership, but only a server holding the LSP
//     operator Biscuit token may call `lsp_register_tenant`.
//   - The Fiber LSP RPC sends no CORS headers and rejects OPTIONS preflight, so a
//     browser cannot call it directly. The API proxies the browser's JSON-RPC
//     calls to the LSP, forwarding the tenant's bearer token and allow-listing
//     methods. This also avoids mixed-content when the web app is served over
//     HTTPS while the LSP is on a private host.
//
// This is a spike-level service: no user auth, no rate limiting, localhost by
// default. Harden it (auth, rate limiting, audit logging, TLS) before exposing it.

import { existsSync } from "node:fs";
import Fastify from "fastify";
import cors from "@fastify/cors";
import { debugRegisterTenant } from "fiber-lsp-sdk";
import type { RegisterLspTenantParams } from "fiber-lsp-sdk";

import { isAssetNetwork, isUdtEnabled } from "./assets/asset.js";
import { isAssetError } from "./assets/errors.js";
import { listEnabledAssets } from "./assets/repository.js";
import {
  closeDatabase,
  createDatabase,
  databaseUrlFromEnv,
} from "./db/client.js";
import { MerchantClient } from "./merchant/client.js";
import {
  clientKey,
  FixedWindowRateLimiter,
  matchRateLimitRule,
} from "./http/rate-limit.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerCheckoutRoutes } from "./routes/checkout.js";
import { registerEventRoutes } from "./routes/events.js";
import { registerOrganizerRoutes } from "./routes/organizer.js";
import { registerTicketRoutes } from "./routes/tickets.js";
import { JsonRpcCkbClient, RpcTicketChainReader } from "./ticket/chain.js";

// Load apps/api/.env when present (run from the package directory). Real
// environment variables still take precedence.
if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? "127.0.0.1";
const WEB_ORIGIN = process.env.WEB_ORIGIN ?? "http://localhost:5173";
const LSP_RPC_URL = process.env.LSP_RPC_URL ?? "http://127.0.0.1:8227";
const OPERATOR_TOKEN = process.env.OPERATOR_TOKEN?.trim();

if (!OPERATOR_TOKEN) {
  console.error(
    "OPERATOR_TOKEN is required (operator Biscuit token for lsp_register_tenant). " +
      "Copy apps/api/.env.example to apps/api/.env and fill it in.",
  );
  process.exit(1);
}

// The API must start without a database; `/api/assets` reports 503 instead.
// Constructing the client does not open a connection.
const DATABASE_URL = databaseUrlFromEnv();
const database = DATABASE_URL ? createDatabase(DATABASE_URL) : null;
const UDT_ENABLED = isUdtEnabled();

const MERCHANT_WORKER_URL = process.env.MERCHANT_WORKER_URL?.trim();
const MERCHANT_API_SECRET = process.env.MERCHANT_API_SECRET?.trim();
const merchant =
  MERCHANT_WORKER_URL && MERCHANT_API_SECRET
    ? new MerchantClient({ baseUrl: MERCHANT_WORKER_URL, apiSecret: MERCHANT_API_SECRET })
    : null;
const CHECKIN_TOKEN = process.env.CHECKIN_TOKEN?.trim() || null;
const QR_SIGNING_SECRET =
  process.env.QR_SIGNING_SECRET?.trim() ||
  (CHECKIN_TOKEN ? `reune-qr:${CHECKIN_TOKEN}` : null);
const CKB_RPC_URL =
  process.env.CKB_RPC_URL?.trim() || "https://testnet.ckb.dev/rpc";
const chainReader = new RpcTicketChainReader(
  new JsonRpcCkbClient({ url: CKB_RPC_URL }),
);

const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const COMPRESSED_PUBKEY = /^(?:02|03)[0-9a-fA-F]{64}$/;
const HEX_NUMBER = /^0x[0-9a-fA-F]{1,16}$/;

// Methods the browser SDK legitimately needs. Everything else (especially
// `lsp_register_tenant` and admin/LSP-management methods) is denied here.
const ALLOWED_LSP_METHODS = new Set<string>([
  "get_channel_signing_status",
  "get_invoice",
  "get_payment",
  "list_channels",
  "list_payments",
  "new_invoice",
  "open_channel_with_external_funding",
  "send_payment",
  "settle_invoice",
  "shutdown_channel",
  "submit_channel_signature",
  "submit_signed_funding_tx",
]);

/** Validate the untrusted browser payload before spending a privileged RPC call. */
function isRegisterParams(value: unknown): value is RegisterLspTenantParams {
  if (typeof value !== "object" || value === null) return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.root_signer_pubkey === "string" &&
    COMPRESSED_PUBKEY.test(p.root_signer_pubkey) &&
    typeof p.request_id === "string" &&
    HEX32.test(p.request_id) &&
    typeof p.signed_at === "string" &&
    HEX_NUMBER.test(p.signed_at) &&
    typeof p.signature === "string" &&
    p.signature.length > 0 &&
    p.signature.length <= 4096
  );
}

interface JsonRpcBody {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

const app = Fastify({
  logger: {
    redact: ["req.headers.authorization", "req.headers.cookie"],
  },
  bodyLimit: 64 * 1024,
});

await app.register(cors, {
  origin: WEB_ORIGIN,
  methods: ["GET", "POST"],
  allowedHeaders: ["content-type", "authorization"],
});

// Best-effort per-client rate limits for the public testnet deployment.
const RATE_LIMIT_ENABLED = process.env.RATE_LIMIT_ENABLED?.trim().toLowerCase() !== "false";
const rateLimiter = new FixedWindowRateLimiter();
if (RATE_LIMIT_ENABLED) {
  app.addHook("onRequest", async (request, reply) => {
    const path = (request.url ?? "/").split("?")[0] ?? "/";
    const rule = matchRateLimitRule(path);
    if (!rule) return;
    const decision = rateLimiter.consume(
      `${rule.prefix}:${clientKey(request)}`,
      rule,
    );
    reply.header("x-ratelimit-limit", String(decision.limit));
    reply.header("x-ratelimit-remaining", String(decision.remaining));
    if (!decision.allowed) {
      reply.header("retry-after", String(decision.retryAfterSeconds));
      return reply.code(429).send({
        error: "rate_limited",
        message: "Too many requests. Please try again shortly.",
        retryAfterSeconds: decision.retryAfterSeconds,
      });
    }
  });
}

app.get("/api/health", async () => ({ ok: true }));

// Enabled assets for the checkout/UI. Unknown or disabled assets are filtered
// out; the client never sees an asset it cannot actually pay with.
app.get<{ Querystring: { network?: string } }>(
  "/api/assets",
  async (request, reply) => {
    const network = request.query.network ?? "testnet";
    if (!isAssetNetwork(network)) {
      return reply.code(400).send({ error: "invalid_network" });
    }
    if (!database) {
      return reply.code(503).send({ error: "database_not_configured" });
    }

    try {
      const enabled = await listEnabledAssets(database.db, {
        network,
        udtEnabled: UDT_ENABLED,
      });
      return { network, udtEnabled: UDT_ENABLED, assets: enabled };
    } catch (error) {
      if (isAssetError(error)) {
        request.log.error({ err: error }, "asset listing rejected");
        return reply.code(error.statusCode).send({ error: error.code });
      }
      request.log.error({ err: error }, "asset listing failed");
      return reply.code(503).send({ error: "database_unavailable" });
    }
  },
);

if (database && merchant) {
  registerCheckoutRoutes(app, { db: database.db, merchant, udtEnabled: UDT_ENABLED });
} else {
  app.all("/api/orders*", async (_request, reply) => reply.code(503).send({ error: "checkout_not_configured" }));
  app.all("/api/payments*", async (_request, reply) => reply.code(503).send({ error: "checkout_not_configured" }));
}

if (database) {
  registerAuthRoutes(app, { db: database.db });
  registerEventRoutes(app, { db: database.db });
  registerOrganizerRoutes(app, { db: database.db });
  registerTicketRoutes(app, {
    db: database.db,
    checkinToken: CHECKIN_TOKEN,
    qrSecret: QR_SIGNING_SECRET,
    chainReader,
    minConfirmations: 3,
  });
} else {
  app.all("/api/auth*", async (_request, reply) => reply.code(503).send({ error: "database_not_configured" }));
  app.all("/api/events*", async (_request, reply) => reply.code(503).send({ error: "database_not_configured" }));
  app.all("/api/organizer*", async (_request, reply) => reply.code(503).send({ error: "database_not_configured" }));
  app.all("/api/tickets*", async (_request, reply) => reply.code(503).send({ error: "database_not_configured" }));
  app.all("/api/check-in", async (_request, reply) => reply.code(503).send({ error: "database_not_configured" }));
}

// Release the pool on graceful shutdown. Tests and short-lived processes also
// call `closeDatabase` directly.
app.addHook("onClose", async () => {
  if (database) {
    await closeDatabase(database);
  }
});

// OpenAI-style privileged registration: browser -> here -> LSP with operator token.
app.post("/api/tenants/register", async (request, reply) => {
  if (!isRegisterParams(request.body)) {
    return reply.code(400).send({ error: "invalid_params" });
  }

  try {
    const result = await debugRegisterTenant({
      rpcUrl: LSP_RPC_URL,
      token: OPERATOR_TOKEN,
      params: request.body,
    });
    return result;
  } catch (error) {
    // The underlying error may mention the token; never echo it to the client.
    request.log.error({ err: error }, "tenant registration failed");
    return reply.code(502).send({ error: "registration_failed" });
  }
});

// Tenant-scoped JSON-RPC proxy. Forwards the tenant token; never the operator token.
app.post("/api/lsp", async (request, reply) => {
  const body = request.body as JsonRpcBody | undefined;
  if (
    !body ||
    body.jsonrpc !== "2.0" ||
    typeof body.method !== "string" ||
    !ALLOWED_LSP_METHODS.has(body.method) ||
    !(typeof body.id === "number" || typeof body.id === "string")
  ) {
    return reply.code(400).send({ error: "method_not_allowed" });
  }

  const authorization = request.headers.authorization;
  if (!authorization) {
    return reply.code(401).send({ error: "missing_tenant_token" });
  }

  try {
    const upstream = await fetch(LSP_RPC_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization,
      },
      // Rebuild the body so only expected fields reach the LSP.
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: body.id,
        method: body.method,
        params: body.params ?? [],
      }),
      redirect: "error",
    });
    const text = await upstream.text();
    return reply.code(upstream.status).type("application/json").send(text);
  } catch (error) {
    request.log.error({ err: error }, "LSP proxy request failed");
    return reply.code(502).send({ error: "lsp_unreachable" });
  }
});

await app.listen({ port: PORT, host: HOST });
app.log.info(
  `Reune API listening on http://${HOST}:${PORT} ` +
    `(web origin: ${WEB_ORIGIN}, LSP: ${LSP_RPC_URL})`,
);
