// CLI: record a ticket-script deployment in DATABASE_URL.
//
// Usage (from apps/api):
//   pnpm db:record-deployment [path-to-record.json]
//
// The default record is packages/ticket-script/deployment/db-record.json. The
// record contains only public deployment data; never put a key here.

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { closeDatabase, createDatabase, databaseUrlFromEnv } from "./client.js";
import {
  parseTicketDeploymentInput,
  recordTicketDeployment,
} from "./deployments.js";

if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

const url = databaseUrlFromEnv();
if (!url) {
  console.error("DATABASE_URL is required to record a ticket deployment.");
  process.exit(1);
}

const recordPath = resolve(
  process.argv[2] ?? "../../packages/ticket-script/deployment/db-record.json",
);

let raw: string;
try {
  raw = await readFile(recordPath, "utf8");
} catch {
  console.error(`Deployment record not found: ${recordPath}`);
  process.exit(1);
}

let input;
try {
  input = parseTicketDeploymentInput(JSON.parse(raw));
} catch (error) {
  console.error(
    "Invalid deployment record:",
    error instanceof Error ? error.message : error,
  );
  process.exit(1);
}

const connection = createDatabase(url, { max: 1 });
try {
  const row = await recordTicketDeployment(connection.db, input);
  console.log(
    `Recorded ${row.network} deployment ${row.label}: ${row.status} ` +
      `(code hash 0x${Buffer.from(row.codeHash).toString("hex")}).`,
  );
} catch (error) {
  console.error(
    "Recording deployment failed:",
    error instanceof Error ? error.message : error,
  );
  process.exitCode = 1;
} finally {
  await closeDatabase(connection);
}
