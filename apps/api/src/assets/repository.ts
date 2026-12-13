// Asset repository. All asset identity comes from the database.

import { and, asc, eq } from "drizzle-orm";

import type { Database } from "../db/client.js";
import { assets, ticketTypePrices } from "../db/schema.js";
import { assertAssetEnabled, assetDescriptorFromRow } from "./asset.js";
import { AssetError } from "./errors.js";
import type { AssetDescriptor, AssetNetwork } from "./types.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type AssetDbRow = typeof assets.$inferSelect;

export interface ListEnabledAssetsInput {
  network: AssetNetwork;
  udtEnabled: boolean;
}

/**
 * Enabled assets for display and checkout. UDTs are filtered out unless the
 * deployment explicitly enables them, even if a UDT row is active.
 */
export async function listEnabledAssets(
  db: Database,
  { network, udtEnabled }: ListEnabledAssetsInput,
): Promise<AssetDescriptor[]> {
  const rows = await db
    .select()
    .from(assets)
    .where(and(eq(assets.network, network), eq(assets.active, true)))
    .orderBy(asc(assets.kind), asc(assets.symbol));

  return rows
    .filter((row) => udtEnabled || row.kind === "CKB")
    .map(assetDescriptorFromRow);
}

export interface ResolveAssetInput {
  network: AssetNetwork;
  assetId?: string | null;
  symbol?: string | null;
  udtEnabled: boolean;
}

/**
 * Resolve an operator-registered asset by id or symbol.
 *
 * The browser may send either, but the result always comes from the database.
 * Unknown, inactive, wrong-network, and disabled-UDT assets are rejected.
 */
export async function resolveAsset(
  db: Database,
  { network, assetId, symbol, udtEnabled }: ResolveAssetInput,
): Promise<AssetDescriptor> {
  let row: AssetDbRow | undefined;

  if (assetId) {
    if (!UUID_PATTERN.test(assetId)) {
      throw new AssetError("UNKNOWN_ASSET", "Asset id is not valid.");
    }
    [row] = await db
      .select()
      .from(assets)
      .where(eq(assets.id, assetId))
      .limit(1);
  } else if (symbol) {
    [row] = await db
      .select()
      .from(assets)
      .where(and(eq(assets.network, network), eq(assets.symbol, symbol)))
      .limit(1);

    if (!row) {
      // Distinguish "wrong network" from "does not exist" without trusting
      // the caller to provide a network-specific id.
      const [otherNetwork] = await db
        .select()
        .from(assets)
        .where(eq(assets.symbol, symbol))
        .limit(1);
      if (otherNetwork) {
        throw new AssetError(
          "ASSET_NETWORK_MISMATCH",
          `Asset ${symbol} is not registered on ${network}.`,
        );
      }
    }
  } else {
    throw new AssetError(
      "UNKNOWN_ASSET",
      "An asset id or symbol is required.",
    );
  }

  if (!row) {
    throw new AssetError("UNKNOWN_ASSET", "Asset is not registered.");
  }
  if (row.network !== network) {
    throw new AssetError(
      "ASSET_NETWORK_MISMATCH",
      `Asset ${row.symbol} is not registered on ${network}.`,
    );
  }

  const descriptor = assetDescriptorFromRow(row);
  assertAssetEnabled(descriptor, { udtEnabled });
  return descriptor;
}

export interface TicketTypePriceInput {
  ticketTypeId: string;
  assetId: string;
}

/** Exact integer price for one ticket type in one asset's base units. */
export async function priceFor(
  db: Database,
  { ticketTypeId, assetId }: TicketTypePriceInput,
): Promise<bigint> {
  if (!UUID_PATTERN.test(ticketTypeId) || !UUID_PATTERN.test(assetId)) {
    throw new AssetError(
      "ASSET_PRICE_MISSING",
      "Ticket type or asset is invalid.",
    );
  }

  const [row] = await db
    .select({ unitAmount: ticketTypePrices.unitAmount })
    .from(ticketTypePrices)
    .where(
      and(
        eq(ticketTypePrices.ticketTypeId, ticketTypeId),
        eq(ticketTypePrices.assetId, assetId),
      ),
    )
    .limit(1);

  if (!row) {
    throw new AssetError(
      "ASSET_PRICE_MISSING",
      "No price is configured for this ticket type and asset.",
    );
  }
  return row.unitAmount;
}
