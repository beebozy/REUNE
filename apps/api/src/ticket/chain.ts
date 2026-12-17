// CKB chain reader for the official ticket verifier.
//
// Reads a ticket outpoint from a CKB JSON-RPC endpoint and maps it to the
// `ChainTicketCell` shape consumed by `verifyOfficialTicket`.
//
// Only the raw JSON-RPC methods needed by verification are used:
//   get_transaction  -> tx status, block number
//   get_live_cell    -> live/dead status, lock/type scripts, output data
//   get_tip_header   -> tip block number for confirmation count

import { ccc } from "@ckb-ccc/ccc";

import { bytesToHex, hexToBytes } from "./payload.js";
import type { ChainTicketCell, OutPoint } from "./verify.js";

export interface CkbRpc {
  call<T = unknown>(method: string, params: unknown[]): Promise<T>;
}

export interface JsonRpcCkbClientOptions {
  url: string;
  timeoutMs?: number;
}

export class CkbRpcError extends Error {
  constructor(
    readonly method: string,
    message: string,
    readonly rpcCode: number | null = null,
  ) {
    super(message);
    this.name = "CkbRpcError";
  }
}

export class JsonRpcCkbClient implements CkbRpc {
  private requestId = 0;

  constructor(private readonly options: JsonRpcCkbClientOptions) {}

  async call<T = unknown>(method: string, params: unknown[]): Promise<T> {
    this.requestId += 1;
    let response: Response;
    try {
      response = await fetch(this.options.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: this.requestId,
          method,
          params,
        }),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 10_000),
        redirect: "error",
      });
    } catch (error) {
      throw new CkbRpcError(
        method,
        `CKB RPC is unreachable: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!response.ok) {
      throw new CkbRpcError(method, `CKB RPC returned HTTP ${response.status}.`);
    }

    let body: {
      result?: T;
      error?: { code?: number; message?: string };
    };
    try {
      body = (await response.json()) as typeof body;
    } catch {
      throw new CkbRpcError(method, "CKB RPC returned invalid JSON.");
    }
    if (body.error) {
      throw new CkbRpcError(
        method,
        body.error.message ?? "CKB RPC returned an error.",
        typeof body.error.code === "number" ? body.error.code : null,
      );
    }
    if (body.result === undefined) {
      throw new CkbRpcError(method, "CKB RPC returned no result.");
    }
    return body.result;
  }
}

interface RawScript {
  code_hash?: unknown;
  hash_type?: unknown;
  args?: unknown;
}

interface RawLiveCell {
  status?: unknown;
  cell?: {
    output?: {
      lock?: RawScript;
      type?: RawScript | null;
      capacity?: unknown;
    } | null;
    data?: { content?: unknown } | null;
  } | null;
}

interface RawTxResponse {
  transaction?: {
    hash?: unknown;
  } | null;
  tx_status?: {
    status?: unknown;
    block_hash?: unknown;
    block_number?: unknown;
  } | null;
}

interface RawHeader {
  number?: unknown;
}

export interface FetchTicketCellInput {
  outpoint: OutPoint;
  minConfirmations?: number;
}

export interface TicketChainReader {
  getTicketCell(input: FetchTicketCellInput): Promise<ChainTicketCell | null>;
}

function hexString(value: unknown, field: string): string {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]*$/.test(value)) {
    throw new CkbRpcError("parse", `CKB RPC returned invalid ${field}.`);
  }
  return value.toLowerCase();
}

function parseQuantity(value: unknown): bigint | null {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]+$/.test(value)) return null;
  return BigInt(value);
}

function parseScript(value: RawScript | null | undefined): {
  codeHash: string;
  hashType: string;
  args: string;
} | null {
  if (!value || typeof value !== "object") return null;
  if (
    typeof value.code_hash !== "string" ||
    typeof value.hash_type !== "string" ||
    typeof value.args !== "string"
  ) {
    return null;
  }
  return {
    codeHash: value.code_hash.toLowerCase(),
    hashType: value.hash_type,
    args: value.args.toLowerCase(),
  };
}

function mapTxStatus(value: unknown): ChainTicketCell["status"] {
  if (value === "committed") return "committed";
  if (value === "pending") return "pending";
  if (value === "proposed") return "proposed";
  return "unknown";
}

export class RpcTicketChainReader implements TicketChainReader {
  constructor(private readonly rpc: CkbRpc) {}

  async getTicketCell(input: FetchTicketCellInput): Promise<ChainTicketCell | null> {
    if (!Number.isInteger(input.outpoint.index) || input.outpoint.index < 0) {
      throw new CkbRpcError("get_live_cell", "Outpoint index is invalid.");
    }
    const txHash = input.outpoint.txHash.toLowerCase();
    const tx = await this.rpc.call<RawTxResponse | null>("get_transaction", [
      txHash,
      "0x2",
    ]);
    if (!tx || typeof tx !== "object" || !tx.tx_status) return null;
    if (
      typeof tx.transaction?.hash === "string" &&
      tx.transaction.hash.toLowerCase() !== txHash
    ) {
      throw new CkbRpcError("get_transaction", "CKB RPC returned a different transaction.");
    }

    const live = await this.rpc.call<RawLiveCell | null>("get_live_cell", [
      {
        tx_hash: txHash,
        index: `0x${input.outpoint.index.toString(16)}`,
      },
      true,
    ]);
    if (!live || typeof live !== "object" || !live.cell?.output) return null;

    const output = live.cell.output;
    const lock = parseScript(output.lock);
    const type = parseScript(output.type);
    if (!lock || !type) return null;

    const lockHash = `0x${ccc.Script.from({
      codeHash: lock.codeHash,
      hashType: lock.hashType as ccc.HashType,
      args: lock.args,
    })
      .hash()
      .replace(/^0x/i, "")}`.toLowerCase();

    const dataHex = live.cell.data?.content;
    const data =
      typeof dataHex === "string" && /^0x[0-9a-fA-F]*$/.test(dataHex)
        ? hexToBytes(dataHex)
        : new Uint8Array();

    const status = mapTxStatus(tx.tx_status.status);
    let confirmations = 0;
    if (status === "committed") {
      const blockNumber = parseQuantity(tx.tx_status.block_number);
      if (blockNumber !== null) {
        const tip = await this.rpc.call<RawHeader>("get_tip_header", []);
        const tipNumber = parseQuantity(tip?.number);
        if (tipNumber !== null && tipNumber >= blockNumber) {
          confirmations = Number(tipNumber - blockNumber + 1n);
        }
      }
    }

    return {
      outpoint: { txHash, index: input.outpoint.index },
      type: {
        codeHash: type.codeHash,
        hashType: type.hashType,
        args: hexToBytes(type.args),
      },
      lockHash,
      data,
      live: live.status === "live",
      status,
      confirmations,
    };
  }
}

export function bytesToHexLower(bytes: Uint8Array): string {
  return bytesToHex(bytes).toLowerCase();
}
