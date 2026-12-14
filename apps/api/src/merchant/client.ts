// Client for the internal merchant worker.
//
// The API never talks to the merchant Fiber node directly and never sees its
// RPC credential. This client speaks only the small normalized HTTP contract in
// `types.ts` and validates every field before trusting it. A malformed worker
// response is an internal error, not a payment.

import type { UdtTypeScript } from "../assets/types.js";
import {
  MERCHANT_INVOICE_STATUSES,
  type CreateMerchantInvoiceInput,
  type MerchantClientPort,
  type MerchantInvoiceState,
  type MerchantInvoiceStatus,
  type MerchantInvoiceTerms,
  type MerchantNodeHealth,
  type MerchantWorkerHealth,
} from "./types.js";

const HASH_PATTERN = /^0x[0-9a-f]{64}$/;
const DIGITS_PATTERN = /^[1-9]\d*$/;
const CODE_HASH_PATTERN = /^0x[0-9a-f]{64}$/;
const ARGS_PATTERN = /^0x(?:[0-9a-f]{2})*$/;
const HASH_TYPES = new Set(["data", "data1", "data2", "type"]);
const CURRENCIES = new Set(["Fibb", "Fibt", "Fibd"]);

export type MerchantClientErrorCode =
  | "MERCHANT_UNAUTHORIZED"
  | "MERCHANT_UNAVAILABLE"
  | "MERCHANT_REJECTED"
  | "MERCHANT_INVALID_RESPONSE"
  | "INVOICE_IN_PROGRESS"
  | "INVOICE_REQUEST_CONFLICT"
  | "INVOICE_NOT_CANCELLABLE"
  | "LIQUIDITY_UNAVAILABLE"
  | "UDT_DISABLED"
  | "MERCHANT_NODE_UNAVAILABLE"
  | "MERCHANT_NODE_REJECTED";

const RETRYABLE_CODES = new Set<MerchantClientErrorCode>([
  "MERCHANT_UNAVAILABLE",
  "MERCHANT_NODE_UNAVAILABLE",
  "INVOICE_IN_PROGRESS",
]);

const WORKER_ERROR_CODES = new Set<string>([
  "INVALID_REQUEST",
  "NETWORK_MISMATCH",
  "UDT_DISABLED",
  "UDT_SCRIPT_INVALID",
  "LIQUIDITY_UNAVAILABLE",
  "MERCHANT_NODE_UNAVAILABLE",
  "MERCHANT_NODE_REJECTED",
  "INVOICE_IN_PROGRESS",
  "INVOICE_REQUEST_CONFLICT",
  "INVOICE_NOT_CANCELLABLE",
  "merchant_node_unavailable",
  "merchant_node_rejected",
]);

export class MerchantClientError extends Error {
  readonly code: MerchantClientErrorCode;
  readonly retryable: boolean;
  readonly httpStatus: number | null;

  constructor(
    code: MerchantClientErrorCode,
    message: string,
    options: { retryable?: boolean; httpStatus?: number | null } = {},
  ) {
    super(message);
    this.name = "MerchantClientError";
    this.code = code;
    this.retryable = options.retryable ?? RETRYABLE_CODES.has(code);
    this.httpStatus = options.httpStatus ?? null;
  }
}

export interface MerchantClientConfig {
  baseUrl: string;
  apiSecret: string;
  timeoutMs?: number;
}

interface RawInvoiceResponse {
  orderId?: unknown;
  invoice?: unknown;
  paymentHash?: unknown;
  amountUnits?: unknown;
  currency?: unknown;
  udtTypeScript?: unknown;
  expiresAt?: unknown;
  reused?: unknown;
}

interface RawInvoiceStateResponse extends RawInvoiceResponse {
  status?: unknown;
}

interface RawHealthResponse {
  ok?: unknown;
  database?: unknown;
  node?: unknown;
  invoiceDefaults?: unknown;
  udtEnabled?: unknown;
}

function invalid(field: string): MerchantClientError {
  return new MerchantClientError(
    "MERCHANT_INVALID_RESPONSE",
    `Merchant worker returned an invalid ${field}.`,
  );
}

function expectRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw invalid(field);
  }
  return value as Record<string, unknown>;
}

function parseBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw invalid(field);
  return value;
}

function parseString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) throw invalid(field);
  return value;
}

function parseNullableString(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw invalid(field);
  return value;
}

function parseNonNegativeBigInt(value: unknown, field: string): bigint {
  if (typeof value === "string" && /^\d+$/.test(value)) return BigInt(value);
  if (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
  ) {
    return BigInt(value);
  }
  throw invalid(field);
}

function parseNonNegativeInteger(value: unknown, field: string): number {
  const big = parseNonNegativeBigInt(value, field);
  const asNumber = Number(big);
  if (!Number.isSafeInteger(asNumber)) throw invalid(field);
  return asNumber;
}

function parseAmount(value: unknown, field: string): bigint {
  if (typeof value !== "string" || !DIGITS_PATTERN.test(value)) {
    throw invalid(field);
  }
  return BigInt(value);
}

