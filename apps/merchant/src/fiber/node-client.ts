// Typed client for the merchant Fiber node JSON-RPC.
//
// The exact payloads were validated against a live fnn v0.11.0-rc1 node:
//   new_invoice   params: [{ amount, currency, expiry, final_expiry_delta, ... }]
//   get_invoice   params: [{ payment_hash }]
//   cancel_invoice params: [{ payment_hash }]
//   list_channels params: [{}]
//   node_info     params: []
//
// jsonrpsee accepts a one-element positional array; by-name objects are also
// accepted by some builds, but the array form is the stable shape the node's
// own CLI uses.

import type {
  CreateInvoiceInput,
  FiberCurrency,
  FiberNetwork,
  InvoiceState,
  InvoiceStatus,
  InvoiceTerms,
  MerchantFiberPort,
  MerchantHealth,
  UdtTypeScript,
} from "./types.js";
import { INVOICE_STATUSES } from "./types.js";

const HASH_PATTERN = /^0x[0-9a-f]{64}$/;
const CODE_HASH_PATTERN = /^0x[0-9a-f]{64}$/;
const ARGS_PATTERN = /^0x(?:[0-9a-f]{2})*$/;
const HASH_TYPES = new Set(["data", "data1", "data2", "type"]);

export class FiberNodeError extends Error {
  readonly method: string;
  readonly rpcCode: number | null;
  readonly retryable: boolean;

  constructor(
    method: string,
    message: string,
    options: { rpcCode?: number | null; retryable?: boolean } = {},
  ) {
    super(message);
    this.name = "FiberNodeError";
    this.method = method;
    this.rpcCode = options.rpcCode ?? null;
    this.retryable = options.retryable ?? true;
  }
}

export interface MerchantNodeConfig {
  rpcUrl: string;
  network: FiberNetwork;
  /** If set, health fails when the node reports a different chain hash. */
  expectedChainHash?: string;
  timeoutMs?: number;
}

export const NETWORK_CURRENCY: Record<FiberNetwork, FiberCurrency> = {
  testnet: "Fibt",
  devnet: "Fibd",
};

interface JsonRpcResponse<T> {
  jsonrpc?: string;
  id?: unknown;
  result?: T;
  error?: {
    code?: number;
    message?: string;
    data?: unknown;
  };
}

interface RawInvoice {
  amount?: unknown;
  currency?: unknown;
  udt_type_script?: unknown;
  data?: {
    payment_hash?: unknown;
    timestamp?: unknown;
    attrs?: unknown;
  };
}

interface RawInvoiceResponse {
  invoice_address?: unknown;
  invoice?: RawInvoice;
  status?: unknown;
}

interface RawNodeInfo {
  version?: unknown;
  chain_hash?: unknown;
  synced_to_graph?: unknown;
}

interface RawChannel {
  state?: { state_name?: unknown };
  enabled?: unknown;
  remote_balance?: unknown;
}

interface RawChannelList {
  channels?: unknown;
}

function parseHex(value: unknown, field: string, method: string): bigint {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]+$/.test(value)) {
    throw new FiberNodeError(
      method,
      `Node returned an invalid ${field}.`,
      { retryable: false },
    );
  }
  return BigInt(value);
}

function parseAmount(value: unknown, method: string): bigint {
  const amount = parseHex(value, "amount", method);
  if (amount <= 0n) {
    throw new FiberNodeError(method, "Node returned a non-positive amount.", {
      retryable: false,
    });
  }
  return amount;
}

function parseHash(value: unknown, field: string, method: string): string {
  if (typeof value !== "string" || !HASH_PATTERN.test(value)) {
    throw new FiberNodeError(
      method,
      `Node returned an invalid ${field}.`,
      { retryable: false },
    );
  }
  return value.toLowerCase();
}

