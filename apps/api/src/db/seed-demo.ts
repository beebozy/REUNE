// Demo event catalog for local Fiber checkout testing.
//
// The product UI carries a local marketplace catalog keyed by demo ids
// (`evt_neon_freq`, `tt_nf_ga`, ...). The backend order service requires the
// UUID identifiers stored in `events` / `ticket_types`, so this module seeds
// the same paid events and ticket types with deterministic UUIDs. The web app
// maps its demo ids to these UUIDs in `product/lib/liveCatalog.ts`.
//
// This is local/dev-only demo data. It never enables a UDT and never touches
// existing ticket inventory counters after the first insert.

import { eq } from "drizzle-orm";

import { assets, events, ticketTypes, ticketTypePrices, users } from "./schema.js";
import type { Database } from "./client.js";
import { seedAssets } from "./seed.js";

const CKB_SHANNONS = 100_000_000n;

function daysFromNow(days: number, hour: number, minute = 0): Date {
  const date = new Date();
  date.setDate(date.getDate() + days);
  date.setHours(hour, minute, 0, 0);
  return date;
}

const DEMO_ORGANIZER = {
  id: "6bbe672f-b3a0-5c65-bbed-38b06c3f60ed",
  primaryAddress: "ckt1qreunedemoorganizerlenatestnet0000000000000000000000000000000000",
  primaryLockHash: Uint8Array.from(
    Array.from({ length: 32 }, (_, index) => index + 1),
  ),
  displayName: "Lena Ortiz (demo)",
};

interface DemoType {
  id: string;
  name: string;
  description: string;
  priceCkb: number;
  capacity: number;
  sold: number;
}

interface DemoEvent {
  id: string;
  slug: string;
  title: string;
  description: string;
  venue: string;
  startsAt: Date;
  endsAt: Date;
  status: "DRAFT" | "PUBLISHED" | "CANCELLED" | "ENDED";
  ticketTypes: DemoType[];
}