function parseCurrency(value: unknown): string {
  if (typeof value !== "string" || !CURRENCIES.has(value)) {
    throw invalid("currency");
  }
  return value;
}

function parseHash(value: unknown, field: string): string {
  if (typeof value !== "string" || !HASH_PATTERN.test(value)) {
    throw invalid(field);
  }
  return value;
}

function parseDate(value: unknown, field: string): Date {
  if (typeof value !== "string") throw invalid(field);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw invalid(field);
  return date;
}

function parseUdtTypeScript(value: unknown): UdtTypeScript | null {
  if (value === null || value === undefined) return null;
  const script = expectRecord(value, "udtTypeScript");
  if (
    typeof script.codeHash !== "string" ||
    !CODE_HASH_PATTERN.test(script.codeHash) ||
    typeof script.hashType !== "string" ||
    !HASH_TYPES.has(script.hashType) ||
    typeof script.args !== "string" ||
    !ARGS_PATTERN.test(script.args)
  ) {
    throw invalid("udtTypeScript");
  }
  return {
    codeHash: script.codeHash.toLowerCase(),
    hashType: script.hashType as UdtTypeScript["hashType"],
    args: script.args.toLowerCase(),
  };
}

function parseStatus(value: unknown): MerchantInvoiceStatus {
  if (
    typeof value !== "string" ||
    !(MERCHANT_INVOICE_STATUSES as readonly string[]).includes(value)
  ) {
    throw invalid("status");
  }
  return value as MerchantInvoiceStatus;
}

function parseTerms(raw: RawInvoiceResponse): MerchantInvoiceTerms {
  return {
    invoice: parseString(raw.invoice, "invoice"),
    paymentHash: parseHash(raw.paymentHash, "paymentHash"),
    amountUnits: parseAmount(raw.amountUnits, "amountUnits"),
    currency: parseCurrency(raw.currency) as MerchantInvoiceTerms["currency"],
    udtTypeScript: parseUdtTypeScript(raw.udtTypeScript),
    expiresAt: parseDate(raw.expiresAt, "expiresAt"),
  };
}

function parseNodeHealth(value: unknown): MerchantNodeHealth {
  const node = expectRecord(value, "node");
  return {
    ok: parseBoolean(node.ok, "node.ok"),
    rpcUrl: parseString(node.rpcUrl, "node.rpcUrl"),
    version: parseNullableString(node.version, "node.version"),
    chainHash: parseNullableString(node.chainHash, "node.chainHash"),
    syncedToGraph:
      node.syncedToGraph === null || node.syncedToGraph === undefined
        ? null
        : parseBoolean(node.syncedToGraph, "node.syncedToGraph"),
    channelReady: parseBoolean(node.channelReady, "node.channelReady"),
    readyChannelCount: parseNonNegativeInteger(
      node.readyChannelCount,
      "node.readyChannelCount",
    ),
    remoteBalance: parseNonNegativeBigInt(
      node.remoteBalance,
      "node.remoteBalance",
    ),
    totalRemoteBalance: parseNonNegativeBigInt(
      node.totalRemoteBalance,
      "node.totalRemoteBalance",
    ),
    error:
      typeof node.error === "string" && node.error.length > 0
        ? node.error
        : undefined,
  };
}

function mapWorkerError(
  httpStatus: number,
  body: unknown,
): MerchantClientError {
  let code = "MERCHANT_REJECTED";
  let message = `Merchant worker rejected the request (HTTP ${httpStatus}).`;

  if (typeof body === "object" && body !== null) {
    const record = body as Record<string, unknown>;
    if (typeof record.error === "string" && record.error.length > 0) {
      code = record.error;
    }
    if (typeof record.message === "string" && record.message.length > 0) {
      message = record.message;
    }
  }

  if (httpStatus === 401 || httpStatus === 403) {
    return new MerchantClientError(
      "MERCHANT_UNAUTHORIZED",
      "Merchant worker rejected the shared secret.",
      { httpStatus, retryable: false },
    );
  }

  const known = WORKER_ERROR_CODES.has(code) ? code : null;
  if (known === "UDT_DISABLED") {
    return new MerchantClientError("UDT_DISABLED", message, {
      httpStatus,
      retryable: false,
    });
  }
  if (known === "LIQUIDITY_UNAVAILABLE") {
    return new MerchantClientError("LIQUIDITY_UNAVAILABLE", message, {
      httpStatus,
      retryable: false,
    });
  }
  if (known === "INVOICE_IN_PROGRESS") {
    return new MerchantClientError("INVOICE_IN_PROGRESS", message, {
      httpStatus,
      retryable: true,
    });
  }
  if (known === "INVOICE_REQUEST_CONFLICT") {
    return new MerchantClientError("INVOICE_REQUEST_CONFLICT", message, {
      httpStatus,
      retryable: false,
    });
  }
  if (known === "INVOICE_NOT_CANCELLABLE") {
    return new MerchantClientError("INVOICE_NOT_CANCELLABLE", message, {
      httpStatus,
      retryable: false,
    });
  }
  if (known === "MERCHANT_NODE_UNAVAILABLE" || code === "merchant_node_unavailable") {
    return new MerchantClientError("MERCHANT_NODE_UNAVAILABLE", message, {
      httpStatus,
      retryable: true,
    });
  }
  if (known === "MERCHANT_NODE_REJECTED" || code === "merchant_node_rejected") {
    return new MerchantClientError("MERCHANT_NODE_REJECTED", message, {
      httpStatus,
      retryable: false,
    });
  }

  return new MerchantClientError("MERCHANT_REJECTED", message, {
    httpStatus,
    retryable: httpStatus >= 500,
  });
}

