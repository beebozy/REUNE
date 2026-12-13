// CLI: seed the asset registry in DATABASE_URL.
//
// Intended for local/devnet/testnet setup. It never enables a UDT.

import { existsSync } from "node:fs";

import { closeDatabase, createDatabase, databaseUrlFromEnv } from "./client.js";
import { seedAssets } from "./seed.js";

// Match the API's local development behavior. Real environment variables win.
if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

const url = databaseUrlFromEnv();
if (!url) {
  console.error("DATABASE_URL is required to seed the asset registry.");
  process.exit(1);
}

const connection = createDatabase(url, { max: 1 });
try {
  const { inserted } = await seedAssets(connection.db);
  console.log(`Asset seed complete: ${inserted} row(s) inserted.`);
} catch (error) {
  console.error("Asset seed failed:", error);
  process.exitCode = 1;
} finally {
  await closeDatabase(connection);
}
