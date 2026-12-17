// Database schema.
//
// The MVP is CKB-only. UDT assets are modeled so they can be enabled later, but
// they are inactive by default and rejected by the asset service unless
// UDT_ENABLED=true and an active UDT row exists.
//
// Conventions:
//   - snake_case column names, camelCase TypeScript keys.
//   - money is bigint in an asset's base units; never floating point.
//   - on-chain identifiers are bytea, not hex text.
//   - order/payment/issuance state stays separate.

import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

/** Raw bytes for CKB identifiers (locks, code hashes, tx hashes, args). */
export const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
  toDriver(value: Uint8Array): Buffer {
    return Buffer.from(value);
  },
  fromDriver(value: unknown): Uint8Array {
    return new Uint8Array(value as Buffer);
  },
});

const createdAt = timestamp("created_at", { withTimezone: true, mode: "date" })
  .notNull()
  .defaultNow();
const updatedAt = timestamp("updated_at", { withTimezone: true, mode: "date" })
  .notNull()
  .defaultNow()
  .$onUpdate(() => new Date());

// ---------------------------------------------------------------------------
// Identity and events
// ---------------------------------------------------------------------------

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  primaryAddress: text("primary_address").notNull().unique(),
  primaryLockHash: bytea("primary_lock_hash").notNull().unique(),
  displayName: text("display_name"),
  createdAt,
  updatedAt,
});

export const events = pgTable(
  "events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizerUserId: uuid("organizer_user_id")
      .notNull()
      .references(() => users.id),
    title: text("title").notNull(),
    slug: text("slug").notNull().unique(),
    description: text("description").notNull().default(""),
    summary: text("summary").notNull().default(""),
    category: text("category").notNull().default("Meetups"),
    venue: text("venue").notNull(),
    city: text("city").notNull().default(""),
    country: text("country").notNull().default(""),
    startsAt: timestamp("starts_at", { withTimezone: true, mode: "date" }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true, mode: "date" }).notNull(),
    timezone: text("timezone").notNull().default("UTC"),
    status: text("status").notNull().default("DRAFT"),
    coverUrl: text("cover_url"),
    accent: text("accent").notNull().default("lime"),
    createdAt,
    updatedAt,
  },
  (table) => [
    index("events_status_starts_at_idx").on(table.status, table.startsAt),
    index("events_organizer_idx").on(table.organizerUserId),
    check(
      "events_status_check",
      sql`${table.status} in ('DRAFT','PUBLISHED','CANCELLED','ENDED')`,
    ),
    check(
      "events_accent_check",
      sql`${table.accent} in ('lime','coral','ink')`,
    ),
    check("events_time_range_check", sql`${table.endsAt} > ${table.startsAt}`),
  ],
);

// ---------------------------------------------------------------------------
// Assets and pricing
// ---------------------------------------------------------------------------

export const assets = pgTable(
  "assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    network: text("network").notNull(),
    kind: text("kind").notNull(),
    symbol: text("symbol").notNull(),
    decimals: integer("decimals").notNull(),
    // Canonical UDT identity. Null for CKB.
    udtCodeHash: bytea("udt_code_hash"),
    udtHashType: text("udt_hash_type"),
    udtArgs: bytea("udt_args"),
    active: boolean("active").notNull().default(false),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex("assets_network_symbol_key").on(table.network, table.symbol),
    uniqueIndex("one_ckb_asset_per_network")
      .on(table.network)
      .where(sql`${table.kind} = 'CKB'`),
    uniqueIndex("one_asset_per_udt_script")
      .on(table.network, table.udtCodeHash, table.udtHashType, table.udtArgs)
      .where(sql`${table.kind} = 'UDT'`),
    check(
      "assets_network_check",
      sql`${table.network} in ('devnet','testnet')`,
    ),
    check("assets_kind_check", sql`${table.kind} in ('CKB','UDT')`),
    check(
      "assets_decimals_check",
      sql`${table.decimals} between 0 and 18`,
    ),
    check(
      "assets_kind_shape_check",
      sql`(
        (${table.kind} = 'CKB'
          and ${table.udtCodeHash} is null
          and ${table.udtHashType} is null
          and ${table.udtArgs} is null)
        or
        (${table.kind} = 'UDT'
          and octet_length(${table.udtCodeHash}) = 32
          and ${table.udtHashType} in ('data','data1','data2','type')
          and ${table.udtArgs} is not null)
      )`,
    ),
  ],
);

