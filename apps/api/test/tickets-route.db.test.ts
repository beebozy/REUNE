// Ticket HTTP route tests: read + staff check-in (single use).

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
  orders,
  ticketTypes,
  tickets,
  users,
} from "../src/db/schema.js";
import { registerTicketRoutes } from "../src/routes/tickets.js";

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

const TOKEN = "test-checkin-token";

describe("ticket routes (PostgreSQL)", () => {
  let connection: DatabaseConnection;
  let db: Database;
  let app: FastifyInstance;
  let sale: {
    userId: string;
    eventId: string;
    ticketTypeId: string;
    assetId: string;
  };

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

    const [user] = await db
      .insert(users)
      .values({
        primaryAddress: "ckt1qticketuser",
        primaryLockHash: new Uint8Array(randomBytes(32)),
      })
      .returning();
    const [event] = await db
      .insert(events)
      .values({
        organizerUserId: user.id,
        title: "Ticket Route Event",
        slug: "ticket-route-event",
        venue: "Test Venue",
        startsAt: new Date("2030-01-01T00:00:00Z"),
        endsAt: new Date("2030-12-31T00:00:00Z"),
        status: "PUBLISHED",
      })
      .returning();
    const [ticketType] = await db
      .insert(ticketTypes)
      .values({ eventId: event.id, name: "General", capacity: 10 })
      .returning();

    sale = {
      userId: user.id,
      eventId: event.id,
      ticketTypeId: ticketType.id,
      assetId: ckb.id,
    };

    app = Fastify({ logger: false });
    registerTicketRoutes(app, { db, checkinToken: TOKEN });
    await app.ready();
  });

  after(async () => {
    if (app) await app.close();
    if (connection) await closeDatabase(connection);
  });

  async function seedOrder() {
    const nonce = `nonce-${randomBytes(8).toString("hex")}`;
    const lockHash = new Uint8Array(randomBytes(32));
    const [order] = await db
      .insert(orders)
      .values({
        userId: sale.userId,
        eventId: sale.eventId,
        ticketTypeId: sale.ticketTypeId,
        assetId: sale.assetId,
        unitPriceUnits: 1_000n,
        totalUnits: 1_000n,
        status: "TICKET_ISSUED",
        paymentHash: `0x${randomBytes(32).toString("hex")}`,
        reservationExpiresAt: new Date("2030-01-01T00:00:00Z"),
        recipientAddress: "ckt1qticketrecipient",
        recipientLockHash: lockHash,
        checkoutIntent: { v: 1 },
        checkoutSignature: "signature",
        checkoutNonce: nonce,
        idempotencyKey: `idem-${nonce}`,
      })
      .returning();
    return order;
  }

  async function seedTicket(status: string) {
    const order = await seedOrder();
    const [ticket] = await db
      .insert(tickets)
      .values({
        orderId: order.id,
        eventId: sale.eventId,
        ticketTypeId: sale.ticketTypeId,
        ticketUid: new Uint8Array(randomBytes(32)),
        status,
        recipientAddress: order.recipientAddress,
        recipientLockHash: order.recipientLockHash,
      })
      .returning();
    return ticket;
  }

  test("GET returns a serialized ticket", async () => {
    const ticket = await seedTicket("ISSUED");
    const response = await app.inject({
      method: "GET",
      url: `/api/tickets/${ticket.id}`,
    });
    assert.equal(response.statusCode, 200);
    const body = response.json();
    assert.equal(body.ticket.id, ticket.id);
    assert.match(body.ticket.ticketUid, /^0x[0-9a-f]{64}$/);
    assert.match(body.ticket.recipientLockHash, /^0x[0-9a-f]{64}$/);
  });

  test("check-in requires the staff token", async () => {
    const ticket = await seedTicket("ISSUED");
    const response = await app.inject({
      method: "POST",
      url: `/api/tickets/${ticket.id}/check-in`,
    });
    assert.equal(response.statusCode, 401);
    const [row] = await db
      .select()
      .from(tickets)
      .where(eq(tickets.id, ticket.id))
      .limit(1);
    assert.equal(row.status, "ISSUED");
  });

  test("check-in rejects a pending ticket and unknown ids", async () => {
    const pending = await seedTicket("PENDING_ISSUANCE");
    const rejected = await app.inject({
      method: "POST",
      url: `/api/tickets/${pending.id}/check-in`,
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(rejected.statusCode, 409);
    assert.equal(rejected.json().error, "TICKET_NOT_ADMISSIBLE");

    const missing = await app.inject({
      method: "POST",
      url: `/api/tickets/00000000-0000-0000-0000-000000000000/check-in`,
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(missing.statusCode, 404);
  });

  test("check-in is single use", async () => {
    const ticket = await seedTicket("ISSUED");

    const first = await app.inject({
      method: "POST",
      url: `/api/tickets/${ticket.id}/check-in`,
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(first.statusCode, 200);
    assert.equal(first.json().ok, true);

    const second = await app.inject({
      method: "POST",
      url: `/api/tickets/${ticket.id}/check-in`,
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(second.statusCode, 409);
    assert.equal(second.json().error, "ALREADY_CHECKED_IN");

    const [row] = await db
      .select()
      .from(tickets)
      .where(eq(tickets.id, ticket.id))
      .limit(1);
    assert.equal(row.status, "CHECKED_IN");
    assert.ok(row.checkedInAt);
  });
});
