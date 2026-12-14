// PostgreSQL-backed ticket deployment recording. Requires TEST_DATABASE_URL
// pointing at a disposable database whose name ends in `_test`.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { sql } from "drizzle-orm";

import {
  closeDatabase,
  createDatabase,
  type DatabaseConnection,
} from "../src/db/client.js";
import {
  getActiveTicketDeployment,
  recordTicketDeployment,
  TicketDeploymentError,
} from "../src/db/deployments.js";
import { runDatabaseMigrations } from "../src/db/migrate.js";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL?.trim();
if (!TEST_DATABASE_URL) {
  throw new Error(
    "TEST_DATABASE_URL is required. Point it at a disposable database whose name ends in _test.",
  );
}
const databaseName = new URL(TEST_DATABASE_URL).pathname.replace(/^\//, "");
if (!databaseName.endsWith("_test")) {
  throw new Error(
    "TEST_DATABASE_URL must point at a disposable database whose name ends in _test.",
  );
}

const CODE_A = `0x${"a1".repeat(32)}`;
const CODE_B = `0x${"b2".repeat(32)}`;
const DEP_TX = `0x${"cd".repeat(32)}`;
const ISSUER = `0x${"ef".repeat(32)}`;

describe("ticket deployment recording (PostgreSQL)", () => {
  let connection: DatabaseConnection;

  before(async () => {
    connection = createDatabase(TEST_DATABASE_URL, { max: 2 });
    await connection.db.execute(sql`drop schema if exists public cascade`);
    await connection.db.execute(sql`drop schema if exists drizzle cascade`);
    await connection.db.execute(sql`create schema public`);
    await connection.db.execute(sql`create schema drizzle`);
    await runDatabaseMigrations(connection.db);
  });

  after(async () => {
    if (connection) await closeDatabase(connection);
  });

  test("records a candidate, promotes it, and enforces one active per network", async () => {
    const base = {
      network: "testnet" as const,
      label: "testnet ticket script",
      codeHash: CODE_A,
      hashType: "data2" as const,
      depTxHash: DEP_TX,
      depIndex: 0,
      issuerLockHash: ISSUER,
      activatedAt: null,
      approvedBy: null,
    };

    const candidate = await recordTicketDeployment(connection.db, {
      ...base,
      status: "candidate",
    });
    assert.equal(candidate.status, "candidate");
    assert.equal(await getActiveTicketDeployment(connection.db, "testnet"), null);

    const active = await recordTicketDeployment(connection.db, {
      ...base,
      status: "active",
      activatedAt: "2026-12-13T22:50:42Z",
      approvedBy: "user",
    });
    assert.equal(active.status, "active");
    assert.equal(active.id, candidate.id);

    const loaded = await getActiveTicketDeployment(connection.db, "testnet");
    assert.equal(loaded?.id, candidate.id);

    await assert.rejects(
      recordTicketDeployment(connection.db, {
        ...base,
        codeHash: CODE_B,
        status: "active",
        activatedAt: "2026-12-13T22:50:42Z",
        approvedBy: "user",
      }),
      TicketDeploymentError,
    );

    await recordTicketDeployment(connection.db, {
      ...base,
      status: "retired",
    });
    const replacement = await recordTicketDeployment(connection.db, {
      ...base,
      codeHash: CODE_B,
      status: "active",
      activatedAt: "2026-12-14T00:00:00Z",
      approvedBy: "user",
    });
    assert.equal(replacement.codeHash.length, 32);
    assert.notEqual(
      Buffer.from(replacement.codeHash).toString("hex"),
      CODE_A.slice(2),
    );
  });

  test("rejects malformed records and incomplete active deployments", async () => {
    const base = {
      network: "testnet" as const,
      label: "bad record",
      codeHash: "0x1234",
      hashType: "data2" as const,
      depTxHash: DEP_TX,
      depIndex: 0,
      issuerLockHash: ISSUER,
      activatedAt: null,
      approvedBy: null,
    };

    await assert.rejects(
      recordTicketDeployment(connection.db, { ...base, status: "candidate" }),
      /codeHash/,
    );
    await assert.rejects(
      recordTicketDeployment(connection.db, {
        ...base,
        codeHash: CODE_A,
        status: "active",
      }),
      /activatedAt/,
    );
    await assert.rejects(
      recordTicketDeployment(connection.db, {
        ...base,
        codeHash: CODE_A,
        status: "active",
        activatedAt: "2026-12-13T22:50:42Z",
      }),
      /approvedBy/,
    );
  });
});
