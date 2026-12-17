// Organizer event management service.
//
// All functions assume the caller has already authenticated the wallet session
// and verified organizer allowlist membership. Every mutation checks event
// ownership by organizerUserId.

import { and, eq, inArray } from "drizzle-orm";

import type { Database } from "../db/client.js";
import {
  assets,
  events,
  orders,
  ticketTypePrices,
  ticketTypes,
  tickets,
  users,
} from "../db/schema.js";
import {
  baseEventQuery,
  hydrateEvents,
  type PublicEventView,
} from "./service.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CKB_SHANNONS = 100_000_000n;
const ACCENTS = new Set(["lime", "coral", "ink"]);

export type OrganizerErrorCode =
  | "INVALID_EVENT_INPUT"
  | "EVENT_NOT_FOUND"
  | "ORGANIZER_FORBIDDEN"
  | "EVENT_NOT_PUBLISHABLE"
  | "TICKET_TYPE_IN_USE"
  | "EVENT_STORAGE_UNAVAILABLE";

const STATUS_BY_CODE: Record<OrganizerErrorCode, number> = {
  INVALID_EVENT_INPUT: 400,
  EVENT_NOT_FOUND: 404,
  ORGANIZER_FORBIDDEN: 403,
  EVENT_NOT_PUBLISHABLE: 409,
  TICKET_TYPE_IN_USE: 409,
  EVENT_STORAGE_UNAVAILABLE: 503,
};

export class OrganizerError extends Error {
  readonly statusCode: number;
  constructor(
    readonly code: OrganizerErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "OrganizerError";
    this.statusCode = STATUS_BY_CODE[code];
  }
}

export function isOrganizerError(error: unknown): error is OrganizerError {
  return error instanceof OrganizerError;
}

export interface OrganizerEventStats {
  paidOrders: number;
  ticketsIssued: number;
  checkedIn: number;
}

export type OrganizerEventView = PublicEventView & { stats: OrganizerEventStats };

export interface OrganizerTicketTypeInput {
  id?: string;
  name: string;
  description: string;
  priceCkb: number;
  capacity: number;
  perks: string[];
}

export interface OrganizerEventInput {
  title?: unknown;
  description?: unknown;
  summary?: unknown;
  category?: unknown;
  venue?: unknown;
  city?: unknown;
  country?: unknown;
  startsAt?: unknown;
  endsAt?: unknown;
  timezone?: unknown;
  coverUrl?: unknown;
  accent?: unknown;
  status?: unknown;
  ticketTypes?: unknown;
}

interface ParsedTicketType {
  id?: string;
  name: string;
  description: string;
  priceCkb: number;
  capacity: number;
  perks: string[];
}

function invalid(message: string): never {
  throw new OrganizerError("INVALID_EVENT_INPUT", message);
}

function requiredString(value: unknown, field: string, min: number, max: number): string {
  if (typeof value !== "string") invalid(`${field} is required.`);
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) {
    invalid(`${field} must be between ${min} and ${max} characters.`);
  }
  return trimmed;
}

function optionalString(value: unknown, field: string, max: number, fallback = ""): string {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "string") invalid(`${field} must be a string.`);
  const trimmed = value.trim();
  if (trimmed.length > max) invalid(`${field} must be at most ${max} characters.`);
  return trimmed;
}

function parseDate(value: unknown, field: string): Date {
  if (typeof value !== "string" || value.trim() === "") {
    invalid(`${field} is required.`);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) invalid(`${field} must be a valid timestamp.`);
  return date;
}

