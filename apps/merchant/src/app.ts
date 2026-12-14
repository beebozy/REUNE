// Internal merchant worker HTTP API.
//
// This server is loopback-only and authenticated with a shared secret. It is
// intentionally smaller than the public API: create/query/cancel an invoice and
// report readiness. It never exposes a preimage or wallet material.

import { timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyServerOptions } from "fastify";

import type {
  FiberCurrency,
  HashType,
  InvoiceState,
  InvoiceStatus,
  MerchantFiberPort,
  UdtTypeScript,
} from "./fiber/types.js";
import { FiberNodeError } from "./fiber/node-client.js";
import {
  InvoiceService,
  MerchantInvoiceError,
  type CreateInvoiceRequest,
} from "./invoices/service.js";

const HASH_PATTERN = /^0x[0-9a-f]{64}$/;
const DIGITS_PATTERN = /^[1-9]\d{0,39}$/;
const UDT_HASH_TYPES = new Set(["data", "data1", "data2", "type"]);

export interface MerchantAppDeps {
  apiSecret: string;
  currency: FiberCurrency;
  udtEnabled: boolean;
  expirySeconds: number;
  finalExpiryDeltaMs: number;
  fiber: MerchantFiberPort;
  invoices: InvoiceService;
  checkDatabase?: () => Promise<boolean>;
  logger?: FastifyServerOptions["logger"];
}

interface CreateInvoiceBody {
  orderId?: unknown;
  amountUnits?: unknown;
  currency?: unknown;
  description?: unknown;
  udtTypeScript?: unknown;
}

function constantTimeEquals(actual: string, expected: string): boolean {
  const actualBytes = Buffer.from(actual);
  const expectedBytes = Buffer.from(expected);
  if (actualBytes.length !== expectedBytes.length) return false;
  return timingSafeEqual(actualBytes, expectedBytes);
}

function parseUdtScript(value: unknown): UdtTypeScript | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object") {
    throw new MerchantInvoiceError(
      "INVALID_REQUEST",
      "udtTypeScript must be an object or null.",
    );
  }
  const script = value as Record<string, unknown>;
  if (
    typeof script.codeHash !== "string" ||
    typeof script.hashType !== "string" ||
    typeof script.args !== "string" ||
    !UDT_HASH_TYPES.has(script.hashType)
  ) {
    throw new MerchantInvoiceError(
      "INVALID_REQUEST",
      "udtTypeScript must contain codeHash, hashType, and args.",
    );
  }
  return {
    codeHash: script.codeHash,
    hashType: script.hashType as HashType,
    args: script.args,
  };
}

function parseCreateInvoiceBody(body: unknown): CreateInvoiceRequest {
  if (typeof body !== "object" || body === null) {
    throw new MerchantInvoiceError("INVALID_REQUEST", "Body must be an object.");
  }
  const input = body as CreateInvoiceBody;

  if (typeof input.orderId !== "string") {
    throw new MerchantInvoiceError("INVALID_REQUEST", "orderId is required.");
  }
  if (
    typeof input.amountUnits !== "string" ||
    !DIGITS_PATTERN.test(input.amountUnits)
  ) {
    throw new MerchantInvoiceError(
      "INVALID_REQUEST",
      "amountUnits must be a positive decimal string.",
    );
  }
  if (typeof input.currency !== "string") {
    throw new MerchantInvoiceError("INVALID_REQUEST", "currency is required.");
  }
  if (input.description !== undefined) {
    if (
      typeof input.description !== "string" ||
      Buffer.byteLength(input.description, "utf8") > 512
    ) {
      throw new MerchantInvoiceError(
        "INVALID_REQUEST",
        "description must be at most 512 UTF-8 bytes.",
      );
    }
  }

  return {
    orderId: input.orderId,
    amountUnits: BigInt(input.amountUnits),
    currency: input.currency as FiberCurrency,
    udtTypeScript: parseUdtScript(input.udtTypeScript),
    description:
      typeof input.description === "string" ? input.description : undefined,
  };
}

