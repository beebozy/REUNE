// PostgreSQL-backed tests for the asset registry and pricing seams.
//
// Requires TEST_DATABASE_URL pointing at a disposable database named `*_test`.
// The test drops and recreates the public schema, then applies the committed
// migrations. Run with: `pnpm --filter @reune/api test:db`.

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { and, eq, sql } from "drizzle-orm";

import { AssetError } from "../src/assets/errors.js";
import {
  listEnabledAssets,
  priceFor,
  resolveAsset,
} from "../src/assets/repository.js";
import {
  closeDatabase,
  createDatabase,
  type Database,
  type DatabaseConnection,
} from "../src/db/client.js";
import { runDatabaseMigrations } from "../src/db/migrate.js";
import { seedAssets } from "../src/db/seed.js";
import {
  assets,
  events,
  orders,
  payments,
  ticketTypePrices,
  ticketTypes,
  users,
} from "../src/db/schema.js";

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

const ACTIVE_UDT_SCRIPT = {
  codeHash: Uint8Array.from(Buffer.from("aa".repeat(32), "hex")),
  args: Uint8Array.from(Buffer.from("bb".repeat(32), "hex")),
};
const INACTIVE_UDT_SCRIPT = {
  codeHash: Uint8Array.from(Buffer.from("cc".repeat(32), "hex")),
  args: Uint8Array.from(Buffer.from("dd".repeat(32), "hex")),
};

