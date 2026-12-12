import type { Script } from "fiber-lsp-sdk";

interface CellsCapacityResult {
  capacity?: string;
}

/** Read the total live CKB balance locked by `lock`, in shannons. */
export async function fetchCapacity(
  ckbRpcUrl: string,
  lock: Script,
): Promise<bigint> {
  const response = await fetch(ckbRpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: 1,
      jsonrpc: "2.0",
      method: "get_cells_capacity",
      params: [
        {
          script: {
            code_hash: lock.code_hash,
            hash_type: lock.hash_type,
            args: lock.args,
          },
          script_type: "lock",
        },
      ],
    }),
  });
  if (!response.ok) {
    throw new Error(`Balance lookup failed: HTTP ${response.status}`);
  }
  const body = (await response.json()) as {
    result?: CellsCapacityResult;
    error?: { code: number; message: string };
  };
  if (body.error) {
    throw new Error(`Balance lookup: ${body.error.message}`);
  }
  return BigInt(body.result?.capacity ?? "0x0");
}