function serializeInvoiceState(state: InvoiceState) {
  return {
    paymentHash: state.paymentHash,
    invoice: state.invoice,
    amountUnits: state.amountUnits.toString(),
    currency: state.currency,
    udtTypeScript: state.udtTypeScript,
    expiresAt: state.expiresAt.toISOString(),
    status: state.status,
  };
}

export function buildMerchantApp(deps: MerchantAppDeps): FastifyInstance {
  const app = Fastify({
    logger: deps.logger ?? {
      redact: ["req.headers.authorization"],
    },
    bodyLimit: 32 * 1024,
  });

  app.addHook("onRequest", async (request, reply) => {
    const header = request.headers.authorization;
    const expected = `Bearer ${deps.apiSecret}`;
    if (!header || !constantTimeEquals(header, expected)) {
      return reply.code(401).send({ error: "unauthorized" });
    }
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof MerchantInvoiceError) {
      return reply
        .code(error.statusCode)
        .send({ error: error.code, message: error.message });
    }
    if (error instanceof FiberNodeError) {
      const status = error.retryable ? 503 : 502;
      return reply.code(status).send({
        error: error.retryable
          ? "merchant_node_unavailable"
          : "merchant_node_rejected",
        message: error.message,
      });
    }
    request.log.error({ err: error }, "merchant request failed");
    return reply.code(500).send({ error: "internal_error" });
  });

  app.get("/health", async (_request, reply) => {
    const node = await deps.fiber.health();
    let database = true;
    if (deps.checkDatabase) {
      try {
        database = await deps.checkDatabase();
      } catch {
        database = false;
      }
    }
    const ok = node.ok && database;
    return reply.code(ok ? 200 : 503).send({
      ok,
      database,
      node: {
        ok: node.ok,
        rpcUrl: node.rpcUrl,
        version: node.nodeVersion,
        chainHash: node.chainHash,
        syncedToGraph: node.syncedToGraph,
        channelReady: node.channelReady,
        readyChannelCount: node.readyChannelCount,
        remoteBalance: node.remoteBalance.toString(),
        totalRemoteBalance: node.totalRemoteBalance.toString(),
        error: node.error,
      },
      invoiceDefaults: {
        expirySeconds: deps.expirySeconds,
        finalExpiryDeltaMs: deps.finalExpiryDeltaMs,
      },
      udtEnabled: deps.udtEnabled,
    });
  });

  app.post("/invoices", async (request, reply) => {
    const input = parseCreateInvoiceBody(request.body);
    const result = await deps.invoices.createInvoice(input);
    return reply.code(result.reused ? 200 : 201).send({
      orderId: result.orderId,
      invoice: result.terms.invoice,
      paymentHash: result.terms.paymentHash,
      amountUnits: result.terms.amountUnits.toString(),
      currency: result.terms.currency,
      udtTypeScript: result.terms.udtTypeScript,
      expiresAt: result.terms.expiresAt.toISOString(),
      reused: result.reused,
    });
  });

  app.get<{ Params: { paymentHash: string } }>(
    "/invoices/:paymentHash",
    async (request, reply) => {
      const { paymentHash } = request.params;
      if (!HASH_PATTERN.test(paymentHash)) {
        return reply.code(400).send({ error: "invalid_payment_hash" });
      }
      const state = await deps.invoices.getInvoice(paymentHash);
      return serializeInvoiceState(state);
    },
  );

  app.post<{ Params: { paymentHash: string } }>(
    "/invoices/:paymentHash/cancel",
    async (request, reply) => {
      const { paymentHash } = request.params;
      if (!HASH_PATTERN.test(paymentHash)) {
        return reply.code(400).send({ error: "invalid_payment_hash" });
      }
      const status: InvoiceStatus = await deps.invoices.cancelInvoice(
        paymentHash,
      );
      return { paymentHash, status };
    },
  );

  return app;
}
