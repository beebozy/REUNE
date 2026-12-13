// Database client construction.
//
// Nothing here connects at import time: the API must still start when
// DATABASE_URL is unset (the asset endpoint then returns 503). Connection
// failures surface per request so a database outage cannot crash the process
// during startup.

import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as schema from "./schema.js";

export type Database = PostgresJsDatabase<typeof schema>;

export interface DatabaseConnection {
  db: Database;
  client: ReturnType<typeof postgres>;
}

export interface CreateDatabaseOptions {
  /** Maximum pool size. Keep small unless a workload proves otherwise. */
  max?: number;
}

export function createDatabase(
  url: string,
  options: CreateDatabaseOptions = {},
): DatabaseConnection {
  const client = postgres(url, {
    max: options.max ?? 10,
    idle_timeout: 20,
    connect_timeout: 10,
    onnotice: () => {
      // PostgreSQL notices are not actionable application events.
    },
  });

  return {
    client,
    db: drizzle(client, { schema }),
  };
}

/** Read DATABASE_URL from the environment. Returns null when unset. */
export function databaseUrlFromEnv(): string | null {
  const url = process.env.DATABASE_URL?.trim();
  return url ? url : null;
}

/** Best-effort close for process shutdown and tests. */
export async function closeDatabase(
  connection: DatabaseConnection,
): Promise<void> {
  await connection.client.end({ timeout: 5 });
}
