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

app.get("/api/health", async () => ({ ok: true }));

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