describe("asset registry (PostgreSQL)", () => {
  let connection: DatabaseConnection;
  let db: Database;

  before(async () => {
    connection = createDatabase(TEST_DATABASE_URL, { max: 2 });
    db = connection.db;

    await db.execute(sql`drop schema if exists public cascade`);
    // Drizzle records applied migrations in its own schema. Dropping public
    // alone would leave that record behind and silently skip the migration.
    await db.execute(sql`drop schema if exists drizzle cascade`);
    await db.execute(sql`create schema public`);
    // The migrator creates its bookkeeping table but not the schema itself.
    await db.execute(sql`create schema drizzle`);
    await runDatabaseMigrations(db);

    await seedAssets(db);
    await db.insert(assets).values([
      {
        network: "testnet",
        kind: "UDT",
        symbol: "RUSD",
        decimals: 6,
        active: true,
        udtCodeHash: ACTIVE_UDT_SCRIPT.codeHash,
        udtHashType: "data2",
        udtArgs: ACTIVE_UDT_SCRIPT.args,
      },
      {
        network: "testnet",
        kind: "UDT",
        symbol: "OLD",
        decimals: 0,
        active: false,
        udtCodeHash: INACTIVE_UDT_SCRIPT.codeHash,
        udtHashType: "data2",
        udtArgs: INACTIVE_UDT_SCRIPT.args,
      },
    ]);
  });

  after(async () => {
    if (connection) {
      await closeDatabase(connection);
    }
  });

  test("seeding CKB assets is idempotent and leaves UDTs alone", async () => {
    const result = await seedAssets(db);
    assert.equal(result.inserted, 0);

    const ckbRows = await db
      .select()
      .from(assets)
      .where(eq(assets.kind, "CKB"));
    assert.deepEqual(
      ckbRows.map((row) => row.network).sort(),
      ["devnet", "testnet"],
    );
  });

  test("listing hides inactive and disabled-UDT assets", async () => {
    const ckbOnly = await listEnabledAssets(db, {
      network: "testnet",
      udtEnabled: false,
    });
    assert.deepEqual(
      ckbOnly.map((asset) => asset.symbol),
      ["CKB"],
    );

    const withUdt = await listEnabledAssets(db, {
      network: "testnet",
      udtEnabled: true,
    });
    assert.deepEqual(
      withUdt.map((asset) => asset.symbol).sort(),
      ["CKB", "RUSD"],
    );
  });

  test("resolving an asset enforces network, state, and UDT enablement", async () => {
    const ckb = await resolveAsset(db, {
      network: "testnet",
      symbol: "CKB",
      udtEnabled: false,
    });
    assert.equal(ckb.kind, "CKB");
    assert.equal(ckb.decimals, 8);

    const [devnetCkb] = await db
      .select()
      .from(assets)
      .where(and(eq(assets.network, "devnet"), eq(assets.kind, "CKB")))
      .limit(1);
    assert.ok(devnetCkb);

    await assert.rejects(
      resolveAsset(db, {
        network: "testnet",
        assetId: devnetCkb.id,
        udtEnabled: true,
      }),
      (error: unknown) =>
        error instanceof AssetError &&
        error.code === "ASSET_NETWORK_MISMATCH",
    );

    await assert.rejects(
      resolveAsset(db, {
        network: "testnet",
        symbol: "RUSD",
        udtEnabled: false,
      }),
      (error: unknown) =>
        error instanceof AssetError && error.code === "UDT_DISABLED",
    );

    const udt = await resolveAsset(db, {
      network: "testnet",
      symbol: "RUSD",
      udtEnabled: true,
    });
    assert.equal(udt.kind, "UDT");
    assert.deepEqual(udt.udtTypeScript, {
      codeHash: `0x${"aa".repeat(32)}`,
      hashType: "data2",
      args: `0x${"bb".repeat(32)}`,
    });

    await assert.rejects(
      resolveAsset(db, {
        network: "testnet",
        symbol: "OLD",
        udtEnabled: true,
      }),
      (error: unknown) =>
        error instanceof AssetError && error.code === "INACTIVE_ASSET",
    );

    await assert.rejects(
      resolveAsset(db, {
        network: "testnet",
        symbol: "NOPE",
        udtEnabled: true,
      }),
      (error: unknown) =>
        error instanceof AssetError && error.code === "UNKNOWN_ASSET",
    );

    await assert.rejects(
      resolveAsset(db, {
        network: "testnet",
        assetId: "not-a-uuid",
        udtEnabled: true,
      }),
      (error: unknown) =>
        error instanceof AssetError && error.code === "UNKNOWN_ASSET",
    );
  });

  test("prices are exact per ticket type and asset", async () => {
    const [user] = await db
      .insert(users)
      .values({
        primaryAddress: "ckt1qtestassetuser",
        primaryLockHash: new Uint8Array(32).fill(1),
      })
      .returning();

    const [event] = await db
      .insert(events)
      .values({
        organizerUserId: user.id,
        title: "Asset Test",
        slug: "asset-test",
        venue: "Test Venue",
        startsAt: new Date("2030-01-01T00:00:00Z"),
        endsAt: new Date("2030-01-02T00:00:00Z"),
      })
      .returning();

    const [ticketType] = await db
      .insert(ticketTypes)
      .values({
        eventId: event.id,
        name: "General",
        capacity: 10,
      })
      .returning();

    const [ckb] = await db
      .select()
      .from(assets)
      .where(and(eq(assets.network, "testnet"), eq(assets.kind, "CKB")))
      .limit(1);
    assert.ok(ckb);

    await db.insert(ticketTypePrices).values({
      ticketTypeId: ticketType.id,
      assetId: ckb.id,
      unitAmount: 250_000_000n,
    });

    assert.equal(
      await priceFor(db, { ticketTypeId: ticketType.id, assetId: ckb.id }),
      250_000_000n,
    );

    await assert.rejects(
      priceFor(db, {
        ticketTypeId: "00000000-0000-4000-8000-000000000000",
        assetId: ckb.id,
      }),
      (error: unknown) =>
        error instanceof AssetError && error.code === "ASSET_PRICE_MISSING",
    );
  });

  test("a payment must use the same asset as its order", async () => {
    const [user] = await db
      .insert(users)
      .values({
        primaryAddress: "ckt1qtestpaymentasset",
        primaryLockHash: new Uint8Array(32).fill(2),
      })
      .returning();

    const [ckb] = await db
      .select()
      .from(assets)
      .where(and(eq(assets.network, "testnet"), eq(assets.kind, "CKB")))
      .limit(1);
    const [udt] = await db
      .select()
      .from(assets)
      .where(and(eq(assets.network, "testnet"), eq(assets.symbol, "RUSD")))
      .limit(1);
    assert.ok(ckb);
    assert.ok(udt);

    let sequence = 0;
    async function makeOrder() {
      sequence += 1;
      // Each order gets its own event: the schema enforces one active order per
      // (user, event), and this test only cares about payment/order asset shape.
      const [orderEvent] = await db
        .insert(events)
        .values({
          organizerUserId: user.id,
          title: `Payment Asset Test ${sequence}`,
          slug: `payment-asset-test-${sequence}`,
          venue: "Test Venue",
          startsAt: new Date("2030-02-01T00:00:00Z"),
          endsAt: new Date("2030-02-02T00:00:00Z"),
        })
        .returning();
      const [orderTicketType] = await db
        .insert(ticketTypes)
        .values({
          eventId: orderEvent.id,
          name: "General",
          capacity: 10,
        })
        .returning();

      const [order] = await db
        .insert(orders)
        .values({
          userId: user.id,
          eventId: orderEvent.id,
          ticketTypeId: orderTicketType.id,
          assetId: ckb.id,
          unitPriceUnits: 1_000n,
          totalUnits: 1_000n,
          reservationExpiresAt: new Date(Date.now() + 600_000),
          recipientAddress: "ckt1qtestrecipient",
          recipientLockHash: new Uint8Array(32).fill(3),
          checkoutIntent: { sequence },
          checkoutSignature: "signature",
          checkoutNonce: `payment-asset-nonce-${sequence}`,
          idempotencyKey: `payment-asset-key-${sequence}`,
        })
        .returning();
      return order;
    }

    const validOrder = await makeOrder();
    await db.insert(payments).values({
      orderId: validOrder.id,
      paymentHash: "payment-asset-hash-valid",
      invoice: "invoice-valid",
      assetId: ckb.id,
      amountUnits: 1_000n,
      currency: "Fibt",
      status: "OPEN",
    });

    const mismatchedOrder = await makeOrder();
    await assert.rejects(
      db.insert(payments).values({
        orderId: mismatchedOrder.id,
        paymentHash: "payment-asset-hash-mismatch",
        invoice: "invoice-mismatch",
        assetId: udt.id,
        amountUnits: 1_000n,
        currency: "Fibt",
        status: "OPEN",
      }),
    );
  });

  test("database constraints reject duplicate identities and incomplete UDTs", async () => {
    await assert.rejects(
      db.insert(assets).values({
        network: "testnet",
        kind: "CKB",
        symbol: "CKB2",
        decimals: 8,
        active: true,
      }),
    );

    await assert.rejects(
      db.insert(assets).values({
        network: "testnet",
        kind: "UDT",
        symbol: "RUSD2",
        decimals: 6,
        active: true,
        udtCodeHash: ACTIVE_UDT_SCRIPT.codeHash,
        udtHashType: "data2",
        udtArgs: ACTIVE_UDT_SCRIPT.args,
      }),
    );

    await assert.rejects(
      db.insert(assets).values({
        network: "testnet",
        kind: "UDT",
        symbol: "BROKEN",
        decimals: 6,
        active: true,
      }),
    );
  });
});