function parseTicketTypes(value: unknown): ParsedTicketType[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 20) {
    invalid("ticketTypes must contain between 1 and 20 ticket types.");
  }
  const seenNames = new Set<string>();
  const types: ParsedTicketType[] = [];
  for (const [index, raw] of value.entries()) {
    if (typeof raw !== "object" || raw === null) {
      invalid(`ticketTypes[${index}] must be an object.`);
    }
    const record = raw as Record<string, unknown>;
    const name = requiredString(record.name, `ticketTypes[${index}].name`, 1, 80);
    const key = name.toLowerCase();
    if (seenNames.has(key)) {
      invalid(`Duplicate ticket type name: ${name}`);
    }
    seenNames.add(key);
    const description = optionalString(
      record.description,
      `ticketTypes[${index}].description`,
      500,
    );
    const priceRaw = record.priceCkb;
    const priceCkb =
      typeof priceRaw === "number"
        ? priceRaw
        : typeof priceRaw === "string" && priceRaw.trim() !== ""
          ? Number(priceRaw)
          : Number.NaN;
    if (!Number.isInteger(priceCkb) || priceCkb < 0 || priceCkb > 1_000_000_000) {
      invalid(`ticketTypes[${index}].priceCkb must be a non-negative integer.`);
    }
    const capacityRaw = record.capacity;
    const capacity =
      typeof capacityRaw === "number"
        ? capacityRaw
        : typeof capacityRaw === "string" && capacityRaw.trim() !== ""
          ? Number(capacityRaw)
          : Number.NaN;
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 100_000) {
      invalid(`ticketTypes[${index}].capacity must be between 1 and 100000.`);
    }
    let perks: string[] = [];
    if (record.perks !== undefined) {
      if (
        !Array.isArray(record.perks) ||
        record.perks.length > 12 ||
        record.perks.some((perk) => typeof perk !== "string" || perk.length > 80)
      ) {
        invalid(`ticketTypes[${index}].perks must be up to 12 strings.`);
      }
      perks = (record.perks as string[]).map((perk) => perk.trim()).filter(Boolean);
    }
    let id: string | undefined;
    if (record.id !== undefined && record.id !== null && record.id !== "") {
      if (typeof record.id !== "string" || !UUID_PATTERN.test(record.id)) {
        invalid(`ticketTypes[${index}].id must be a UUID.`);
      }
      id = record.id;
    }
    types.push({ id, name, description, priceCkb, capacity, perks });
  }
  return types;
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

async function getCkbAsset(db: Database) {
  const [asset] = await db
    .select()
    .from(assets)
    .where(
      and(
        eq(assets.network, "testnet"),
        eq(assets.kind, "CKB"),
        eq(assets.active, true),
      ),
    )
    .limit(1);
  if (!asset) {
    throw new OrganizerError(
      "EVENT_STORAGE_UNAVAILABLE",
      "Active CKB testnet asset is not configured.",
    );
  }
  return asset;
}

async function upsertTicketPrice(
  tx: Database,
  ticketTypeId: string,
  assetId: string,
  priceCkb: number,
): Promise<void> {
  if (priceCkb > 0) {
    const unitAmount = BigInt(priceCkb) * CKB_SHANNONS;
    const [existing] = await tx
      .select()
      .from(ticketTypePrices)
      .where(
        and(
          eq(ticketTypePrices.ticketTypeId, ticketTypeId),
          eq(ticketTypePrices.assetId, assetId),
        ),
      )
      .limit(1);
    if (existing) {
      await tx
        .update(ticketTypePrices)
        .set({ unitAmount })
        .where(
          and(
            eq(ticketTypePrices.ticketTypeId, ticketTypeId),
            eq(ticketTypePrices.assetId, assetId),
          ),
        );
    } else {
      await tx.insert(ticketTypePrices).values({
        ticketTypeId,
        assetId,
        unitAmount,
      });
    }
  } else {
    await tx
      .delete(ticketTypePrices)
      .where(
        and(
          eq(ticketTypePrices.ticketTypeId, ticketTypeId),
          eq(ticketTypePrices.assetId, assetId),
        ),
      );
  }
}

async function statsForEvents(
  db: Database,
  eventIds: string[],
): Promise<Map<string, OrganizerEventStats>> {
  const stats = new Map<string, OrganizerEventStats>();
  for (const id of eventIds) {
    stats.set(id, { paidOrders: 0, ticketsIssued: 0, checkedIn: 0 });
  }
  if (eventIds.length === 0) return stats;

  const orderRows = await db
    .select({ eventId: orders.eventId, status: orders.status })
    .from(orders)
    .where(inArray(orders.eventId, eventIds));
  const paidOrderStatuses = new Set([
    "PAID",
    "TICKET_ISSUED",
    "ISSUANCE_FAILED",
    "PAID_UNFULFILLED",
  ]);
  for (const row of orderRows) {
    if (paidOrderStatuses.has(row.status)) {
      const entry = stats.get(row.eventId);
      if (entry) entry.paidOrders += 1;
    }
  }

  const ticketRows = await db
    .select({ eventId: tickets.eventId, status: tickets.status })
    .from(tickets)
    .where(inArray(tickets.eventId, eventIds));
  for (const row of ticketRows) {
    const entry = stats.get(row.eventId);
    if (!entry) continue;
    if (row.status === "ISSUED" || row.status === "CHECKED_IN") {
      entry.ticketsIssued += 1;
    }
    if (row.status === "CHECKED_IN") entry.checkedIn += 1;
  }
  return stats;
}

