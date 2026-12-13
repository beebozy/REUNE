// Seed the operator-curated asset registry.
//
// Only native CKB is seeded. UDT assets are deliberately not seeded: they must
// be enabled by an operator with an exact, verified type script and remain
// gated behind UDT_ENABLED. Running this repeatedly is safe.

import type { Database } from "./client.js";
import { assets } from "./schema.js";

export interface SeedResult {
  /** Rows inserted by this call. Existing rows are left untouched. */
  inserted: number;
}

export async function seedAssets(db: Database): Promise<SeedResult> {
  const rows = await db
    .insert(assets)
    .values([
      {
        network: "devnet",
        kind: "CKB",
        symbol: "CKB",
        decimals: 8,
        active: true,
      },
      {
        network: "testnet",
        kind: "CKB",
        symbol: "CKB",
        decimals: 8,
        active: true,
      },
    ])
    .onConflictDoNothing({ target: [assets.network, assets.symbol] })
    .returning({ id: assets.id });

  return { inserted: rows.length };
}