function parseUdtScript(
  value: unknown,
  method: string,
): UdtTypeScript | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object") {
    throw new FiberNodeError(method, "Node returned an invalid UDT script.", {
      retryable: false,
    });
  }
  const script = value as Record<string, unknown>;
  const codeHash = script.code_hash;
  const hashType = script.hash_type;
  const args = script.args;
  if (
    typeof codeHash !== "string" ||
    !CODE_HASH_PATTERN.test(codeHash) ||
    typeof hashType !== "string" ||
    !HASH_TYPES.has(hashType) ||
    typeof args !== "string" ||
    !ARGS_PATTERN.test(args)
  ) {
    throw new FiberNodeError(method, "Node returned an invalid UDT script.", {
      retryable: false,
    });
  }
  return {
    codeHash: codeHash.toLowerCase(),
    hashType: hashType as UdtTypeScript["hashType"],
    args: args.toLowerCase(),
  };
}

function parseExpirySeconds(invoice: RawInvoice, method: string): number {
  const attrs = invoice.data?.attrs;
  if (!Array.isArray(attrs)) {
    throw new FiberNodeError(method, "Node invoice is missing its attrs.", {
      retryable: false,
    });
  }
  for (const attr of attrs) {
    if (typeof attr !== "object" || attr === null) continue;
    const record = attr as Record<string, unknown>;
    if (typeof record.expiry_time === "string") {
      const seconds = Number(parseHex(record.expiry_time, "expiry_time", method));
      if (!Number.isSafeInteger(seconds) || seconds <= 0) break;
      return seconds;
    }
  }
  throw new FiberNodeError(
    method,
    "Node invoice is missing a valid expiry_time.",
    { retryable: false },
  );
}

function parseInvoiceTerms(
  raw: RawInvoiceResponse,
  method: string,
  expectedCurrency: FiberCurrency,
): InvoiceTerms {
  if (typeof raw.invoice_address !== "string" || !raw.invoice) {
    throw new FiberNodeError(method, "Node returned no invoice.", {
      retryable: false,
    });
  }
  // Fiber uses HRP `fibt` / `fibd` (not bech32 `fibt1`/`fibd1`): the next
  // character after the HRP is data, so a valid testnet invoice can start with
  // `fibt6…`, `fibtp…`, etc. The `invoice.currency` check below remains the
  // authoritative currency assertion.
  if (
    !raw.invoice_address.startsWith(
      expectedCurrency === "Fibt" ? "fibt" : "fibd",
    )
  ) {
    throw new FiberNodeError(
      method,
      `Invoice address is not a ${expectedCurrency} invoice.`,
      { retryable: false },
    );
  }
  if (raw.invoice.currency !== expectedCurrency) {
    throw new FiberNodeError(
      method,
      `Invoice currency ${String(raw.invoice.currency)} does not match ${expectedCurrency}.`,
      { retryable: false },
    );
  }

  const paymentHash = parseHash(
    raw.invoice.data?.payment_hash,
    "payment_hash",
    method,
  );
  const amountUnits = parseAmount(raw.invoice.amount, method);
  const udtTypeScript = parseUdtScript(raw.invoice.udt_type_script, method);
  const expirySeconds = parseExpirySeconds(raw.invoice, method);
  const timestamp = parseHex(
    raw.invoice.data?.timestamp,
    "timestamp",
    method,
  );
  const expiresAt = new Date(Number(timestamp) + expirySeconds * 1000);
  if (Number.isNaN(expiresAt.getTime())) {
    throw new FiberNodeError(method, "Invoice expiry is invalid.", {
      retryable: false,
    });
  }

  return {
    invoice: raw.invoice_address,
    paymentHash,
    amountUnits,
    currency: expectedCurrency,
    udtTypeScript,
    expiresAt,
  };
}

function parseStatus(value: unknown, method: string): InvoiceStatus {
  if (
    typeof value !== "string" ||
    !(INVOICE_STATUSES as readonly string[]).includes(value)
  ) {
    throw new FiberNodeError(method, "Node returned an unknown invoice status.", {
      retryable: false,
    });
  }
  return value as InvoiceStatus;
}

function sameUdt(
  expected: UdtTypeScript | null | undefined,
  actual: UdtTypeScript | null,
): boolean {
  if (!expected && !actual) return true;
  if (!expected || !actual) return false;
  return (
    expected.codeHash.toLowerCase() === actual.codeHash &&
    expected.hashType === actual.hashType &&
    expected.args.toLowerCase() === actual.args
  );
}

