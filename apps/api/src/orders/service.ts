// Order creation and reservation.
//
// Order creation is the only place inventory is reserved. It runs in one
// transaction that locks the ticket type row, re-checks availability, inserts
// the order, and increments `reserved`. The client never supplies a price; the
// price is resolved from `ticket_type_prices` for the order's asset.
//
// Checkout-intent signature verification is the caller's responsibility. This
// service receives an authenticated `userId` and a signature that has already
// been verified against the canonical intent. It still validates shape,
// network, asset enablement, and server-side price.

import { and, eq, sql } from "drizzle-orm";

import {
  assertAssetEnabled,
  assetDescriptorFromRow,
  networkCurrency,
} from "../assets/asset.js";
import type { AssetDescriptor, AssetNetwork } from "../assets/types.js";
import {
  resolveAsset,
} from "../assets/repository.js";
import type { Database } from "../db/client.js";
import {
  assets,
  events,
  orders,
  ticketTypePrices,
  ticketTypes,
} from "../db/schema.js";
import { enqueueJob } from "../jobs/repository.js";
import { OrderError } from "./errors.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const DEFAULT_RESERVATION_SECONDS = 15 * 60;
const MIN_RESERVATION_SECONDS = 60;
const MAX_RESERVATION_SECONDS = 60 * 60;

export interface CreateOrderInput {
  /** Authenticated wallet user. Never taken from the request body directly. */
  userId: string;
  network: AssetNetwork;
  eventId: string;
  ticketTypeId: string;
  assetId?: string | null;
  assetSymbol?: string | null;
  recipientAddress: string;
  recipientLockHash: Uint8Array;
  /** Canonical intent the wallet signed. Stored verbatim for non-repudiation. */
  checkoutIntent: Record<string, unknown>;
  checkoutSignature: string;
  checkoutNonce: string;
  idempotencyKey: string;
  udtEnabled: boolean;
  reservationSeconds?: number;
  now?: Date;
}

export interface CreateOrderResult {
  order: typeof orders.$inferSelect;
  /** True when an existing order satisfied the same idempotency key. */
  reused: boolean;
}

function assertUuid(value: string, field: string): void {
  if (!UUID_PATTERN.test(value)) {
    throw new OrderError("INVALID_ORDER_INPUT", `${field} must be a UUID.`);
  }
}

function assertNonEmpty(value: string, field: string): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new OrderError("INVALID_ORDER_INPUT", `${field} is required.`);
  }
}

function postgresErrorInfo(
  error: unknown,
): { code: string | null; constraint: string | null } {
  let current: unknown = error;
  for (let depth = 0; depth < 3 && current; depth += 1) {
    if (typeof current === "object") {
      const record = current as Record<string, unknown>;
      if (typeof record.code === "string") {
        return {
          code: record.code,
          constraint:
            typeof record.constraint_name === "string"
              ? record.constraint_name
              : typeof record.constraint === "string"
                ? record.constraint
                : null,
        };
      }
      current = record.cause;
    } else {
      break;
    }
  }
  return { code: null, constraint: null };
}

function mapUniqueViolation(error: unknown): OrderError | null {
  const { code, constraint } = postgresErrorInfo(error);
  if (code !== "23505") return null;

  if (constraint === "orders_one_active_per_user_event") {
    return new OrderError(
      "ORDER_ALREADY_ACTIVE",
      "This wallet already has an active order for this event.",
    );
  }
  if (constraint === "orders_checkout_nonce_unique") {
    return new OrderError(
      "CHECKOUT_NONCE_REUSED",
      "This checkout nonce has already been used.",
    );
  }
  if (constraint === "orders_user_idempotency_key") {
    return new OrderError(
      "ORDER_IDEMPOTENCY_CONFLICT",
      "This idempotency key is already in use.",
    );
  }
  return null;
}

function sameIdempotentRequest(
  order: typeof orders.$inferSelect,
  input: CreateOrderInput,
): boolean {
  return (
    order.eventId === input.eventId &&
    order.ticketTypeId === input.ticketTypeId &&
    order.recipientAddress === input.recipientAddress &&
    order.checkoutNonce === input.checkoutNonce &&
    order.checkoutSignature === input.checkoutSignature
  );
}

async function loadEnabledAsset(
  db: Database,
  input: CreateOrderInput,
): Promise<AssetDescriptor> {
  return resolveAsset(db, {
    network: input.network,
    assetId: input.assetId ?? null,
    symbol: input.assetSymbol ?? null,
    udtEnabled: input.udtEnabled,
  });
}

