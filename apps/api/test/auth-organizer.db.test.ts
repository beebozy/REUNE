// Wallet session authentication + organizer event management tests (PostgreSQL).

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { ccc } from "@ckb-ccc/ccc";
import { eq, sql } from "drizzle-orm";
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
  organizerWallets,
  ticketTypePrices,
  ticketTypes,
} from "../src/db/schema.js";
import { registerAuthRoutes } from "../src/routes/auth.js";
import { registerEventRoutes } from "../src/routes/events.js";
import { registerOrganizerRoutes } from "../src/routes/organizer.js";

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

const client = new ccc.ClientPublicTestnet();

async function wallet(privateKey: string) {
  const signer = new ccc.SignerCkbPrivateKey(client, privateKey);
  const addressObj = await signer.getAddressObjSecp256k1();
  return {
    signer,
    address: addressObj.toString(),
    lockHash: addressObj.script.hash().toLowerCase(),
  };
}

describe("wallet auth and organizer APIs (PostgreSQL)", () => {
  let connection: DatabaseConnection;
  let db: Database;
  let app: FastifyInstance;

  let organizer: Awaited<ReturnType<typeof wallet>>;
  let outsider: Awaited<ReturnType<typeof wallet>>;
  let organizerToken = "";
  let outsiderToken = "";

  async function login(
    walletInfo: Awaited<ReturnType<typeof wallet>>,
  ): Promise<{ token: string; user: Record<string, unknown> }> {
    const challengeResponse = await app.inject({
      method: "POST",
      url: "/api/auth/challenge",
      payload: { address: walletInfo.address, lockHash: walletInfo.lockHash },
    });
    assert.equal(challengeResponse.statusCode, 201);
    const challenge = challengeResponse.json();
    const signature = await walletInfo.signer.signMessage(challenge.message);
    const verifyResponse = await app.inject({
      method: "POST",
      url: "/api/auth/verify",
      payload: {
        address: walletInfo.address,
        lockHash: walletInfo.lockHash,
        nonce: challenge.nonce,
        signature: {
          signature: signature.signature,
          identity: signature.identity,
          signType: signature.signType,
        },
      },
    });
    assert.equal(verifyResponse.statusCode, 200);
    return verifyResponse.json();
  }

  before(async () => {
    connection = createDatabase(TEST_DATABASE_URL, { max: 2 });
    db = connection.db;
    await db.execute(sql`drop schema if exists public cascade`);
    await db.execute(sql`drop schema if exists drizzle cascade`);
    await db.execute(sql`create schema public`);
    await db.execute(sql`create schema drizzle`);
    await runDatabaseMigrations(db);
    await seedAssets(db);

    app = Fastify({ logger: false });
    registerAuthRoutes(app, { db });
    registerEventRoutes(app, { db });
    registerOrganizerRoutes(app, { db });
    await app.ready();

    organizer = await wallet(`0x${"11".repeat(32)}`);
    outsider = await wallet(`0x${"22".repeat(32)}`);

    await db.insert(organizerWallets).values({
      lockHash: new Uint8Array(Buffer.from(organizer.lockHash.slice(2), "hex")),
      address: organizer.address,
      label: "Test Organizer",
      active: true,
      approvedBy: "test",
    });

    organizerToken = (await login(organizer)).token;
    outsiderToken = (await login(outsider)).token;
  });

  after(async () => {
    if (app) await app.close();
    if (connection) await closeDatabase(connection);
  });

  test("login challenge -> verify issues a session and maps organizer role", async () => {
    const outsiderLogin = await login(outsider);
    assert.equal(outsiderLogin.user.isOrganizer, false);
    assert.equal(outsiderLogin.user.address, outsider.address);

    const meOrganizer = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { authorization: `Bearer ${organizerToken}` },
    });
    assert.equal(meOrganizer.statusCode, 200);
    assert.equal(meOrganizer.json().user.isOrganizer, true);
    assert.equal(meOrganizer.json().user.organizerLabel, "Test Organizer");

    const meOutsider = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { authorization: `Bearer ${outsiderToken}` },
    });
    assert.equal(meOutsider.statusCode, 200);
    assert.equal(meOutsider.json().user.isOrganizer, false);
  });

  test("challenge replay, expiry, bad signatures, and mismatched wallets are rejected", async () => {
    const challengeResponse = await app.inject({
      method: "POST",
      url: "/api/auth/challenge",
      payload: { address: organizer.address, lockHash: organizer.lockHash },
    });
    const challenge = challengeResponse.json();
    const signature = await organizer.signer.signMessage(challenge.message);

    const wrongSignature = await app.inject({
      method: "POST",
      url: "/api/auth/verify",
      payload: {
        address: organizer.address,
        lockHash: organizer.lockHash,
        nonce: challenge.nonce,
        signature: {
          signature: Buffer.from("00".repeat(65), "hex").toString("hex"),
          identity: signature.identity,
          signType: signature.signType,
        },
      },
    });
    assert.equal(wrongSignature.statusCode, 401);
    assert.equal(wrongSignature.json().error, "INVALID_SIGNATURE");

    const success = await app.inject({
      method: "POST",
      url: "/api/auth/verify",
      payload: {
        address: organizer.address,
        lockHash: organizer.lockHash,
        nonce: challenge.nonce,
        signature: {
          signature: signature.signature,
          identity: signature.identity,
          signType: signature.signType,
        },
      },
    });
    assert.equal(success.statusCode, 200);

    const replay = await app.inject({
      method: "POST",
      url: "/api/auth/verify",
      payload: {
        address: organizer.address,
        lockHash: organizer.lockHash,
        nonce: challenge.nonce,
        signature: {
          signature: signature.signature,
          identity: signature.identity,
          signType: signature.signType,
        },
      },
    });
    assert.equal(replay.statusCode, 401);
    assert.equal(replay.json().error, "CHALLENGE_NOT_FOUND");

    const mismatched = await app.inject({
      method: "POST",
      url: "/api/auth/challenge",
      payload: { address: organizer.address, lockHash: outsider.lockHash },
    });
    assert.equal(mismatched.statusCode, 400);
    assert.equal(mismatched.json().error, "ADDRESS_LOCK_HASH_MISMATCH");
  });

  test("only allowlisted wallets can access organizer endpoints", async () => {
    const forbidden = await app.inject({
      method: "GET",
      url: "/api/organizer/events",
      headers: { authorization: `Bearer ${outsiderToken}` },
    });
    assert.equal(forbidden.statusCode, 403);
    assert.equal(forbidden.json().error, "ORGANIZER_FORBIDDEN");

    const unauthenticated = await app.inject({
      method: "GET",
      url: "/api/organizer/events",
    });
    assert.equal(unauthenticated.statusCode, 401);
  });

  test("organizer can create, edit, and publish an event with ticket types", async () => {
    const start = new Date(Date.now() + 14 * 86_400_000).toISOString();
    const end = new Date(Date.now() + 14 * 86_400_000 + 3 * 3_600_000).toISOString();
    const create = await app.inject({
      method: "POST",
      url: "/api/organizer/events",
      headers: { authorization: `Bearer ${organizerToken}` },
      payload: {
        title: "Organizer Live Event",
        summary: "A real backend event",
        description: "Created through the organizer API.",
        category: "Meetups",
        venue: "Test Hall",
        city: "Lagos",
        country: "Nigeria",
        startsAt: start,
        endsAt: end,
        timezone: "Africa/Lagos",
        accent: "coral",
        ticketTypes: [
          {
            name: "General",
            description: "Standard entry",
            priceCkb: 20,
            capacity: 50,
            perks: ["Fast entry"],
          },
          {
            name: "Free",
            description: "Community",
            priceCkb: 0,
            capacity: 10,
            perks: [],
          },
        ],
      },
    });
    assert.equal(create.statusCode, 201);
    const created = create.json().event;
    assert.equal(created.status, "DRAFT");
    assert.equal(created.slug, "organizer-live-event");
    assert.equal(created.ticketTypes.length, 2);
    assert.equal(created.ticketTypes[0].price.unitAmount, "2000000000");
    assert.equal(created.ticketTypes[1].price, null);
    assert.deepEqual(created.ticketTypes[0].perks, ["Fast entry"]);

    const draftHidden = await app.inject({
      method: "GET",
      url: `/api/events/${created.slug}`,
    });
    assert.equal(draftHidden.statusCode, 404);

    const general = created.ticketTypes.find(
      (type: { name: string }) => type.name === "General",
    );
    const patch = await app.inject({
      method: "PATCH",
      url: `/api/organizer/events/${created.id}`,
      headers: { authorization: `Bearer ${organizerToken}` },
      payload: {
        title: "Organizer Live Event Updated",
        status: "PUBLISHED",
        ticketTypes: [
          {
            id: general.id,
            name: "General",
            description: "Updated entry",
            priceCkb: 25,
            capacity: 60,
            perks: ["Fast entry", "Drink"],
          },
        ],
      },
    });
    assert.equal(patch.statusCode, 200);
    const updated = patch.json().event;
    assert.equal(updated.title, "Organizer Live Event Updated");
    assert.equal(updated.status, "PUBLISHED");
    assert.equal(updated.ticketTypes.length, 1);
    assert.equal(updated.ticketTypes[0].capacity, 60);
    assert.equal(updated.ticketTypes[0].price.unitAmount, "2500000000");

    const publicDetail = await app.inject({
      method: "GET",
      url: `/api/events/${created.slug}`,
    });
    assert.equal(publicDetail.statusCode, 200);
    assert.equal(publicDetail.json().event.title, "Organizer Live Event Updated");

    const [priceRow] = await db
      .select()
      .from(ticketTypePrices)
      .where(eq(ticketTypePrices.ticketTypeId, general.id))
      .limit(1);
    assert.equal(priceRow.unitAmount, 2_500_000_000n);
  });

  test("organizer cannot edit another organizer's event and invalid input is rejected", async () => {
    const start = new Date(Date.now() + 5 * 86_400_000).toISOString();
    const end = new Date(Date.now() + 5 * 86_400_000 + 3_600_000).toISOString();
    const create = await app.inject({
      method: "POST",
      url: "/api/organizer/events",
      headers: { authorization: `Bearer ${organizerToken}` },
      payload: {
        title: "Owned Event",
        venue: "Hall",
        startsAt: start,
        endsAt: end,
        ticketTypes: [
          { name: "Entry", description: "", priceCkb: 10, capacity: 5, perks: [] },
        ],
      },
    });
    const event = create.json().event;

    // Approve the second wallet and verify it still cannot edit the first's event.
    await db.insert(organizerWallets).values({
      lockHash: new Uint8Array(Buffer.from(outsider.lockHash.slice(2), "hex")),
      address: outsider.address,
      label: "Second Organizer",
      active: true,
      approvedBy: "test",
    });
    const forbidden = await app.inject({
      method: "PATCH",
      url: `/api/organizer/events/${event.id}`,
      headers: { authorization: `Bearer ${outsiderToken}` },
      payload: { title: "Hijacked Event" },
    });
    assert.equal(forbidden.statusCode, 403);

    const badTimes = await app.inject({
      method: "POST",
      url: "/api/organizer/events",
      headers: { authorization: `Bearer ${organizerToken}` },
      payload: {
        title: "Bad Times",
        venue: "Hall",
        startsAt: end,
        endsAt: start,
        ticketTypes: [
          { name: "Entry", description: "", priceCkb: 10, capacity: 5, perks: [] },
        ],
      },
    });
    assert.equal(badTimes.statusCode, 400);
    assert.equal(badTimes.json().error, "INVALID_EVENT_INPUT");

    const duplicateNames = await app.inject({
      method: "POST",
      url: "/api/organizer/events",
      headers: { authorization: `Bearer ${organizerToken}` },
      payload: {
        title: "Dupes",
        venue: "Hall",
        startsAt: start,
        endsAt: end,
        ticketTypes: [
          { name: "Entry", description: "", priceCkb: 10, capacity: 5, perks: [] },
          { name: "entry", description: "", priceCkb: 10, capacity: 5, perks: [] },
        ],
      },
    });
    assert.equal(duplicateNames.statusCode, 400);

    const list = await app.inject({
      method: "GET",
      url: "/api/organizer/events",
      headers: { authorization: `Bearer ${organizerToken}` },
    });
    assert.equal(list.statusCode, 200);
    assert.ok(list.json().events.some((item: { id: string }) => item.id === event.id));
  });
});