export class MerchantFiberNodeClient implements MerchantFiberPort {
  private readonly rpcUrl: string;
  private readonly network: FiberNetwork;
  private readonly expectedCurrency: FiberCurrency;
  private readonly expectedChainHash?: string;
  private readonly timeoutMs: number;
  private requestId = 0;

  constructor(config: MerchantNodeConfig) {
    this.rpcUrl = config.rpcUrl;
    this.network = config.network;
    this.expectedCurrency = NETWORK_CURRENCY[config.network];
    this.expectedChainHash = config.expectedChainHash;
    this.timeoutMs = config.timeoutMs ?? 10_000;
  }

  private async rpc<T>(method: string, params: unknown[]): Promise<T> {
    this.requestId += 1;
    const id = this.requestId;

    let response: Response;
    try {
      response = await fetch(this.rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: "error",
      });
    } catch (error) {
      throw new FiberNodeError(
        method,
        `Merchant Fiber node is unreachable: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (!response.ok) {
      throw new FiberNodeError(
        method,
        `Merchant Fiber node returned HTTP ${response.status}.`,
      );
    }

    let body: JsonRpcResponse<T>;
    try {
      body = (await response.json()) as JsonRpcResponse<T>;
    } catch {
      throw new FiberNodeError(
        method,
        "Merchant Fiber node returned invalid JSON.",
      );
    }

    if (body.error) {
      throw new FiberNodeError(
        method,
        body.error.message ?? "Merchant Fiber node returned an RPC error.",
        {
          rpcCode: typeof body.error.code === "number" ? body.error.code : null,
          retryable: body.error.code !== -32601 && body.error.code !== -32602,
        },
      );
    }
    if (body.result === undefined) {
      throw new FiberNodeError(
        method,
        "Merchant Fiber node returned no result.",
      );
    }
    return body.result;
  }

  async health(): Promise<MerchantHealth> {
    const base: MerchantHealth = {
      ok: false,
      rpcUrl: this.rpcUrl,
      nodeVersion: null,
      chainHash: null,
      syncedToGraph: null,
      channelReady: false,
      readyChannelCount: 0,
      remoteBalance: 0n,
      totalRemoteBalance: 0n,
    };

    try {
      const info = await this.rpc<RawNodeInfo>("node_info", []);
      const channels = await this.rpc<RawChannelList>("list_channels", [{}]);

      if (!Array.isArray(channels.channels)) {
        throw new FiberNodeError(
          "list_channels",
          "Node returned an invalid channel list.",
          { retryable: false },
        );
      }

      let readyChannelCount = 0;
      let remoteBalance = 0n;
      let totalRemoteBalance = 0n;

      for (const raw of channels.channels as RawChannel[]) {
        const stateName = raw.state?.state_name;
        if (stateName !== "ChannelReady" || raw.enabled === false) continue;
        const remote = parseHex(
          raw.remote_balance ?? "0x0",
          "remote_balance",
          "list_channels",
        );
        readyChannelCount += 1;
        totalRemoteBalance += remote;
        if (remote > remoteBalance) remoteBalance = remote;
      }

      const chainHash =
        typeof info.chain_hash === "string" ? info.chain_hash : null;
      const nodeVersion =
        typeof info.version === "string" ? info.version : null;

      const expectedMatches =
        !this.expectedChainHash ||
        (chainHash !== null &&
          chainHash.toLowerCase() === this.expectedChainHash.toLowerCase());

      return {
        ...base,
        ok: expectedMatches,
        nodeVersion,
        chainHash,
        syncedToGraph:
          typeof info.synced_to_graph === "boolean"
            ? info.synced_to_graph
            : null,
        channelReady: readyChannelCount > 0 && remoteBalance > 0n,
        readyChannelCount,
        remoteBalance,
        totalRemoteBalance,
        error: expectedMatches
          ? undefined
          : `Merchant node chain hash ${chainHash ?? "unknown"} does not match ${this.expectedChainHash}.`,
      };
    } catch (error) {
      return {
        ...base,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async createInvoice(input: CreateInvoiceInput): Promise<InvoiceTerms> {
    if (input.amountUnits <= 0n) {
      throw new FiberNodeError("new_invoice", "Invoice amount must be positive.", {
        retryable: false,
      });
    }
    if (
      !Number.isSafeInteger(input.expirySeconds) ||
      input.expirySeconds <= 0 ||
      input.expirySeconds > 86_400
    ) {
      throw new FiberNodeError(
        "new_invoice",
        "Invoice expiry must be between 1 and 86400 seconds.",
        { retryable: false },
      );
    }
    if (
      !Number.isSafeInteger(input.finalExpiryDeltaMs) ||
      input.finalExpiryDeltaMs <= 0
    ) {
      throw new FiberNodeError(
        "new_invoice",
        "Final expiry delta must be a positive integer.",
        { retryable: false },
      );
    }

    const params: Record<string, unknown> = {
      amount: `0x${input.amountUnits.toString(16)}`,
      currency: this.expectedCurrency,
      expiry: `0x${input.expirySeconds.toString(16)}`,
      final_expiry_delta: `0x${input.finalExpiryDeltaMs.toString(16)}`,
      hash_algorithm: "ckb_hash",
      allow_mpp: false,
      allow_trampoline_routing: true,
    };
    if (input.description) params.description = input.description;
    if (input.udtTypeScript) {
      params.udt_type_script = {
        code_hash: input.udtTypeScript.codeHash,
        hash_type: input.udtTypeScript.hashType,
        args: input.udtTypeScript.args,
      };
    }

    const raw = await this.rpc<RawInvoiceResponse>("new_invoice", [params]);
    const terms = parseInvoiceTerms(raw, "new_invoice", this.expectedCurrency);

    if (terms.amountUnits !== input.amountUnits) {
      throw new FiberNodeError(
        "new_invoice",
        "Created invoice amount differs from the requested amount.",
        { retryable: false },
      );
    }
    if (!sameUdt(input.udtTypeScript ?? null, terms.udtTypeScript)) {
      throw new FiberNodeError(
        "new_invoice",
        "Created invoice asset differs from the requested asset.",
        { retryable: false },
      );
    }
    if (terms.expiresAt.getTime() <= Date.now()) {
      throw new FiberNodeError(
        "new_invoice",
        "Created invoice is already expired.",
        { retryable: false },
      );
    }

    return terms;
  }

  async getInvoice(paymentHash: string): Promise<InvoiceState> {
    if (!HASH_PATTERN.test(paymentHash)) {
      throw new FiberNodeError(
        "get_invoice",
        "Payment hash is not 32-byte hex.",
        { retryable: false },
      );
    }
    const raw = await this.rpc<RawInvoiceResponse>("get_invoice", [
      { payment_hash: paymentHash },
    ]);
    const terms = parseInvoiceTerms(raw, "get_invoice", this.expectedCurrency);
    if (terms.paymentHash !== paymentHash.toLowerCase()) {
      throw new FiberNodeError(
        "get_invoice",
        "Node returned a different payment hash.",
        { retryable: false },
      );
    }
    return {
      ...terms,
      status: parseStatus(raw.status, "get_invoice"),
    };
  }

  async cancelInvoice(paymentHash: string): Promise<InvoiceStatus> {
    if (!HASH_PATTERN.test(paymentHash)) {
      throw new FiberNodeError(
        "cancel_invoice",
        "Payment hash is not 32-byte hex.",
        { retryable: false },
      );
    }
    const raw = await this.rpc<RawInvoiceResponse>("cancel_invoice", [
      { payment_hash: paymentHash },
    ]);
    const terms = parseInvoiceTerms(raw, "cancel_invoice", this.expectedCurrency);
    if (terms.paymentHash !== paymentHash.toLowerCase()) {
      throw new FiberNodeError(
        "cancel_invoice",
        "Node returned a different payment hash.",
        { retryable: false },
      );
    }
    return parseStatus(raw.status, "cancel_invoice");
  }
}