export class MerchantClient implements MerchantClientPort {
  private readonly baseUrl: string;
  private readonly apiSecret: string;
  private readonly timeoutMs: number;

  constructor(config: MerchantClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.apiSecret = config.apiSecret;
    this.timeoutMs = config.timeoutMs ?? 10_000;
  }

  private async request(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.apiSecret}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: "error",
      });
    } catch (error) {
      throw new MerchantClientError(
        "MERCHANT_UNAVAILABLE",
        `Merchant worker is unreachable: ${error instanceof Error ? error.message : String(error)}`,
        { retryable: true },
      );
    }

    const text = await response.text();
    let parsed: unknown = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new MerchantClientError(
          "MERCHANT_INVALID_RESPONSE",
          `Merchant worker returned non-JSON (HTTP ${response.status}).`,
          { httpStatus: response.status, retryable: false },
        );
      }
    }

    if (!response.ok) {
      throw mapWorkerError(response.status, parsed);
    }
    return parsed;
  }

  async health(): Promise<MerchantWorkerHealth> {
    const raw = expectRecord(await this.request("GET", "/health"), "health");
    const response = raw as RawHealthResponse;
    const defaults = expectRecord(
      response.invoiceDefaults,
      "invoiceDefaults",
    );
    return {
      ok: parseBoolean(response.ok, "ok"),
      database: parseBoolean(response.database, "database"),
      node: parseNodeHealth(response.node),
      invoiceDefaults: {
        expirySeconds: parseNonNegativeInteger(
          defaults.expirySeconds,
          "invoiceDefaults.expirySeconds",
        ),
        finalExpiryDeltaMs: parseNonNegativeInteger(
          defaults.finalExpiryDeltaMs,
          "invoiceDefaults.finalExpiryDeltaMs",
        ),
      },
      udtEnabled: parseBoolean(response.udtEnabled, "udtEnabled"),
    };
  }

  async createInvoice(
    input: CreateMerchantInvoiceInput,
  ): Promise<{ terms: MerchantInvoiceTerms; reused: boolean }> {
    if (!DIGITS_PATTERN.test(input.amountUnits.toString())) {
      throw new MerchantClientError(
        "MERCHANT_REJECTED",
        "Invoice amount must be a positive integer.",
        { retryable: false },
      );
    }

    const raw = expectRecord(
      await this.request("POST", "/invoices", {
        orderId: input.orderId,
        amountUnits: input.amountUnits.toString(),
        currency: input.currency,
        udtTypeScript: input.udtTypeScript,
        ...(input.description ? { description: input.description } : {}),
      }),
      "invoice",
    ) as RawInvoiceResponse;

    if (typeof raw.orderId !== "string" || raw.orderId !== input.orderId) {
      throw invalid("orderId");
    }
    const terms = parseTerms(raw);
    if (terms.amountUnits !== input.amountUnits) {
      throw new MerchantClientError(
        "MERCHANT_INVALID_RESPONSE",
        "Merchant worker returned a different invoice amount.",
      );
    }
    if (terms.currency !== input.currency) {
      throw new MerchantClientError(
        "MERCHANT_INVALID_RESPONSE",
        "Merchant worker returned a different invoice currency.",
      );
    }
    return {
      terms,
      reused: parseBoolean(raw.reused, "reused"),
    };
  }

  async getInvoice(paymentHash: string): Promise<MerchantInvoiceState> {
    if (!HASH_PATTERN.test(paymentHash)) {
      throw new MerchantClientError(
        "MERCHANT_REJECTED",
        "Payment hash must be 32-byte hex.",
        { retryable: false },
      );
    }
    const raw = expectRecord(
      await this.request("GET", `/invoices/${paymentHash}`),
      "invoice",
    ) as RawInvoiceStateResponse;
    const state: MerchantInvoiceState = {
      ...parseTerms(raw),
      status: parseStatus(raw.status),
    };
    if (state.paymentHash !== paymentHash.toLowerCase()) {
      throw new MerchantClientError(
        "MERCHANT_INVALID_RESPONSE",
        "Merchant worker returned a different payment hash.",
      );
    }
    return state;
  }

  async cancelInvoice(paymentHash: string): Promise<MerchantInvoiceStatus> {
    if (!HASH_PATTERN.test(paymentHash)) {
      throw new MerchantClientError(
        "MERCHANT_REJECTED",
        "Payment hash must be 32-byte hex.",
        { retryable: false },
      );
    }
    const raw = expectRecord(
      await this.request("POST", `/invoices/${paymentHash}/cancel`),
      "cancel",
    );
    return parseStatus(raw.status);
  }
}
