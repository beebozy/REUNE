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
  ticketScriptDeployments,
  ticketTypes,
  tickets,
  users,
} from "../src/db/schema.js";
import {
  deriveChainEventId,
  deriveMetadataHash,
  deriveTicketTypeId,
} from "../src/issuance/service.js";
import { registerTicketRoutes } from "../src/routes/tickets.js";
import type { TicketChainReader } from "../src/ticket/chain.js";
import {
  bytesToHex,
  encodeTicketArgs,
  encodeTicketData,
} from "../src/ticket/payload.js";
import { createQrToken } from "../src/ticket/qr.js";
import type { ChainTicketCell } from "../src/ticket/verify.js";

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
const QR_SECRET = "test-qr-secret-at-least-16-chars";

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
  let deployment: {
    id: string;
    codeHash: Uint8Array;
    issuerLockHash: Uint8Array;
  };
  let fakeCell: ChainTicketCell | null = null;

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

    const codeHash = new Uint8Array(randomBytes(32));
    const issuerLockHash = new Uint8Array(randomBytes(32));
    const [dep] = await db
      .insert(ticketScriptDeployments)
      .values({
        network: "testnet",
        label: "test-deployment",
        status: "active",
        codeHash,
        hashType: "data2",
        depTxHash: new Uint8Array(randomBytes(32)),
        depIndex: 0,
        issuerLockHash,
        activatedAt: new Date("2026-01-01T00:00:00Z"),
        approvedBy: "tester",
      })
      .returning();
    deployment = { id: dep.id, codeHash, issuerLockHash };

    const chainReader: TicketChainReader = {
      async getTicketCell() {
        return fakeCell;
      },
    };

    app = Fastify({ logger: false });
    registerTicketRoutes(app, {
      db,
      checkinToken: TOKEN,
      qrSecret: QR_SECRET,
      chainReader,
      minConfirmations: 3,
    });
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

  async function seedChainTicket(status = "ISSUED") {
    const order = await seedOrder();
    const ticketUid = new Uint8Array(randomBytes(32));
    const issuanceTxHash = new Uint8Array(randomBytes(32));
    const ticketUidHex = bytesToHex(ticketUid);
    const metadataHash = bytesToHex(
      deriveMetadataHash({
        eventId: sale.eventId,
        ticketTypeId: sale.ticketTypeId,
        ticketUid: ticketUidHex,
      }),
    );
    const typeArgs = encodeTicketArgs({
      typeId: bytesToHex(new Uint8Array(randomBytes(32))),
      recipientLockHash: bytesToHex(order.recipientLockHash),
      issuerLockHash: bytesToHex(deployment.issuerLockHash),
    });
    const data = encodeTicketData({
      version: 1,
      eventId: bytesToHex(deriveChainEventId(sale.eventId)),
      ticketTypeId: bytesToHex(deriveTicketTypeId(sale.ticketTypeId)),
      ticketUid: ticketUidHex,
      issuedAt: BigInt(Math.floor(Date.now() / 1000) - 60),
      metadataHash,
    });
    const [ticket] = await db
      .insert(tickets)
      .values({
        orderId: order.id,
        eventId: sale.eventId,
        ticketTypeId: sale.ticketTypeId,
        deploymentId: deployment.id,
        ticketUid,
        status,
        recipientAddress: order.recipientAddress,
        recipientLockHash: order.recipientLockHash,
        typeCodeHash: deployment.codeHash,
        typeHashType: "data2",
        typeArgs,
        issuanceTxHash,
        ckbOutpointTxHash: issuanceTxHash,
        ckbOutpointIndex: 0,
        issuedAt: new Date(),
      })
      .returning();
    return { ticket, order, ticketUidHex, issuanceTxHash, typeArgs, data };
  }

  function makeCell(
    seed: Awaited<ReturnType<typeof seedChainTicket>>,
    overrides: Partial<ChainTicketCell> = {},
  ): ChainTicketCell {
    return {
      outpoint: { txHash: bytesToHex(seed.issuanceTxHash), index: 0 },
      type: {
        codeHash: bytesToHex(deployment.codeHash),
        hashType: "data2",
        args: seed.typeArgs,
      },
      lockHash: bytesToHex(seed.ticket.recipientLockHash),
      data: seed.data,
      live: true,
      status: "committed",
      confirmations: 3,
      ...overrides,
    };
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

  test("verification returns verified for a canonical live committed Cell", async () => {
    const seed = await seedChainTicket();
    fakeCell = makeCell(seed);
    const response = await app.inject({
      method: "GET",
      url: `/api/tickets/${seed.ticket.id}/verification`,
    });
    assert.equal(response.statusCode, 200);
    const body = response.json();
    assert.equal(body.verified, true);
    assert.equal(body.code, null);
    assert.equal(body.confirmations, 3);
    assert.equal(body.minConfirmations, 3);
    assert.equal(body.ticketId, seed.ticket.id);
    assert.equal(body.txHash, bytesToHex(seed.issuanceTxHash));
    assert.deepEqual(body.outpoint, {
      txHash: bytesToHex(seed.issuanceTxHash),
      index: 0,
    });
  });

  test("verification reports confirmation policy and data/Cell failures", async () => {
    const seed = await seedChainTicket();

    fakeCell = makeCell(seed, { confirmations: 1 });
    const unconfirmed = await app.inject({
      method: "GET",
      url: `/api/tickets/${seed.ticket.id}/verification`,
    });
    assert.equal(unconfirmed.statusCode, 200);
    assert.equal(unconfirmed.json().verified, false);
    assert.equal(unconfirmed.json().code, "INSUFFICIENT_CONFIRMATIONS");

    const tamperedData = Uint8Array.from(seed.data);
    tamperedData[tamperedData.length - 1] ^= 0xff;
    fakeCell = makeCell(seed, { data: tamperedData });
    const mismatch = await app.inject({
      method: "GET",
      url: `/api/tickets/${seed.ticket.id}/verification`,
    });
    assert.equal(mismatch.json().verified, false);
    assert.equal(mismatch.json().code, "DATA_MISMATCH");

    fakeCell = makeCell(seed, { live: false });
    const dead = await app.inject({
      method: "GET",
      url: `/api/tickets/${seed.ticket.id}/verification`,
    });
    assert.equal(dead.json().verified, false);
    assert.equal(dead.json().code, "NOT_LIVE");
  });

  test("verification handles unissued tickets, missing cells, and invalid ids", async () => {
    const pending = await seedChainTicket("PENDING_ISSUANCE");
    fakeCell = null;
    const notIssued = await app.inject({
      method: "GET",
      url: `/api/tickets/${pending.ticket.id}/verification`,
    });
    assert.equal(notIssued.statusCode, 200);
    assert.equal(notIssued.json().verified, false);
    assert.equal(notIssued.json().code, "TICKET_NOT_ISSUED");

    const issued = await seedChainTicket();
    const missingCell = await app.inject({
      method: "GET",
      url: `/api/tickets/${issued.ticket.id}/verification`,
    });
    assert.equal(missingCell.json().verified, false);
    assert.equal(missingCell.json().code, "CHAIN_CELL_NOT_FOUND");

    const unknown = await app.inject({
      method: "GET",
      url: "/api/tickets/00000000-0000-0000-0000-000000000000/verification",
    });
    assert.equal(unknown.statusCode, 404);

    const invalid = await app.inject({
      method: "GET",
      url: "/api/tickets/not-a-uuid/verification",
    });
    assert.equal(invalid.statusCode, 400);
    assert.equal(invalid.json().error, "INVALID_TICKET_ID");
  });

  test("QR token route mints a signed token only for issued tickets", async () => {
    const pending = await seedChainTicket("PENDING_ISSUANCE");
    const rejected = await app.inject({
      method: "POST",
      url: `/api/tickets/${pending.ticket.id}/qr`,
    });
    assert.equal(rejected.statusCode, 409);
    assert.equal(rejected.json().error, "TICKET_NOT_ADMISSIBLE");

    const seed = await seedChainTicket();
    const response = await app.inject({
      method: "POST",
      url: `/api/tickets/${seed.ticket.id}/qr`,
    });
    assert.equal(response.statusCode, 200);
    const body = response.json();
    assert.match(body.token, /^reuneqr\.v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    assert.ok(new Date(body.expiresAt).getTime() > Date.now());
  });

  test("signed QR check-in verifies signature, binds the ticket, and is single use", async () => {
    const seed = await seedChainTicket();
    const qr = await app.inject({
      method: "POST",
      url: `/api/tickets/${seed.ticket.id}/qr`,
    });
    const token = qr.json().token as string;

    const noAuth = await app.inject({
      method: "POST",
      url: "/api/check-in",
      payload: { token },
    });
    assert.equal(noAuth.statusCode, 401);

    const tampered = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;
    const badSig = await app.inject({
      method: "POST",
      url: "/api/check-in",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { token: tampered },
    });
    assert.equal(badSig.statusCode, 401);
    assert.equal(badSig.json().error, "INVALID_SIGNATURE");

    const expired = createQrToken({
      ticketUid: seed.ticketUidHex,
      eventId: sale.eventId,
      orderId: seed.order.id,
      expiresAt: Math.floor(Date.now() / 1000) - 5,
      secret: QR_SECRET,
    });
    const expiredResponse = await app.inject({
      method: "POST",
      url: "/api/check-in",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { token: expired },
    });
    assert.equal(expiredResponse.statusCode, 401);
    assert.equal(expiredResponse.json().error, "TOKEN_EXPIRED");

    const first = await app.inject({
      method: "POST",
      url: "/api/check-in",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { token },
    });
    assert.equal(first.statusCode, 200);
    assert.equal(first.json().ok, true);
    assert.equal(first.json().ticketId, seed.ticket.id);

    const second = await app.inject({
      method: "POST",
      url: "/api/check-in",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: { token },
    });
    assert.equal(second.statusCode, 409);
    assert.equal(second.json().error, "ALREADY_CHECKED_IN");
  });
});
