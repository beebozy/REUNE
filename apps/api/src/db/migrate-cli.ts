// CLI: apply committed migrations to DATABASE_URL.

import { existsSync } from "node:fs";

import { closeDatabase, createDatabase, databaseUrlFromEnv } from "./client.js";
import { runDatabaseMigrations } from "./migrate.js";

// Match the API's local development behavior. Real environment variables win.
if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

const url = databaseUrlFromEnv();
if (!url) {
  console.error("DATABASE_URL is required to run migrations.");
  process.exit(1);
}

const connection = createDatabase(url, { max: 1 });
try {
  await runDatabaseMigrations(connection.db);
  console.log("Database migrations applied.");
} catch (error) {
  console.error("Database migration failed:", error);
  process.exitCode = 1;
} finally {
  await closeDatabase(connection);
}
