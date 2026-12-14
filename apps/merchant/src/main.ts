// Merchant worker entry point.

import { existsSync } from "node:fs";

import { buildMerchantApp } from "./app.js";
import { loadConfig } from "./config.js";
import { closeDb, createDb } from "./db.js";
import { MerchantFiberNodeClient } from "./fiber/node-client.js";
import { NETWORK_CURRENCY } from "./fiber/node-client.js";
import { InvoiceService } from "./invoices/service.js";
import { InvoiceStore } from "./invoices/store.js";
import { PostgresRecordStore } from "./store/records.js";

if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

const config = loadConfig();
const db = createDb(config.databaseUrl);

try {
  await db`select 1`;
} catch (error) {
  console.error(
    "Merchant worker cannot reach PostgreSQL:",
    error instanceof Error ? error.message : String(error),
  );
  await closeDb(db);
  process.exit(1);
}

const currency = NETWORK_CURRENCY[config.network];
const fiber = new MerchantFiberNodeClient({
  rpcUrl: config.fiberRpcUrl,
  network: config.network,
  expectedChainHash: config.expectedChainHash,
});
const records = new PostgresRecordStore(db);
const store = new InvoiceStore(records);
const invoices = new InvoiceService({
  fiber,
  store,
  currency,
  expirySeconds: config.invoiceExpirySeconds,
  finalExpiryDeltaMs: config.finalExpiryDeltaMs,
  udtEnabled: config.udtEnabled,
});

const app = buildMerchantApp({
  apiSecret: config.apiSecret,
  currency,
  udtEnabled: config.udtEnabled,
  expirySeconds: config.invoiceExpirySeconds,
  finalExpiryDeltaMs: config.finalExpiryDeltaMs,
  fiber,
  invoices,
  checkDatabase: async () => {
    await db`select 1`;
    return true;
  },
});

const shutdown = async (signal: string) => {
  app.log.info({ signal }, "shutting down merchant worker");
  await app.close();
  await closeDb(db);
  process.exit(0);
};

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

await app.listen({ port: config.port, host: config.host });
app.log.info(
  `Merchant worker listening on http://${config.host}:${config.port} ` +
    `(node: ${config.fiberRpcUrl}, network: ${config.network}, worker: ${config.workerId})`,
);
