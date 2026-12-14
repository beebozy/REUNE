// PostgreSQL connection for the merchant worker.
//
// The worker shares the Reune database but only reads/writes its own opaque
// `merchant_sdk_records` rows. It does not import the API's Drizzle schema; the
// storage tables are a small, stable boundary between the two processes.

import postgres from "postgres";

export type Db = ReturnType<typeof postgres>;

export function createDb(url: string): Db {
  return postgres(url, {
    max: 5,
    idle_timeout: 20,
    connect_timeout: 10,
    onnotice: () => {
      // PostgreSQL notices are not actionable application events.
    },
  });
}

export async function closeDb(db: Db): Promise<void> {
  await db.end({ timeout: 5 });
}
