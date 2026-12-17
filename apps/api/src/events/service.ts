// Public event discovery reads.
//
// Reads published events with their organizer, ticket types, live inventory
// (capacity/reserved/sold/remaining), and active testnet asset price. Draft,
// cancelled, and ended events are not exposed through the public API.

import { and, asc, eq, inArray } from "drizzle-orm";

import type { Database } from "../db/client.js";
import {
  assets,
  events,
  ticketTypePrices,
  ticketTypes,
  users,
} from "../db/schema.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface EventPriceView {
  assetId: string;
  network: string;
  kind: string;
  symbol: string;
  decimals: number;
  unitAmount: string;
}

export interface EventTicketTypeView {
  id: string;
  name: string;
  description: string;
  capacity: number;
  reserved: number;
  sold: number;
  remaining: number;
  status: string;
  perks: string[];
  price: EventPriceView | null;
}

export interface PublicEventView {
  id: string;
  slug: string;
  title: string;
  description: string;
  summary: string;
  category: string;
  venue: string;
  city: string;
  country: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  status: string;
  coverUrl: string | null;
  accent: string;
  organizer: {
    id: string;
    name: string;
    address: string;
  };
  ticketTypes: EventTicketTypeView[];
}

type EventRow = typeof events.$inferSelect;

export async function hydrateEvents(
  db: Database,
  rows: Array<{ event: EventRow; organizerName: string | null; organizerAddress: string }>,
): Promise<PublicEventView[]> {
  if (rows.length === 0) return [];
  const eventIds = rows.map((row) => row.event.id);

  const types = await db
    .select()
    .from(ticketTypes)
    .where(inArray(ticketTypes.eventId, eventIds))
    .orderBy(asc(ticketTypes.createdAt));

  const typeIds = types.map((type) => type.id);
  const prices =
    typeIds.length > 0
      ? await db
          .select({
            ticketTypeId: ticketTypePrices.ticketTypeId,
            assetId: assets.id,
            network: assets.network,
            kind: assets.kind,
            symbol: assets.symbol,
            decimals: assets.decimals,
            unitAmount: ticketTypePrices.unitAmount,
          })
          .from(ticketTypePrices)
          .innerJoin(assets, eq(ticketTypePrices.assetId, assets.id))
          .where(
            and(
              inArray(ticketTypePrices.ticketTypeId, typeIds),
              eq(assets.network, "testnet"),
              eq(assets.active, true),
            ),
          )
      : [];

  const typesByEvent = new Map<string, EventTicketTypeView[]>();
  for (const type of types) {
    const typePrices = prices.filter((price) => price.ticketTypeId === type.id);
    const ckbPrice =
      typePrices.find((price) => price.kind === "CKB") ?? typePrices[0] ?? null;
    const remaining = Math.max(0, type.capacity - type.reserved - type.sold);
    const view: EventTicketTypeView = {
      id: type.id,
      name: type.name,
      description: type.description,
      capacity: type.capacity,
      reserved: type.reserved,
      sold: type.sold,
      remaining,
      status: type.status,
      perks: Array.isArray(type.perks) ? type.perks : [],
      price: ckbPrice
        ? {
            assetId: ckbPrice.assetId,
            network: ckbPrice.network,
            kind: ckbPrice.kind,
            symbol: ckbPrice.symbol,
            decimals: ckbPrice.decimals,
            unitAmount: ckbPrice.unitAmount.toString(),
          }
        : null,
    };
    const list = typesByEvent.get(type.eventId) ?? [];
    list.push(view);
    typesByEvent.set(type.eventId, list);
  }

  return rows.map(({ event, organizerName, organizerAddress }) => ({
    id: event.id,
    slug: event.slug,
    title: event.title,
    description: event.description,
    summary: event.summary,
    category: event.category,
    venue: event.venue,
    city: event.city,
    country: event.country,
    startsAt: event.startsAt.toISOString(),
    endsAt: event.endsAt.toISOString(),
    timezone: event.timezone,
    status: event.status,
    coverUrl: event.coverUrl,
    accent: event.accent,
    organizer: {
      id: event.organizerUserId,
      name: organizerName ?? "Reune organizer",
      address: organizerAddress,
    },
    ticketTypes: typesByEvent.get(event.id) ?? [],
  }));
}

export function baseEventQuery(db: Database) {
  return db
    .select({
      event: events,
      organizerName: users.displayName,
      organizerAddress: users.primaryAddress,
    })
    .from(events)
    .innerJoin(users, eq(events.organizerUserId, users.id));
}

export async function listPublishedEvents(db: Database): Promise<PublicEventView[]> {
  const rows = await baseEventQuery(db)
    .where(eq(events.status, "PUBLISHED"))
    .orderBy(asc(events.startsAt));
  return hydrateEvents(db, rows);
}

export async function getPublishedEvent(
  db: Database,
  idOrSlug: string,
): Promise<PublicEventView | null> {
  const value = idOrSlug.trim();
  if (value.length === 0 || value.length > 200) return null;
  const rows = await baseEventQuery(db)
    .where(
      and(
        eq(events.status, "PUBLISHED"),
        UUID_PATTERN.test(value)
          ? eq(events.id, value)
          : eq(events.slug, value),
      ),
    )
    .limit(1);
  const hydrated = await hydrateEvents(db, rows);
  return hydrated[0] ?? null;
}
