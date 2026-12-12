import type {
  Cell,
  ChainProvider,
  Hex,
  OutPoint,
  Script,
  Transaction,
} from "fiber-lsp-sdk";
import { asHex, hexIndex } from "./hex";

// Minimal shapes for the CKB JSON-RPC payloads we consume. The RPC is an
// untrusted boundary, so we narrow what we read instead of trusting it.
interface RawScript {
  code_hash: string;
  hash_type: string;
  args: string;
}
interface RawOutPoint {
  tx_hash: string;
  index: string;
}
interface RawCellDep {
  out_point: RawOutPoint;
  dep_type: string;
}
interface RawInput {
  since: string;
  previous_output: RawOutPoint;
}
interface RawOutput {
  capacity: string;
  lock: RawScript;
  type?: RawScript | null;
}
interface RawTransaction {
  version: string;
  cell_deps: RawCellDep[];
  header_deps: string[];
  inputs: RawInput[];
  outputs: RawOutput[];
  outputs_data: string[];
  witnesses?: string[];
}

function toSdkScript(script: RawScript): Script {
  return {
    code_hash: asHex(script.code_hash),
    hash_type: script.hash_type as Script["hash_type"],
    args: asHex(script.args),
  };
}

function toSdkOutput(output: RawOutput) {
  return {
    capacity: asHex(output.capacity),
    lock: toSdkScript(output.lock),
    type: output.type ? toSdkScript(output.type) : null,
  };
}

function toSdkTransaction(tx: RawTransaction): Transaction {
  return {
    version: asHex(tx.version),
    cell_deps: tx.cell_deps.map((dep) => ({
      out_point: {
        tx_hash: asHex(dep.out_point.tx_hash),
        index: hexIndex(dep.out_point.index),
      },
      dep_type: dep.dep_type === "dep_group" ? "dep_group" : "code",
    })),
    header_deps: tx.header_deps.map(asHex),
    inputs: tx.inputs.map((input) => ({
      since: asHex(input.since),
      previous_output: {
        tx_hash: asHex(input.previous_output.tx_hash),
        index: hexIndex(input.previous_output.index),
      },
    })),
    outputs: tx.outputs.map(toSdkOutput),
    outputs_data: tx.outputs_data.map(asHex),
    witnesses: (tx.witnesses ?? []).map(asHex) as Hex[],
  };
}

async function rpc<T>(url: string, method: string, params: unknown[]): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }),
  });
  if (!response.ok) {
    throw new Error(`CKB RPC ${method} failed: HTTP ${response.status}`);
  }
  const body = (await response.json()) as {
    result?: T;
    error?: { code: number; message: string };
  };
  if (body.error) {
    throw new Error(`CKB RPC ${method}: ${body.error.code} ${body.error.message}`);
  }
  return body.result as T;
}

/**
 * Trusted chain provider backed by CKB JSON-RPC.
 *
 * The SDK re-derives funding/refund transactions from this source, so it must be
 * an independent CKB node the app trusts — not data returned by the LSP.
 */
export function createChainProvider(ckbRpcUrl: string): ChainProvider {
  return {
    async getLiveCell(outPoint: OutPoint): Promise<Cell | null> {
      const result = await rpc<{
        cell?: { output: RawOutput; data?: { content?: string } };
      }>(ckbRpcUrl, "get_live_cell", [
        { tx_hash: outPoint.tx_hash, index: outPoint.index },
        true,
      ]);
      if (!result?.cell) return null;
      return {
        output: toSdkOutput(result.cell.output),
        data: asHex(result.cell.data?.content ?? "0x"),
      };
    },

    async getTransaction(hash: string): Promise<Transaction | null> {
      const result = await rpc<{
        tx_status?: { status?: string };
        transaction?: RawTransaction;
      }>(ckbRpcUrl, "get_transaction", [hash]);
      if (!result?.transaction || result.tx_status?.status !== "committed") {
        return null;
      }
      return toSdkTransaction(result.transaction);
    },

    async getCell(outPoint: OutPoint): Promise<Cell | null> {
      // Resolve from the creating transaction so already-spent funding inputs
      // still resolve during verification.
      const result = await rpc<{ transaction?: RawTransaction }>(
        ckbRpcUrl,
        "get_transaction",
        [outPoint.tx_hash],
      );
      if (!result?.transaction) return null;
      const index = Number(BigInt(outPoint.index));
      const output = result.transaction.outputs[index];
      if (!output) return null;
      return {
        output: toSdkOutput(output),
        data: asHex(result.transaction.outputs_data[index] ?? "0x"),
      };
    },
  };
}
