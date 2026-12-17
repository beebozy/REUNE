// Public event discovery route tests (PostgreSQL).

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";

import { and, eq, sql } from "drizzle-orm";
import Fastify, { type FastifyInstance } from "fastify";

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
  ticketTypePrices,
  ticketTypes,
  users,
} from "../src/db/schema.js";
import { registerEventRoutes } from "../src/routes/events.js";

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

describe("public event routes (PostgreSQL)", () => {
  let connection: DatabaseConnection;
  let db: Database;
  let app: FastifyInstance;
  let publishedId = "";
  let draftId = "";
  let generalId = "";
  let soldOutId = "";

  before(async () => {
    connection = createDatabase(TEST_DATABASE_URL, { max: 2 });
    db = connection.db;

    await db.execute(sql`drop schema if exists public cascade`);
    await db.execute(sql`drop schema if exists drizzle cascade`);
    await db.execute(sql`create schema public`);
    await db.execute(sql`create schema drizzle`);
    await runDatabaseMigrations(db);
    await seedAssets(db);

    const [ckb] = await db
      .select()
      .from(assets)
      .where(and(eq(assets.network, "testnet"), eq(assets.kind, "CKB")))
      .limit(1);
    assert.ok(ckb);

    const [organizer] = await db
      .insert(users)
      .values({
        primaryAddress: "ckt1qeventorganizer",
        primaryLockHash: new Uint8Array(randomBytes(32)),
        displayName: "Event Organizer",
      })
      .returning();

    const [published] = await db
      .insert(events)
      .values({
        organizerUserId: organizer.id,
        title: "Published Event",
        slug: "published-event",
        description: "Visible event",
        venue: "Main Hall",
        startsAt: new Date("2030-02-01T10:00:00Z"),
        endsAt: new Date("2030-02-01T18:00:00Z"),
        status: "PUBLISHED",
      })
      .returning();
    publishedId = published.id;

    const [draft] = await db
      .insert(events)
      .values({
        organizerUserId: organizer.id,
        title: "Draft Event",
        slug: "draft-event",
        venue: "Hidden Hall",
        startsAt: new Date("2030-03-01T10:00:00Z"),
        endsAt: new Date("2030-03-01T18:00:00Z"),
        status: "DRAFT",
      })
      .returning();
    draftId = draft.id;

    const [general, soldOut] = await db
      .insert(ticketTypes)
      .values([
        {
          eventId: published.id,
          name: "General",
          description: "Standard entry",
          capacity: 10,
          reserved: 2,
          sold: 3,
        },
        {
          eventId: published.id,
          name: "Sold out",
          description: "No capacity left",
          capacity: 5,
          reserved: 0,
          sold: 5,
          status: "SOLD_OUT",
        },
      ])
      .returning();
    generalId = general.id;
    soldOutId = soldOut.id;

    await db.insert(ticketTypePrices).values([
      { ticketTypeId: general.id, assetId: ckb.id, unitAmount: 12_000_000_000n },
      { ticketTypeId: soldOut.id, assetId: ckb.id, unitAmount: 5_000_000_000n },
    ]);

    app = Fastify({ logger: false });
    registerEventRoutes(app, { db });
    await app.ready();
  });

  after(async () => {
    if (app) await app.close();
    if (connection) await closeDatabase(connection);
  });

  test("lists only published events with inventory and prices", async () => {
    const response = await app.inject({ method: "GET", url: "/api/events" });
    assert.equal(response.statusCode, 200);
    const body = response.json();
    assert.equal(body.events.length, 1);
    const event = body.events[0];
    assert.equal(event.id, publishedId);
    assert.equal(event.slug, "published-event");
    assert.equal(event.organizer.name, "Event Organizer");
    assert.equal(event.ticketTypes.length, 2);

    const general = event.ticketTypes.find((type: { id: string }) => type.id === generalId);
    assert.equal(general.capacity, 10);
    assert.equal(general.reserved, 2);
    assert.equal(general.sold, 3);
    assert.equal(general.remaining, 5);
    assert.equal(general.price.symbol, "CKB");
    assert.equal(general.price.unitAmount, "12000000000");

    const soldOut = event.ticketTypes.find((type: { id: string }) => type.id === soldOutId);
    assert.equal(soldOut.remaining, 0);
    assert.equal(soldOut.status, "SOLD_OUT");
  });

  test("gets a published event by slug or UUID and hides drafts", async () => {
    const bySlug = await app.inject({
      method: "GET",
      url: "/api/events/published-event",
    });
    assert.equal(bySlug.statusCode, 200);
    assert.equal(bySlug.json().event.id, publishedId);

    const byId = await app.inject({
      method: "GET",
      url: `/api/events/${publishedId}`,
    });
    assert.equal(byId.statusCode, 200);
    assert.equal(byId.json().event.slug, "published-event");

    const draft = await app.inject({
      method: "GET",
      url: `/api/events/${draftId}`,
    });
    assert.equal(draft.statusCode, 404);
    assert.equal(draft.json().error, "EVENT_NOT_FOUND");

    const unknown = await app.inject({
      method: "GET",
      url: "/api/events/does-not-exist",
    });
    assert.equal(unknown.statusCode, 404);
  });
});
