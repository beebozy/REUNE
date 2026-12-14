import { existsSync } from "node:fs";

import { isUdtEnabled } from "../assets/asset.js";
import { createDatabase, databaseUrlFromEnv, closeDatabase } from "../db/client.js";
import { MerchantClient } from "../merchant/client.js";
import { createJobHandlers } from "./handlers.js";
import { JobRunner } from "./runner.js";

// Load apps/api/.env when run from the package directory.
if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

const DATABASE_URL = databaseUrlFromEnv();
if (!DATABASE_URL) throw new Error("DATABASE_URL is required");
const merchantUrl = process.env.MERCHANT_WORKER_URL?.trim();
const merchantSecret = process.env.MERCHANT_API_SECRET?.trim();
if (!merchantUrl || !merchantSecret) throw new Error("MERCHANT_WORKER_URL and MERCHANT_API_SECRET are required");

const db = createDatabase(DATABASE_URL);
const merchant = new MerchantClient({ baseUrl: merchantUrl, apiSecret: merchantSecret });
const handlers = createJobHandlers({ db: db.db, merchant, udtEnabled: isUdtEnabled() });
const runner = new JobRunner({
  db: db.db,
  workerId: `api-${process.pid}`,
  handlers,
  pollIntervalMs: 2000,
});

let stopped = false;
async function loop() {
  while (!stopped) {
    try {
      const n = await runner.tick(10);
      if (n === 0) await new Promise((r) => setTimeout(r, 2000));
    } catch (err) {
      console.error("job loop error", err);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

process.on("SIGINT", async () => { stopped = true; await closeDatabase(db); process.exit(0); });
process.on("SIGTERM", async () => { stopped = true; await closeDatabase(db); process.exit(0); });

console.log("Reune job worker started");
await loop();
