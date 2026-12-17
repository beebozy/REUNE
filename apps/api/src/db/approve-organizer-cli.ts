// Operator CLI: approve a wallet in the organizer allowlist.
//
// Usage (from apps/api):
//   pnpm db:approve-organizer --address ckt1... [--label "Name"] [--revoke]
//
// The lock hash is derived from the CKB testnet address.

import { existsSync } from "node:fs";
import { ccc } from "@ckb-ccc/ccc";
import { eq } from "drizzle-orm";

import { closeDatabase, createDatabase, databaseUrlFromEnv } from "./client.js";
import { organizerWallets } from "./schema.js";

if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return undefined;
  const value = process.argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

const address = arg("address")?.trim();
const label = arg("label")?.trim() || null;
const revoke = process.argv.includes("--revoke");

if (!address) {
  console.error(
    "Usage: pnpm db:approve-organizer --address <ckt1...> [--label <name>] [--revoke]",
  );
  process.exit(1);
}

const url = databaseUrlFromEnv();
if (!url) {
  console.error("DATABASE_URL is required.");
  process.exit(1);
}

let lockHashHex: string;
try {
  const client = new ccc.ClientPublicTestnet();
  const parsed = await ccc.Address.fromString(address, client);
  lockHashHex = parsed.script.hash().toLowerCase();
} catch {
  console.error(`Invalid CKB testnet address: ${address}`);
  process.exit(1);
}
const lockHash = new Uint8Array(Buffer.from(lockHashHex.slice(2), "hex"));

const connection = createDatabase(url, { max: 1 });
try {
  const now = new Date();
  if (revoke) {
    const [updated] = await connection.db
      .update(organizerWallets)
      .set({ active: false, updatedAt: now })
      .where(eq(organizerWallets.lockHash, lockHash))
      .returning({ address: organizerWallets.address });
    if (!updated) {
      console.error("Wallet is not in the organizer allowlist.");
      process.exitCode = 1;
    } else {
      console.log(`Revoked organizer wallet ${updated.address}`);
    }
  } else {
    await connection.db
      .insert(organizerWallets)
      .values({
        lockHash,
        address,
        label,
        active: true,
        approvedBy: "operator-cli",
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: organizerWallets.lockHash,
        set: { address, label, active: true, updatedAt: now },
      });
    console.log(`Approved organizer wallet ${address} (${lockHashHex})`);
  }
} catch (error) {
  console.error(
    "Organizer allowlist update failed:",
    error instanceof Error ? error.message : error,
  );
  process.exitCode = 1;
} finally {
  await closeDatabase(connection);
}