async function hydrateOwnedEvent(
  db: Database,
  userId: string,
  eventId: string,
): Promise<OrganizerEventView> {
  if (!UUID_PATTERN.test(eventId)) {
    throw new OrganizerError("EVENT_NOT_FOUND", "Event was not found.");
  }
  const [row] = await baseEventQuery(db)
    .where(eq(events.id, eventId))
    .limit(1);
  if (!row) {
    throw new OrganizerError("EVENT_NOT_FOUND", "Event was not found.");
  }
  if (row.event.organizerUserId !== userId) {
    throw new OrganizerError(
      "ORGANIZER_FORBIDDEN",
      "You do not manage this event.",
    );
  }
  const [event] = await hydrateEvents(db, [row]);
  if (!event) throw new OrganizerError("EVENT_NOT_FOUND", "Event was not found.");
  const stats = await statsForEvents(db, [eventId]);
  return { ...event, stats: stats.get(eventId) ?? { paidOrders: 0, ticketsIssued: 0, checkedIn: 0 } };
}

export async function getOrganizerEvent(
  db: Database,
  userId: string,
  eventId: string,
): Promise<OrganizerEventView> {
  return hydrateOwnedEvent(db, userId, eventId);
}

export async function listOrganizerEvents(
  db: Database,
  userId: string,
): Promise<OrganizerEventView[]> {
  const rows = await baseEventQuery(db).where(eq(events.organizerUserId, userId));
  const views = await hydrateEvents(db, rows);
  const stats = await statsForEvents(
    db,
    views.map((view) => view.id),
  );
  return views
    .map((view) => ({
      ...view,
      stats: stats.get(view.id) ?? { paidOrders: 0, ticketsIssued: 0, checkedIn: 0 },
    }))
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

export async function createOrganizerEvent(
  db: Database,
  userId: string,
  input: OrganizerEventInput,
): Promise<OrganizerEventView> {
  const title = requiredString(input.title, "title", 3, 120);
  const description = optionalString(input.description, "description", 5000);
  const summary = optionalString(input.summary, "summary", 300);
  const category = optionalString(input.category, "category", 60, "Meetups");
  const venue = requiredString(input.venue, "venue", 1, 200);
  const city = optionalString(input.city, "city", 100);
  const country = optionalString(input.country, "country", 100);
  const startsAt = parseDate(input.startsAt, "startsAt");
  const endsAt = parseDate(input.endsAt, "endsAt");
  if (endsAt.getTime() <= startsAt.getTime()) {
    invalid("endsAt must be after startsAt.");
  }
  const timezone = optionalString(input.timezone, "timezone", 64, "UTC") || "UTC";
  const coverUrl =
    input.coverUrl === undefined || input.coverUrl === null || input.coverUrl === ""
      ? null
      : optionalString(input.coverUrl, "coverUrl", 1000);
  const accent = optionalString(input.accent, "accent", 20, "lime") || "lime";
  if (!ACCENTS.has(accent)) invalid("accent must be lime, coral, or ink.");
  let status: "DRAFT" | "PUBLISHED" = "DRAFT";
  if (input.status !== undefined) {
    if (input.status !== "DRAFT" && input.status !== "PUBLISHED") {
      invalid("New events must be created as DRAFT or PUBLISHED.");
    }
    if (input.status === "PUBLISHED" && endsAt.getTime() <= Date.now()) {
      throw new OrganizerError(
        "EVENT_NOT_PUBLISHABLE",
        "Cannot publish an event that has already ended.",
      );
    }
    status = input.status;
  }
  const drafts = parseTicketTypes(input.ticketTypes);

  const createdId = await db.transaction(async (tx) => {
    const scoped = tx as unknown as Database;
    const asset = await getCkbAsset(scoped);
    const baseSlug = slugify(title) || "event";
    let slug = baseSlug;
    let suffix = 2;
    while (
      (
        await tx
          .select({ id: events.id })
          .from(events)
          .where(eq(events.slug, slug))
          .limit(1)
      ).length > 0
    ) {
      slug = `${baseSlug}-${suffix}`;
      suffix += 1;
    }

    const [event] = await tx
      .insert(events)
      .values({
        organizerUserId: userId,
        title,
        slug,
        description,
        summary,
        category,
        venue,
        city,
        country,
        startsAt,
        endsAt,
        timezone,
        status,
        coverUrl,
        accent,
      })
      .returning({ id: events.id });
    if (!event) throw new Error("Event insert returned no row.");

    for (const draft of drafts) {
      const [type] = await tx
        .insert(ticketTypes)
        .values({
          eventId: event.id,
          name: draft.name,
          description: draft.description,
          capacity: draft.capacity,
          status: "ACTIVE",
          perks: draft.perks,
        })
        .returning({ id: ticketTypes.id });
      if (!type) throw new Error("Ticket type insert returned no row.");
      await upsertTicketPrice(scoped, type.id, asset.id, draft.priceCkb);
    }
    return event.id;
  });

  return hydrateOwnedEvent(db, userId, createdId);
}

export async function updateOrganizerEvent(
  db: Database,
  userId: string,
  eventId: string,
  input: OrganizerEventInput,
): Promise<OrganizerEventView> {
  if (!UUID_PATTERN.test(eventId)) {
    throw new OrganizerError("EVENT_NOT_FOUND", "Event was not found.");
  }
  const [existing] = await db
    .select()
    .from(events)
    .where(eq(events.id, eventId))
    .limit(1);
  if (!existing) {
    throw new OrganizerError("EVENT_NOT_FOUND", "Event was not found.");
  }
  if (existing.organizerUserId !== userId) {
    throw new OrganizerError("ORGANIZER_FORBIDDEN", "You do not manage this event.");
  }

  const patch: Partial<typeof events.$inferInsert> = { updatedAt: new Date() };
  if (input.title !== undefined) patch.title = requiredString(input.title, "title", 3, 120);
  if (input.description !== undefined) {
    patch.description = optionalString(input.description, "description", 5000);
  }
  if (input.summary !== undefined) patch.summary = optionalString(input.summary, "summary", 300);
  if (input.category !== undefined) {
    patch.category = optionalString(input.category, "category", 60, "Meetups");
  }
  if (input.venue !== undefined) patch.venue = requiredString(input.venue, "venue", 1, 200);
  if (input.city !== undefined) patch.city = optionalString(input.city, "city", 100);
  if (input.country !== undefined) patch.country = optionalString(input.country, "country", 100);
  if (input.startsAt !== undefined) patch.startsAt = parseDate(input.startsAt, "startsAt");
  if (input.endsAt !== undefined) patch.endsAt = parseDate(input.endsAt, "endsAt");
  const finalStart = patch.startsAt ?? existing.startsAt;
  const finalEnd = patch.endsAt ?? existing.endsAt;
  if (finalEnd.getTime() <= finalStart.getTime()) {
    invalid("endsAt must be after startsAt.");
  }
  if (input.timezone !== undefined) {
    patch.timezone = optionalString(input.timezone, "timezone", 64, "UTC") || "UTC";
  }
  if (input.coverUrl !== undefined) {
    patch.coverUrl =
      input.coverUrl === null || input.coverUrl === ""
        ? null
        : optionalString(input.coverUrl, "coverUrl", 1000);
  }
  if (input.accent !== undefined) {
    const accent = optionalString(input.accent, "accent", 20, "lime");
    if (!ACCENTS.has(accent)) invalid("accent must be lime, coral, or ink.");
    patch.accent = accent;
  }
  if (input.status !== undefined) {
    if (
      input.status !== "DRAFT" &&
      input.status !== "PUBLISHED" &&
      input.status !== "CANCELLED"
    ) {
      invalid("status must be DRAFT, PUBLISHED, or CANCELLED.");
    }
    if (existing.status === "ENDED") {
      throw new OrganizerError("EVENT_NOT_PUBLISHABLE", "Ended events cannot be changed.");
    }
    if (existing.status === "CANCELLED" && input.status !== "CANCELLED") {
      throw new OrganizerError(
        "EVENT_NOT_PUBLISHABLE",
        "Cancelled events cannot be reopened.",
      );
    }
    if (input.status === "PUBLISHED" && finalEnd.getTime() <= Date.now()) {
      throw new OrganizerError(
        "EVENT_NOT_PUBLISHABLE",
        "Cannot publish an event that has already ended.",
      );
    }
    patch.status = input.status;
  }

  const drafts =
    input.ticketTypes !== undefined ? parseTicketTypes(input.ticketTypes) : null;

  await db.transaction(async (tx) => {
    const scoped = tx as unknown as Database;
    const asset = await getCkbAsset(scoped);

    if (drafts) {
      const existingTypes = await tx
        .select()
        .from(ticketTypes)
        .where(eq(ticketTypes.eventId, eventId));
      const existingById = new Map(existingTypes.map((type) => [type.id, type]));
      const keptIds = new Set<string>();

      for (const draft of drafts) {
        if (draft.id) {
          const current = existingById.get(draft.id);
          if (!current) {
            invalid(`Ticket type ${draft.id} does not belong to this event.`);
          }
          if (draft.capacity < current.reserved + current.sold) {
            invalid(
              `Capacity for ${draft.name} cannot be below ${current.reserved + current.sold} already reserved/sold.`,
            );
          }
          const nextStatus =
            draft.capacity - current.reserved - current.sold <= 0
              ? "SOLD_OUT"
              : current.status === "SOLD_OUT"
                ? "ACTIVE"
                : current.status;
          await tx
            .update(ticketTypes)
            .set({
              name: draft.name,
              description: draft.description,
              capacity: draft.capacity,
              status: nextStatus,
              perks: draft.perks,
              updatedAt: new Date(),
            })
            .where(eq(ticketTypes.id, draft.id));
          await upsertTicketPrice(scoped, draft.id, asset.id, draft.priceCkb);
          keptIds.add(draft.id);
        } else {
          const [created] = await tx
            .insert(ticketTypes)
            .values({
              eventId,
              name: draft.name,
              description: draft.description,
              capacity: draft.capacity,
              status: "ACTIVE",
              perks: draft.perks,
            })
            .returning({ id: ticketTypes.id });
          if (!created) throw new Error("Ticket type insert returned no row.");
          await upsertTicketPrice(scoped, created.id, asset.id, draft.priceCkb);
          keptIds.add(created.id);
        }
      }

      for (const current of existingTypes) {
        if (keptIds.has(current.id)) continue;
        const [order] = await tx
          .select({ id: orders.id })
          .from(orders)
          .where(eq(orders.ticketTypeId, current.id))
          .limit(1);
        const [ticket] = await tx
          .select({ id: tickets.id })
          .from(tickets)
          .where(eq(tickets.ticketTypeId, current.id))
          .limit(1);
        if (order || ticket) {
          throw new OrganizerError(
            "TICKET_TYPE_IN_USE",
            `Ticket type "${current.name}" has orders or tickets and cannot be removed.`,
          );
        }
        await tx
          .delete(ticketTypePrices)
          .where(eq(ticketTypePrices.ticketTypeId, current.id));
        await tx.delete(ticketTypes).where(eq(ticketTypes.id, current.id));
      }
    }

    if (patch.status === "PUBLISHED") {
      const remainingTypes = await tx
        .select({ id: ticketTypes.id })
        .from(ticketTypes)
        .where(eq(ticketTypes.eventId, eventId));
      if (remainingTypes.length === 0) {
        throw new OrganizerError(
          "EVENT_NOT_PUBLISHABLE",
          "Add at least one ticket type before publishing.",
        );
      }
    }

    await tx.update(events).set(patch).where(eq(events.id, eventId));
  });

  return hydrateOwnedEvent(db, userId, eventId);
}