export const ticketTypes = pgTable(
  "ticket_types",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    capacity: integer("capacity").notNull(),
    reserved: integer("reserved").notNull().default(0),
    sold: integer("sold").notNull().default(0),
    salesStartAt: timestamp("sales_start_at", {
      withTimezone: true,
      mode: "date",
    }),
    salesEndAt: timestamp("sales_end_at", {
      withTimezone: true,
      mode: "date",
    }),
    status: text("status").notNull().default("ACTIVE"),
    perks: jsonb("perks").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    version: integer("version").notNull().default(0),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex("ticket_types_event_name_key").on(table.eventId, table.name),
    index("ticket_types_event_idx").on(table.eventId),
    check("ticket_types_capacity_check", sql`${table.capacity} >= 0`),
    check("ticket_types_reserved_check", sql`${table.reserved} >= 0`),
    check("ticket_types_sold_check", sql`${table.sold} >= 0`),
    check(
      "ticket_types_inventory_check",
      sql`${table.reserved} + ${table.sold} <= ${table.capacity}`,
    ),
    check(
      "ticket_types_status_check",
      sql`${table.status} in ('ACTIVE','PAUSED','SOLD_OUT')`,
    ),
  ],
);

/**
 * One price per ticket type per asset. `unitAmount` is in the asset's base
 * units (shannons for CKB). This replaces a single `price_shannons` column.
 */
export const ticketTypePrices = pgTable(
  "ticket_type_prices",
  {
    ticketTypeId: uuid("ticket_type_id")
      .notNull()
      .references(() => ticketTypes.id),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id),
    unitAmount: bigint("unit_amount", { mode: "bigint" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.ticketTypeId, table.assetId] }),
    index("ticket_type_prices_asset_idx").on(table.assetId),
    check("ticket_type_prices_amount_check", sql`${table.unitAmount} > 0`),
  ],
);

// ---------------------------------------------------------------------------
// Orders and payments
// ---------------------------------------------------------------------------

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id),
    ticketTypeId: uuid("ticket_type_id")
      .notNull()
      .references(() => ticketTypes.id),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id),
    quantity: integer("quantity").notNull().default(1),
    unitPriceUnits: bigint("unit_price_units", { mode: "bigint" }).notNull(),
    totalUnits: bigint("total_units", { mode: "bigint" }).notNull(),
    status: text("status").notNull().default("RESERVED"),
    paymentHash: text("payment_hash").unique(),
    invoice: text("invoice"),
    invoiceExpiresAt: timestamp("invoice_expires_at", {
      withTimezone: true,
      mode: "date",
    }),
    reservationExpiresAt: timestamp("reservation_expires_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    recipientAddress: text("recipient_address").notNull(),
    recipientLockHash: bytea("recipient_lock_hash").notNull(),
    checkoutIntent: jsonb("checkout_intent").notNull(),
    checkoutSignature: text("checkout_signature").notNull(),
    checkoutNonce: text("checkout_nonce").notNull().unique(),
    idempotencyKey: text("idempotency_key").notNull(),
    createdAt,
    updatedAt,
    paidAt: timestamp("paid_at", { withTimezone: true, mode: "date" }),
    closedAt: timestamp("closed_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    unique("orders_id_asset_key").on(table.id, table.assetId),
    uniqueIndex("orders_user_idempotency_key").on(
      table.userId,
      table.idempotencyKey,
    ),
    // MVP: exactly one ticket per paid order.
    uniqueIndex("orders_one_active_per_user_event")
      .on(table.userId, table.eventId)
      .where(
        sql`${table.status} in ('RESERVED','PAYMENT_PENDING','PAID','ISSUANCE_FAILED','PAID_UNFULFILLED')`,
      ),
    index("orders_status_reservation_idx").on(
      table.status,
      table.reservationExpiresAt,
    ),
    index("orders_payment_hash_idx").on(table.paymentHash),
    index("orders_event_status_idx").on(table.eventId, table.status),
    index("orders_asset_status_idx").on(table.assetId, table.status),
    check("orders_quantity_one_check", sql`${table.quantity} = 1`),
    check("orders_unit_price_check", sql`${table.unitPriceUnits} > 0`),
    check(
      "orders_total_check",
      sql`${table.totalUnits} = ${table.quantity} * ${table.unitPriceUnits}`,
    ),
    check(
      "orders_status_check",
      sql`${table.status} in (
        'RESERVED','PAYMENT_PENDING','PAID','TICKET_ISSUED','ISSUANCE_FAILED',
        'PAID_UNFULFILLED','PAYMENT_FAILED','EXPIRED','CANCELLED'
      )`,
    ),
    check(
      "orders_recipient_lock_hash_check",
      sql`octet_length(${table.recipientLockHash}) = 32`,
    ),
  ],
);