export async function createOrder(
  db: Database,
  input: CreateOrderInput,
): Promise<CreateOrderResult> {
  assertUuid(input.userId, "userId");
  assertUuid(input.eventId, "eventId");
  assertUuid(input.ticketTypeId, "ticketTypeId");
  assertNonEmpty(input.recipientAddress, "recipientAddress");
  assertNonEmpty(input.checkoutSignature, "checkoutSignature");
  assertNonEmpty(input.checkoutNonce, "checkoutNonce");
  assertNonEmpty(input.idempotencyKey, "idempotencyKey");

  if (!(input.recipientLockHash instanceof Uint8Array)) {
    throw new OrderError(
      "INVALID_ORDER_INPUT",
      "recipientLockHash must be bytes.",
    );
  }
  if (input.recipientLockHash.length !== 32) {
    throw new OrderError(
      "INVALID_ORDER_INPUT",
      "recipientLockHash must be 32 bytes.",
    );
  }
  if (input.recipientLockHash.every((byte) => byte === 0)) {
    throw new OrderError(
      "INVALID_ORDER_INPUT",
      "recipientLockHash must not be all zero.",
    );
  }
  if (
    input.checkoutIntent === null ||
    typeof input.checkoutIntent !== "object" ||
    Array.isArray(input.checkoutIntent)
  ) {
    throw new OrderError(
      "INVALID_ORDER_INPUT",
      "checkoutIntent must be an object.",
    );
  }

  const reservationSeconds =
    input.reservationSeconds ?? DEFAULT_RESERVATION_SECONDS;
  if (
    !Number.isInteger(reservationSeconds) ||
    reservationSeconds < MIN_RESERVATION_SECONDS ||
    reservationSeconds > MAX_RESERVATION_SECONDS
  ) {
    throw new OrderError(
      "INVALID_ORDER_INPUT",
      `reservationSeconds must be between ${MIN_RESERVATION_SECONDS} and ${MAX_RESERVATION_SECONDS}.`,
    );
  }

  // Resolve identity and enablement before opening the transaction so unknown or
  // disabled assets fail without taking a row lock. Re-check inside the
  // transaction below.
  const descriptor = await loadEnabledAsset(db, input);
  const now = input.now ?? new Date();
  const reservationExpiresAt = new Date(
    now.getTime() + reservationSeconds * 1000,
  );

  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(orders)
        .where(
          and(
            eq(orders.userId, input.userId),
            eq(orders.idempotencyKey, input.idempotencyKey),
          ),
        )
        .limit(1);

      if (existing) {
        if (!sameIdempotentRequest(existing, input)) {
          throw new OrderError(
            "ORDER_IDEMPOTENCY_CONFLICT",
            "This idempotency key was used for a different order request.",
          );
        }
        return { order: existing, reused: true };
      }

      const [assetRow] = await tx
        .select()
        .from(assets)
        .where(eq(assets.id, descriptor.id))
        .limit(1);
      if (!assetRow) {
        throw new OrderError(
          "INVALID_ORDER_INPUT",
          "Asset disappeared before reservation.",
        );
      }
      const asset = assetDescriptorFromRow(assetRow);
      assertAssetEnabled(asset, { udtEnabled: input.udtEnabled });
      if (asset.network !== input.network) {
        throw new OrderError(
          "INVALID_ORDER_INPUT",
          "Asset network changed before reservation.",
        );
      }

      const [ticketType] = await tx
        .select()
        .from(ticketTypes)
        .where(eq(ticketTypes.id, input.ticketTypeId))
        .for("update")
        .limit(1);

      if (!ticketType || ticketType.eventId !== input.eventId) {
        throw new OrderError(
          "TICKET_TYPE_NOT_AVAILABLE",
          "Ticket type does not exist for this event.",
        );
      }

      const [event] = await tx
        .select()
        .from(events)
        .where(eq(events.id, input.eventId))
        .limit(1);

      if (!event || event.status !== "PUBLISHED") {
        throw new OrderError(
          "EVENT_NOT_AVAILABLE",
          "Event is not available for sale.",
        );
      }
      if (now.getTime() >= event.endsAt.getTime()) {
        throw new OrderError("EVENT_NOT_AVAILABLE", "Event has ended.");
      }
      if (ticketType.status !== "ACTIVE") {
        throw new OrderError(
          "TICKET_TYPE_NOT_AVAILABLE",
          "Ticket type is not on sale.",
        );
      }
      if (
        ticketType.salesStartAt &&
        now.getTime() < ticketType.salesStartAt.getTime()
      ) {
        throw new OrderError(
          "TICKET_TYPE_NOT_AVAILABLE",
          "Ticket sales have not started.",
        );
      }
      if (
        ticketType.salesEndAt &&
        now.getTime() > ticketType.salesEndAt.getTime()
      ) {
        throw new OrderError(
          "TICKET_TYPE_NOT_AVAILABLE",
          "Ticket sales have ended.",
        );
      }
      if (
        ticketType.capacity - ticketType.reserved - ticketType.sold <
        1
      ) {
        throw new OrderError("TICKET_SOLD_OUT", "This ticket is sold out.");
      }

      const [price] = await tx
        .select({ unitAmount: ticketTypePrices.unitAmount })
        .from(ticketTypePrices)
        .where(
          and(
            eq(ticketTypePrices.ticketTypeId, input.ticketTypeId),
            eq(ticketTypePrices.assetId, asset.id),
          ),
        )
        .limit(1);

      if (!price || price.unitAmount <= 0n) {
        throw new OrderError(
          "TICKET_TYPE_NOT_AVAILABLE",
          "No price is configured for this ticket type and asset.",
        );
      }

      const unitPrice = price.unitAmount;
      const totalUnits = unitPrice; // quantity is fixed at 1 for the MVP.

      const reserved = await tx
        .update(ticketTypes)
        .set({
          reserved: sql`${ticketTypes.reserved} + 1`,
          version: sql`${ticketTypes.version} + 1`,
          updatedAt: now,
        })
        .where(
          and(
            eq(ticketTypes.id, input.ticketTypeId),
            eq(ticketTypes.status, "ACTIVE"),
            sql`${ticketTypes.capacity} - ${ticketTypes.reserved} - ${ticketTypes.sold} >= 1`,
          ),
        )
        .returning({ id: ticketTypes.id });

      if (reserved.length === 0) {
        throw new OrderError("TICKET_SOLD_OUT", "This ticket is sold out.");
      }

      const [order] = await tx
        .insert(orders)
        .values({
          userId: input.userId,
          eventId: input.eventId,
          ticketTypeId: input.ticketTypeId,
          assetId: asset.id,
          quantity: 1,
          unitPriceUnits: unitPrice,
          totalUnits,
          status: "RESERVED",
          reservationExpiresAt,
          recipientAddress: input.recipientAddress,
          recipientLockHash: input.recipientLockHash,
          checkoutIntent: input.checkoutIntent,
          checkoutSignature: input.checkoutSignature,
          checkoutNonce: input.checkoutNonce,
          idempotencyKey: input.idempotencyKey,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      if (!order) {
        throw new Error("Order insert returned no row.");
      }

      // Release the reservation if the attendee never creates an invoice. The
      // key includes the deadline so an extended reservation can schedule a
      // distinct follow-up without colliding with this one.
      await enqueueJob(tx as unknown as Database, {
        type: "EXPIRE_RESERVATION",
        payload: { orderId: order.id },
        dedupeKey: `expire:${order.id}:${reservationExpiresAt.getTime()}`,
        runAt: reservationExpiresAt,
      });

      return { order, reused: false };
    });
  } catch (error) {
    const mapped = mapUniqueViolation(error);
    if (mapped) throw mapped;
    throw error;
  }
}

export interface GetOrderInput {
  orderId: string;
  /** When set, the order must belong to this user. */
  userId?: string;
}

export async function getOrder(
  db: Database,
  { orderId, userId }: GetOrderInput,
): Promise<typeof orders.$inferSelect> {
  assertUuid(orderId, "orderId");
  if (userId !== undefined) assertUuid(userId, "userId");

  const conditions = [eq(orders.id, orderId)];
  if (userId !== undefined) conditions.push(eq(orders.userId, userId));

  const [order] = await db
    .select()
    .from(orders)
    .where(and(...conditions))
    .limit(1);

  if (!order) {
    throw new OrderError("ORDER_NOT_FOUND", "Order was not found.");
  }
  return order;
}

/** Currency the merchant invoice for this order must use. */
export function orderCurrency(network: AssetNetwork): string {
  return networkCurrency(network);
}
