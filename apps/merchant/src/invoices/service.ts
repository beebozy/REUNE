// Invoice orchestration inside the merchant worker.
//
// The worker owns the node call and the idempotency record. It never returns a
// preimage and never treats a submitted payment as settled: only the node's
// `Paid` status is authoritative.

import type {
  FiberCurrency,
  InvoiceState,
  InvoiceStatus,
  InvoiceTerms,
  MerchantFiberPort,
  UdtTypeScript,
} from "../fiber/types.js";
import { InvoiceStore, invoiceRequestHash, InvoiceStoreError } from "./store.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CODE_HASH_PATTERN = /^0x[0-9a-f]{64}$/;
const ARGS_PATTERN = /^0x(?:[0-9a-f]{2})*$/;
const HASH_TYPES = new Set(["data", "data1", "data2", "type"]);

export type MerchantInvoiceErrorCode =
  | "INVALID_REQUEST"
  | "NETWORK_MISMATCH"
  | "UDT_DISABLED"
  | "UDT_SCRIPT_INVALID"
  | "LIQUIDITY_UNAVAILABLE"
  | "MERCHANT_NODE_UNAVAILABLE"
  | "MERCHANT_NODE_REJECTED"
  | "INVOICE_IN_PROGRESS"
  | "INVOICE_REQUEST_CONFLICT"
  | "INVOICE_NOT_CANCELLABLE";

const STATUS_BY_CODE: Record<MerchantInvoiceErrorCode, number> = {
  INVALID_REQUEST: 400,
  NETWORK_MISMATCH: 400,
  UDT_DISABLED: 404,
  UDT_SCRIPT_INVALID: 500,
  LIQUIDITY_UNAVAILABLE: 409,
  MERCHANT_NODE_UNAVAILABLE: 503,
  MERCHANT_NODE_REJECTED: 502,
  INVOICE_IN_PROGRESS: 409,
  INVOICE_REQUEST_CONFLICT: 409,
  INVOICE_NOT_CANCELLABLE: 409,
};

export class MerchantInvoiceError extends Error {
  readonly code: MerchantInvoiceErrorCode;
  readonly statusCode: number;

  constructor(code: MerchantInvoiceErrorCode, message: string) {
    super(message);
    this.name = "MerchantInvoiceError";
    this.code = code;
    this.statusCode = STATUS_BY_CODE[code];
  }
}

export interface CreateInvoiceRequest {
  orderId: string;
  amountUnits: bigint;
  currency: FiberCurrency;
  udtTypeScript: UdtTypeScript | null;
  description?: string;
}

export interface CreateInvoiceResult {
  orderId: string;
  terms: InvoiceTerms;
  /** True when an existing READY record satisfied the request. */
  reused: boolean;
}

export interface InvoiceServiceOptions {
  fiber: MerchantFiberPort;
  store: InvoiceStore;
  currency: FiberCurrency;
  expirySeconds: number;
  finalExpiryDeltaMs: number;
  udtEnabled: boolean;
}

function normalizeUdtScript(script: UdtTypeScript): UdtTypeScript {
  if (
    !CODE_HASH_PATTERN.test(script.codeHash) ||
    !HASH_TYPES.has(script.hashType) ||
    !ARGS_PATTERN.test(script.args)
  ) {
    throw new MerchantInvoiceError(
      "UDT_SCRIPT_INVALID",
      "UDT type script is not canonical.",
    );
  }
  return {
    codeHash: script.codeHash.toLowerCase(),
    hashType: script.hashType,
    args: script.args.toLowerCase(),
  };
}

export class InvoiceService {
  constructor(private readonly options: InvoiceServiceOptions) {}

  async createInvoice(
    request: CreateInvoiceRequest,
  ): Promise<CreateInvoiceResult> {
    if (!UUID_PATTERN.test(request.orderId)) {
      throw new MerchantInvoiceError(
        "INVALID_REQUEST",
        "orderId must be a UUID.",
      );
    }
    if (request.amountUnits <= 0n) {
      throw new MerchantInvoiceError(
        "INVALID_REQUEST",
        "amountUnits must be positive.",
      );
    }
    if (request.currency !== this.options.currency) {
      throw new MerchantInvoiceError(
        "NETWORK_MISMATCH",
        `Invoice currency ${request.currency} does not match ${this.options.currency}.`,
      );
    }

    const udtTypeScript = request.udtTypeScript
      ? normalizeUdtScript(request.udtTypeScript)
      : null;
    if (udtTypeScript && !this.options.udtEnabled) {
      throw new MerchantInvoiceError(
        "UDT_DISABLED",
        "UDT invoices are disabled on this deployment.",
      );
    }

    const requestHash = invoiceRequestHash({
      amountUnits: request.amountUnits,
      currency: request.currency,
      udtTypeScript,
    });

    const begun = await this.options.store.begin(request.orderId, requestHash);
    if (begun.kind === "existing") {
      return {
        orderId: request.orderId,
        terms: begun.terms,
        reused: true,
      };
    }

    const health = await this.options.fiber.health();
    if (!health.ok) {
      await this.options.store.fail(
        request.orderId,
        begun.version,
        health.error ?? "Merchant node health check failed.",
      );
      throw new MerchantInvoiceError(
        "MERCHANT_NODE_UNAVAILABLE",
        health.error ?? "Merchant Fiber node is not ready.",
      );
    }
    if (!health.channelReady || health.remoteBalance < request.amountUnits) {
      await this.options.store.fail(
        request.orderId,
        begun.version,
        "Insufficient inbound channel liquidity.",
      );
      throw new MerchantInvoiceError(
        "LIQUIDITY_UNAVAILABLE",
        "The merchant node does not have enough inbound liquidity for this invoice.",
      );
    }

    let terms: InvoiceTerms;
    try {
      terms = await this.options.fiber.createInvoice({
        amountUnits: request.amountUnits,
        expirySeconds: this.options.expirySeconds,
        finalExpiryDeltaMs: this.options.finalExpiryDeltaMs,
        description: request.description,
        udtTypeScript,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.options.store.fail(request.orderId, begun.version, message);
      throw new MerchantInvoiceError(
        "MERCHANT_NODE_REJECTED",
        `Merchant node rejected invoice creation: ${message}`,
      );
    }

    try {
      await this.options.store.complete(
        request.orderId,
        begun.version,
        terms,
      );
    } catch (error) {
      if (error instanceof InvoiceStoreError) {
        throw new MerchantInvoiceError(error.code, error.message);
      }
      throw error;
    }

    return { orderId: request.orderId, terms, reused: false };
  }

  async getInvoice(paymentHash: string): Promise<InvoiceState> {
    return this.options.fiber.getInvoice(paymentHash);
  }

  async cancelInvoice(paymentHash: string): Promise<InvoiceStatus> {
    const current = await this.options.fiber.getInvoice(paymentHash);
    if (current.status === "Open") {
      return this.options.fiber.cancelInvoice(paymentHash);
    }
    if (current.status === "Cancelled" || current.status === "Expired") {
      return current.status;
    }
    throw new MerchantInvoiceError(
      "INVOICE_NOT_CANCELLABLE",
      `Invoice is ${current.status} and cannot be cancelled.`,
    );
  }
}