export const payments = pgTable(
  "payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id")
      .notNull()
      .unique()
      .references(() => orders.id),
    provider: text("provider").notNull().default("fiber"),
    paymentHash: text("payment_hash").notNull().unique(),
    invoice: text("invoice").notNull(),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id),
    amountUnits: bigint("amount_units", { mode: "bigint" }).notNull(),
    // Network currency (`Fibb`/`Fibt`/`Fibd`), not the asset. The asset is
    // `assetId`; these three columns snapshot its UDT identity for audit.
    currency: text("currency").notNull().default("Fibt"),
    udtCodeHash: bytea("udt_code_hash"),
    udtHashType: text("udt_hash_type"),
    udtArgs: bytea("udt_args"),
    status: text("status").notNull().default("OPEN"),
    feeUnits: bigint("fee_units", { mode: "bigint" }),
    failureReason: text("failure_reason"),
    rawStatus: text("raw_status"),
    settledAt: timestamp("settled_at", { withTimezone: true, mode: "date" }),
    createdAt,
    updatedAt,
  },
  (table) => [
    // The payment must use the same asset snapshot as its order. This is a
    // database invariant, not merely an application convention.
    foreignKey({
      columns: [table.orderId, table.assetId],
      foreignColumns: [orders.id, orders.assetId],
      name: "payments_order_asset_fk",
    }),
    index("payments_status_updated_idx").on(table.status, table.updatedAt),
    index("payments_asset_status_idx").on(table.assetId, table.status),
    check("payments_amount_check", sql`${table.amountUnits} > 0`),
    check(
      "payments_status_check",
      sql`${table.status} in ('OPEN','RECEIVED','PAID','EXPIRED','CANCELLED')`,
    ),
    check(
      "payments_currency_check",
      sql`${table.currency} in ('Fibb','Fibt','Fibd')`,
    ),
    check(
      "payments_udt_snapshot_shape_check",
      sql`(
        (${table.udtCodeHash} is null
          and ${table.udtHashType} is null
          and ${table.udtArgs} is null)
        or
        (octet_length(${table.udtCodeHash}) = 32
          and ${table.udtHashType} in ('data','data1','data2','type')
          and ${table.udtArgs} is not null)
      )`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Ticket deployments and tickets
// ---------------------------------------------------------------------------

export const ticketScriptDeployments = pgTable(
  "ticket_script_deployments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    network: text("network").notNull(),
    label: text("label").notNull(),
    status: text("status").notNull(),
    codeHash: bytea("code_hash").notNull(),
    hashType: text("hash_type").notNull(),
    depTxHash: bytea("dep_tx_hash").notNull(),
    depIndex: integer("dep_index").notNull(),
    issuerLockHash: bytea("issuer_lock_hash").notNull(),
    activatedAt: timestamp("activated_at", {
      withTimezone: true,
      mode: "date",
    }),
    retiredAt: timestamp("retired_at", { withTimezone: true, mode: "date" }),
    approvedBy: text("approved_by"),
    createdAt,
    updatedAt,
  },
  (table) => [
    uniqueIndex("ticket_script_deployments_identity").on(
      table.network,
      table.codeHash,
      table.hashType,
    ),
    uniqueIndex("one_active_ticket_deployment")
      .on(table.network)
      .where(sql`${table.status} = 'active'`),
    check(
      "ticket_script_deployments_network_check",
      sql`${table.network} in ('devnet','testnet')`,
    ),
    check(
      "ticket_script_deployments_status_check",
      sql`${table.status} in ('candidate','active','retired','rejected','revoked')`,
    ),
    check(
      "ticket_script_deployments_hash_type_check",
      sql`${table.hashType} in ('data','data1','data2','type')`,
    ),
    check(
      "ticket_script_deployments_code_hash_check",
      sql`octet_length(${table.codeHash}) = 32`,
    ),
    check(
      "ticket_script_deployments_dep_tx_check",
      sql`octet_length(${table.depTxHash}) = 32`,
    ),
    check(
      "ticket_script_deployments_issuer_check",
      sql`octet_length(${table.issuerLockHash}) = 32`,
    ),
    check("ticket_script_deployments_dep_index_check", sql`${table.depIndex} >= 0`),
    check(
      "ticket_script_deployments_active_check",
      sql`${table.status} <> 'active' or ${table.activatedAt} is not null`,
    ),
  ],
);

export const tickets = pgTable(
  "tickets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id")
      .notNull()
      .unique()
      .references(() => orders.id),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id),
    ticketTypeId: uuid("ticket_type_id")
      .notNull()
      .references(() => ticketTypes.id),
    deploymentId: uuid("deployment_id").references(
      () => ticketScriptDeployments.id,
    ),
    serial: integer("serial").notNull().default(1),
    ticketUid: bytea("ticket_uid").notNull().unique(),
    status: text("status").notNull().default("PENDING_ISSUANCE"),
    recipientAddress: text("recipient_address").notNull(),
    recipientLockHash: bytea("recipient_lock_hash").notNull(),
    typeCodeHash: bytea("type_code_hash"),
    typeHashType: text("type_hash_type"),
    typeArgs: bytea("type_args"),
    issuanceTxHash: bytea("issuance_tx_hash").unique(),
    ckbOutpointTxHash: bytea("ckb_outpoint_tx_hash"),
    ckbOutpointIndex: integer("ckb_outpoint_index"),
    issuedAt: timestamp("issued_at", { withTimezone: true, mode: "date" }),
    checkedInAt: timestamp("checked_in_at", { withTimezone: true, mode: "date" }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true, mode: "date" }),
    cancellationReason: text("cancellation_reason"),
    replacedByTicketId: uuid("replaced_by_ticket_id").references(
      (): AnyPgColumn => tickets.id,
    ),
    createdAt,
    updatedAt,
  },
  (table) => [
    index("tickets_recipient_lock_idx").on(table.recipientLockHash),
    index("tickets_status_created_idx").on(table.status, table.createdAt),
    index("tickets_event_idx").on(table.eventId),
    check("tickets_serial_check", sql`${table.serial} = 1`),
    check(
      "tickets_status_check",
      sql`${table.status} in (
        'PENDING_ISSUANCE','SUBMITTING','ISSUED','ISSUANCE_FAILED',
        'CHECKED_IN','CANCELLED'
      )`,
    ),
    check(
      "tickets_recipient_lock_hash_check",
      sql`octet_length(${table.recipientLockHash}) = 32`,
    ),
    check(
      "tickets_cancelled_at_check",
      sql`${table.status} <> 'CANCELLED' or ${table.cancelledAt} is not null`,
    ),
    check(
      "tickets_ckb_outpoint_check",
      sql`(${table.ckbOutpointTxHash} is null) = (${table.ckbOutpointIndex} is null)`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Issuance attempts, idempotency, jobs, and merchant worker storage
// ---------------------------------------------------------------------------

export const ticketIssuanceAttempts = pgTable(
  "ticket_issuance_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id),
    attemptNo: integer("attempt_no").notNull(),
    status: text("status").notNull(),
    txHash: bytea("tx_hash"),
    expectedTypeArgs: bytea("expected_type_args"),
    rawSignedTx: text("raw_signed_tx"),
    error: text("error"),
    createdAt,
    updatedAt,
  },
  (table) => [
    unique("ticket_issuance_attempts_number_key").on(
      table.ticketId,
      table.attemptNo,
    ),
    // At most one in-flight attempt per ticket. A crashed attempt can be closed
    // by the worker before a new one is inserted.
    uniqueIndex("ticket_issuance_attempts_one_live")
      .on(table.ticketId)
      .where(sql`${table.status} in ('BUILT','SIGNED','SUBMITTED')`),
    index("ticket_issuance_attempts_status_idx").on(
      table.status,
      table.createdAt,
    ),
    check("ticket_issuance_attempts_number_check", sql`${table.attemptNo} >= 1`),
    check(
      "ticket_issuance_attempts_status_check",
      sql`${table.status} in ('BUILT','SIGNED','SUBMITTED','COMMITTED','FAILED')`,
    ),
    check(
      "ticket_issuance_attempts_tx_hash_check",
      sql`${table.txHash} is null or octet_length(${table.txHash}) = 32`,
    ),
  ],
);

/**
 * Idempotency records for business operations that create money-bearing state.
 * `scope` separates order creation from future organizer operations.
 */
export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    scope: text("scope").notNull(),
    key: text("key").notNull(),
    requestHash: text("request_hash").notNull(),
    statusCode: integer("status_code"),
    responseJson: jsonb("response_json"),
    createdAt,
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" })
      .notNull(),
  },
  (table) => [
    uniqueIndex("idempotency_keys_user_scope_key").on(
      table.userId,
      table.scope,
      table.key,
    ),
    index("idempotency_keys_expiry_idx").on(table.expiresAt),
  ],
);

