import { defineConfig } from "drizzle-kit";

// Drizzle Kit is used to generate SQL migrations from `src/db/schema.ts`.
// Runtime migrations use the same generated folder, so schema changes are
// reviewed as SQL before they reach a database.
//
// `generate` does not need a live database; `migrate`/`push` do. Keep the
// fallback local-only and never put credentials in this file.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dbCredentials: {
    url:
      process.env.DATABASE_URL?.trim() ??
      "postgres://localhost:5432/reune",
  },
  strict: true,
  verbose: true,
});
