// Merchant worker configuration.
//
// Secrets are read from the environment and never logged. The worker refuses to
// start without a database (invoice idempotency) and without an internal API
// secret.

import { hostname } from "node:os";

import type { FiberNetwork } from "./fiber/types.js";

const MIN_FINAL_EXPIRY_DELTA_MS = 9_600_000;
const MAX_FINAL_EXPIRY_DELTA_MS = 14 * 86_400_000;

export interface MerchantConfig {
  port: number;
  host: string;
  apiSecret: string;
  databaseUrl: string;
  fiberRpcUrl: string;
  network: FiberNetwork;
  expectedChainHash?: string;
  invoiceExpirySeconds: number;
  finalExpiryDeltaMs: number;
  udtEnabled: boolean;
  workerId: string;
}

function required(env: Record<string, string | undefined>, name: string): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is required. Copy .env.example to .env and fill it in.`);
  }
  return value;
}

function integer(
  env: Record<string, string | undefined>,
  name: string,
  fallback: number,
): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} must be a non-negative integer.`);
  }
  return Number(raw);
}

function parseNetwork(value: string | undefined): FiberNetwork {
  if (!value || value === "testnet") return "testnet";
  if (value === "devnet") return "devnet";
  throw new Error("MERCHANT_FIBER_NETWORK must be testnet or devnet.");
}

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
): MerchantConfig {
  const apiSecret = required(env, "MERCHANT_API_SECRET");
  if (apiSecret.length < 16) {
    throw new Error("MERCHANT_API_SECRET must be at least 16 characters.");
  }

  const port = integer(env, "MERCHANT_PORT", 8790);
  if (port < 1 || port > 65_535) {
    throw new Error("MERCHANT_PORT must be a valid TCP port.");
  }

  const invoiceExpirySeconds = integer(
    env,
    "MERCHANT_INVOICE_EXPIRY_SECONDS",
    900,
  );
  if (invoiceExpirySeconds < 60 || invoiceExpirySeconds > 3_600) {
    throw new Error(
      "MERCHANT_INVOICE_EXPIRY_SECONDS must be between 60 and 3600.",
    );
  }

  const finalExpiryDeltaMs = integer(
    env,
    "MERCHANT_INVOICE_FINAL_EXPIRY_DELTA_MS",
    9_600_000,
  );
  if (
    finalExpiryDeltaMs < MIN_FINAL_EXPIRY_DELTA_MS ||
    finalExpiryDeltaMs > MAX_FINAL_EXPIRY_DELTA_MS
  ) {
    throw new Error(
      `MERCHANT_INVOICE_FINAL_EXPIRY_DELTA_MS must be between ${MIN_FINAL_EXPIRY_DELTA_MS} and ${MAX_FINAL_EXPIRY_DELTA_MS}.`,
    );
  }

  const expectedChainHash = env.MERCHANT_CHAIN_HASH?.trim() || undefined;
  if (expectedChainHash && !/^0x[0-9a-fA-F]{64}$/.test(expectedChainHash)) {
    throw new Error("MERCHANT_CHAIN_HASH must be a 32-byte hex string.");
  }

  return {
    port,
    host: env.MERCHANT_HOST?.trim() || "127.0.0.1",
    apiSecret,
    databaseUrl: required(env, "DATABASE_URL"),
    fiberRpcUrl:
      env.MERCHANT_FIBER_RPC_URL?.trim() || "http://127.0.0.1:8327",
    network: parseNetwork(env.MERCHANT_FIBER_NETWORK?.trim()),
    expectedChainHash,
    invoiceExpirySeconds,
    finalExpiryDeltaMs,
    udtEnabled: env.UDT_ENABLED?.trim().toLowerCase() === "true",
    workerId:
      env.MERCHANT_WORKER_ID?.trim() || `${hostname()}:${process.pid}`,
  };
}