export const DEMO_CATALOG: DemoEvent[] = [
  {
    id: "55739352-4e58-50ed-8213-65971d8f69fe",
    slug: "ckb-builders-night",
    title: "CKB Builders Night",
    description: "Monthly CKB builder meetup with demos and open mic.",
    venue: "The Foundry",
    startsAt: daysFromNow(6, 18, 30),
    endsAt: daysFromNow(6, 22, 30),
    status: "PUBLISHED",
    ticketTypes: [
      {
        id: "15be14ce-db10-5566-85b3-2db5c6458542",
        name: "Supporter",
        description: "Entry plus a limited builders tee.",
        priceCkb: 12,
        capacity: 30,
        sold: 11,
      },
    ],
  },
  {
    id: "54a8e42e-f88c-5872-910b-2bceae6a2fb8",
    slug: "design-systems-workshop",
    title: "Design Systems Workshop",
    description: "Hands-on workshop for product designers and engineers.",
    venue: "Brightside Studio",
    startsAt: daysFromNow(12, 10),
    endsAt: daysFromNow(12, 17),
    status: "PUBLISHED",
    ticketTypes: [
      {
        id: "8a2ef1e7-1651-52dd-91b0-efaaebca0fe3",
        name: "Workshop seat",
        description: "One full-day seat, lunch included.",
        priceCkb: 45,
        capacity: 24,
        sold: 19,
      },
      {
        id: "259724f8-06b1-5751-993e-ebcee2ac460a",
        name: "Team pass",
        description: "Two seats for the price of 1.7.",
        priceCkb: 80,
        capacity: 8,
        sold: 3,
      },
    ],
  },
  {
    id: "3de7c730-ea47-5e61-a680-fdd22acf4c4d",
    slug: "open-ledger-summit",
    title: "Open Ledger Summit",
    description: "Three-day summit across payments, identity and open infrastructure.",
    venue: "Riverfront Convention Centre",
    startsAt: daysFromNow(34, 9),
    endsAt: daysFromNow(36, 18),
    status: "PUBLISHED",
    ticketTypes: [
      {
        id: "67de6a58-8de9-5443-bc58-3fffcce41c0f",
        name: "Early bird",
        description: "Sold out — three-day access.",
        priceCkb: 95,
        capacity: 150,
        sold: 150,
      },
      {
        id: "3d318e1e-0862-5a6d-95b3-5285be01c2d3",
        name: "Standard",
        description: "Three-day access to every track.",
        priceCkb: 120,
        capacity: 300,
        sold: 212,
      },
      {
        id: "4bb64b21-47b2-5fa3-9c15-e7590e5e92c2",
        name: "Builder",
        description: "Standard plus workshop floor and recordings.",
        priceCkb: 180,
        capacity: 60,
        sold: 34,
      },
    ],
  },
  {
    id: "724d4ec3-d9e3-5b60-8927-05db0715c3a1",
    slug: "neon-frequencies",
    title: "Neon Frequencies",
    description: "Late-night showcase of modular synths, live coding and ambient electronics.",
    venue: "Hangar 7",
    startsAt: daysFromNow(19, 20),
    endsAt: daysFromNow(20, 1),
    status: "PUBLISHED",
    ticketTypes: [
      {
        id: "d6e0abba-e306-583f-8f07-d02b7f57d0ae",
        name: "General admission",
        description: "Standing entry to all sets.",
        priceCkb: 65,
        capacity: 500,
        sold: 418,
      },
      {
        id: "050bafe9-1aa5-5f3e-b85c-8b25a32fa5e2",
        name: "Front row",
        description: "Early entry and a reserved front section.",
        priceCkb: 110,
        capacity: 80,
        sold: 61,
      },
    ],
  },
  {
    id: "f46ec638-8d5e-59ae-ae1b-558e1edd0363",
    slug: "analog-futures",
    title: "Analog Futures",
    description: "Print, film photography and tactile installations.",
    venue: "Casa Mexico",
    startsAt: daysFromNow(9, 11),
    endsAt: daysFromNow(9, 20),
    status: "PUBLISHED",
    ticketTypes: [
      {
        id: "124254bd-a555-5b1a-9904-a7fdd7caf7dc",
        name: "Entry",
        description: "General admission to the exhibition.",
        priceCkb: 30,
        capacity: 200,
        sold: 143,
      },
      {
        id: "50121f1c-6776-5161-bba6-c693286c2ab5",
        name: "Collector preview",
        description: "Early entry and curator walkthrough.",
        priceCkb: 55,
        capacity: 40,
        sold: 22,
      },
    ],
  },
  {
    id: "6cdc52fb-bf95-5a1d-9ec6-648bdee02289",
    slug: "founders-breakfast",
    title: "Founders Breakfast",
    description: "Small, no-pitch breakfast for early-stage founders and operators.",
    venue: "Canal Street Loft",
    startsAt: daysFromNow(4, 8, 30),
    endsAt: daysFromNow(4, 10, 30),
    status: "PUBLISHED",
    ticketTypes: [
      {
        id: "9d06e533-d92a-5bba-a6ad-911abdea6d7a",
        name: "Seat",
        description: "Breakfast and a facilitated table.",
        priceCkb: 25,
        capacity: 40,
        sold: 33,
      },
    ],
  },
  {
    id: "99266bb5-ea8f-591f-8e2e-f3370a034c83",
    slug: "ai-community-hack",
    title: "AI Community Hack",
    description: "One-day community build for practical AI tools.",
    venue: "The Workshop",
    startsAt: daysFromNow(22, 9),
    endsAt: daysFromNow(22, 21),
    status: "PUBLISHED",
    ticketTypes: [
      {
        id: "6d1113cc-1b95-5e53-9b3d-292c3f925e05",
        name: "Hacker",
        description: "Full-day build + meals.",
        priceCkb: 15,
        capacity: 80,
        sold: 57,
      },
    ],
  },
  {
    id: "27db274e-7951-5855-ac69-caa9988e8582",
    slug: "rooftop-film-night",
    title: "Rooftop Film Night",
    description: "A rooftop screening of cult classics and new shorts.",
    venue: "Skyline Terrace",
    startsAt: daysFromNow(27, 19, 30),
    endsAt: daysFromNow(27, 22, 30),
    status: "PUBLISHED",
    ticketTypes: [
      {
        id: "fbb6fcc6-f31a-5d37-b157-52721a9ecdb6",
        name: "Deck chair",
        description: "Reserved chair and a snack box.",
        priceCkb: 18,
        capacity: 90,
        sold: 62,
      },
      {
        id: "3986fac9-37af-5308-8009-5e780e2fd3ba",
        name: "Bring your own",
        description: "Entry, bring a chair or blanket.",
        priceCkb: 12,
        capacity: 30,
        sold: 18,
      },
    ],
  },
  {
    id: "b4829d97-a40b-570b-ad30-e952ec34b3aa",
    slug: "winter-zine-fair",
    title: "Winter Zine Fair",
    description: "Independent zine fair from the local press community.",
    venue: "Old Library Hall",
    startsAt: daysFromNow(-38, 11),
    endsAt: daysFromNow(-38, 19),
    status: "ENDED",
    ticketTypes: [
      {
        id: "8fca321e-b6d2-503e-a2d1-7cb1f5cebf24",
        name: "Entry",
        description: "General admission.",
        priceCkb: 10,
        capacity: 300,
        sold: 300,
      },
    ],
  },
];