/**
 * Durable job queue. `dedupeKey` is optional but, when present, makes enqueue
 * idempotent across retries and process restarts (for example one
 * `ISSUE_TICKET` job per ticket).
 */
export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    type: text("type").notNull(),
    status: text("status").notNull().default("PENDING"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    dedupeKey: text("dedupe_key").unique(),
    runAt: timestamp("run_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    lockedBy: text("locked_by"),
    lockedAt: timestamp("locked_at", { withTimezone: true, mode: "date" }),
    lastError: text("last_error"),
    createdAt,
    updatedAt,
  },
  (table) => [
    index("jobs_claim_idx").on(table.status, table.runAt),
    index("jobs_type_status_idx").on(table.type, table.status),
    check(
      "jobs_type_check",
      sql`${table.type} in (
        'EXPIRE_RESERVATION','RECONCILE_PAYMENT','ISSUE_TICKET',
        'CONFIRM_TICKET','REFRESH_TENANT_TOKEN','ALERT'
      )`,
    ),
    check(
      "jobs_status_check",
      sql`${table.status} in ('PENDING','RUNNING','SUCCEEDED','FAILED','DEAD')`,
    ),
    check("jobs_attempts_check", sql`${table.attempts} >= 0`),
    check(
      "jobs_max_attempts_check",
      sql`${table.maxAttempts} >= 1 and ${table.attempts} <= ${table.maxAttempts}`,
    ),
  ],
);

