// CLI: seed the local demo events/ticket types used by the product UI's
// Fiber checkout wiring. Intended for local/devnet/testnet development only.

import { existsSync } from "node:fs";

import { closeDatabase, createDatabase, databaseUrlFromEnv } from "./client.js";
import { seedDemoCatalog } from "./seed-demo.js";

if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

const url = databaseUrlFromEnv();
if (!url) {
  console.error("DATABASE_URL is required to seed the demo catalog.");
  process.exit(1);
}

const connection = createDatabase(url, { max: 1 });
try {
  const result = await seedDemoCatalog(connection.db);
  console.log(
    `Demo catalog seed complete: ${result.eventsInserted} event(s), ` +
      `${result.ticketTypesInserted} ticket type(s), ${result.pricesInserted} price(s) inserted.`,
  );
} catch (error) {
  console.error("Demo catalog seed failed:", error);
  process.exitCode = 1;
} finally {
  await closeDatabase(connection);
}