export interface DemoSeedResult {
  eventsInserted: number;
  ticketTypesInserted: number;
  pricesInserted: number;
}

export async function seedDemoCatalog(db: Database): Promise<DemoSeedResult> {
  await seedAssets(db);

  await db
    .insert(users)
    .values(DEMO_ORGANIZER)
    .onConflictDoNothing({ target: users.id });

  const [asset] = await db
    .select()
    .from(assets)
    .where(eq(assets.network, "testnet"))
    .limit(1);
  const ckb =
    asset && asset.kind === "CKB"
      ? asset
      : (await db.select().from(assets).where(eq(assets.network, "testnet"))).find(
          (row) => row.kind === "CKB",
        );
  if (!ckb) {
    throw new Error("CKB testnet asset is missing; run db:seed first.");
  }

  let eventsInserted = 0;
  let ticketTypesInserted = 0;
  let pricesInserted = 0;

  for (const item of DEMO_CATALOG) {
    const insertedEvent = await db
      .insert(events)
      .values({
        id: item.id,
        organizerUserId: DEMO_ORGANIZER.id,
        title: item.title,
        slug: item.slug,
        description: item.description,
        venue: item.venue,
        startsAt: item.startsAt,
        endsAt: item.endsAt,
        timezone: "local",
        status: item.status,
      })
      .onConflictDoUpdate({
        target: events.id,
        set: {
          title: item.title,
          description: item.description,
          venue: item.venue,
          startsAt: item.startsAt,
          endsAt: item.endsAt,
          status: item.status,
          updatedAt: new Date(),
        },
      })
      .returning({ id: events.id });
    if (insertedEvent.length > 0) eventsInserted += 1;

    for (const type of item.ticketTypes) {
      const insertedType = await db
        .insert(ticketTypes)
        .values({
          id: type.id,
          eventId: item.id,
          name: type.name,
          description: type.description,
          capacity: type.capacity,
          sold: type.sold,
          status: "ACTIVE",
        })
        .onConflictDoNothing({ target: ticketTypes.id })
        .returning({ id: ticketTypes.id });
      if (insertedType.length > 0) ticketTypesInserted += 1;

      const insertedPrice = await db
        .insert(ticketTypePrices)
        .values({
          ticketTypeId: type.id,
          assetId: ckb.id,
          unitAmount: BigInt(type.priceCkb) * CKB_SHANNONS,
        })
        .onConflictDoNothing()
        .returning({ ticketTypeId: ticketTypePrices.ticketTypeId });
      if (insertedPrice.length > 0) pricesInserted += 1;
    }
  }

  return { eventsInserted, ticketTypesInserted, pricesInserted };
}