/**
 * Opaque records for the community Fiber SDK `Storage` contract. Reune's
 * merchant worker currently stores only public invoice terms here; any future
 * record containing signer material must be encrypted before it is written.
 */
export const merchantSdkRecords = pgTable(
  "merchant_sdk_records",
  {
    scope: text("scope").notNull(),
    key: text("key").notNull(),
    value: bytea("value").notNull(),
    version: bigint("version", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    updatedAt,
  },
  (table) => [
    primaryKey({ columns: [table.scope, table.key] }),
    index("merchant_sdk_records_scope_idx").on(table.scope),
    check("merchant_sdk_records_version_check", sql`${table.version} >= 0`),
  ],
);

// ---------------------------------------------------------------------------
// Wallet sessions and organizer allowlist
// ---------------------------------------------------------------------------

/** Approved organizer wallets. Operator-managed allowlist (ADR-0004). */
export const organizerWallets = pgTable(
  "organizer_wallets",
  {
    lockHash: bytea("lock_hash").primaryKey(),
    address: text("address").notNull().unique(),
    label: text("label"),
    active: boolean("active").notNull().default(true),
    approvedBy: text("approved_by").notNull(),
    createdAt,
    updatedAt,
  },
  (table) => [
    check(
      "organizer_wallets_lock_hash_check",
      sql`octet_length(${table.lockHash}) = 32`,
    ),
  ],
);

/** One-time wallet login challenges. Consumed on successful verification. */
export const authChallenges = pgTable(
  "auth_challenges",
  {
    nonce: text("nonce").primaryKey(),
    address: text("address").notNull(),
    lockHash: bytea("lock_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true, mode: "date" }),
    createdAt,
  },
  (table) => [
    index("auth_challenges_expiry_idx").on(table.expiresAt),
    check(
      "auth_challenges_lock_hash_check",
      sql`octet_length(${table.lockHash}) = 32`,
    ),
  ],
);

/** Opaque bearer sessions. Only the SHA-256 hash of the token is stored. */
export const authSessions = pgTable(
  "auth_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    tokenHash: bytea("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
    createdAt,
  },
  (table) => [
    index("auth_sessions_user_idx").on(table.userId),
    index("auth_sessions_expiry_idx").on(table.expiresAt),
    check("auth_sessions_token_hash_check", sql`octet_length(${table.tokenHash}) = 32`),
  ],
);

/** Cross-process lease table for SDK `withLock`/`onLock` semantics. */
export const merchantSdkLocks = pgTable(
  "merchant_sdk_locks",
  {
    name: text("name").primaryKey(),
    owner: text("owner").notNull(),
    version: bigint("version", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    acquiredAt: timestamp("acquired_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
    expiresAt: timestamp("expires_at", {
      withTimezone: true,
      mode: "date",
    }).notNull(),
  },
  (table) => [
    check("merchant_sdk_locks_version_check", sql`${table.version} >= 0`),
    check(
      "merchant_sdk_locks_expiry_check",
      sql`${table.expiresAt} > ${table.acquiredAt}`,
    ),
  ],
);
