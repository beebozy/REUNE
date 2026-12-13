// Asset identity, enablement, and invoice matching.
//
// These functions are pure so they can be unit-tested without a database. The
// repository loads a row and converts it with `assetDescriptorFromRow`; every
// consumer then reasons about the canonical descriptor, never a client string.

import { AssetError } from "./errors.js";
import {
  ASSET_NETWORKS,
  HASH_TYPES,
  type AssetDescriptor,
  type AssetKind,
  type AssetNetwork,
  type HashType,
  type InvoiceAssetView,
  type NetworkCurrency,
  type UdtTypeScript,
} from "./types.js";

export const CKB_DECIMALS = 8;

const NETWORK_CURRENCY: Record<AssetNetwork, NetworkCurrency> = {
  testnet: "Fibt",
  devnet: "Fibd",
};

const CODE_HASH_PATTERN = /^0x[0-9a-f]{64}$/i;
const ARGS_PATTERN = /^0x(?:[0-9a-f]{2})*$/i;

/** The database row shape needed to build an `AssetDescriptor`. */
export interface AssetRow {
  id: string;
  network: string;
  kind: string;
  symbol: string;
  decimals: number;
  active: boolean;
  udtCodeHash: Uint8Array | null;
  udtHashType: string | null;
  udtArgs: Uint8Array | null;
}

export function isAssetNetwork(value: unknown): value is AssetNetwork {
  return (
    typeof value === "string" &&
    (ASSET_NETWORKS as readonly string[]).includes(value)
  );
}

export function parseAssetNetwork(value: unknown): AssetNetwork {
  if (!isAssetNetwork(value)) {
    throw new AssetError(
      "ASSET_NETWORK_MISMATCH",
      `Asset network must be one of: ${ASSET_NETWORKS.join(", ")}.`,
    );
  }
  return value;
}

/** Fiber's network identity. The payment asset is a separate value. */
export function networkCurrency(network: AssetNetwork): NetworkCurrency {
  const currency = NETWORK_CURRENCY[network];
  if (!currency) {
    throw new AssetError(
      "ASSET_NETWORK_MISMATCH",
      `No Fiber network currency is configured for "${network}".`,
    );
  }
  return currency;
}

/**
 * UDT support is an explicit operator switch. Anything other than a truthful
 * `UDT_ENABLED=true` keeps every UDT unavailable, including seeded rows.
 */
export function isUdtEnabled(value = process.env.UDT_ENABLED): boolean {
  return typeof value === "string" && value.trim().toLowerCase() === "true";
}

function bytesToHex(value: Uint8Array): string {
  return `0x${Buffer.from(value).toString("hex")}`;
}

function normalizeUdtTypeScript(
  script: UdtTypeScript,
  errorCode: "ASSET_SCRIPT_INVALID" | "INVOICE_ASSET_MISMATCH",
): UdtTypeScript {
  if (
    !CODE_HASH_PATTERN.test(script.codeHash) ||
    !(HASH_TYPES as readonly string[]).includes(script.hashType) ||
    !ARGS_PATTERN.test(script.args)
  ) {
    throw new AssetError(errorCode, "UDT type script is not canonical.");
  }

  return {
    codeHash: script.codeHash.toLowerCase(),
    hashType: script.hashType as HashType,
    args: script.args.toLowerCase(),
  };
}

/** Validate and canonicalize a UDT type script from a trusted source. */
export function validateUdtTypeScript(script: UdtTypeScript): UdtTypeScript {
  return normalizeUdtTypeScript(script, "ASSET_SCRIPT_INVALID");
}

function assertDecimalRange(decimals: number): void {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new AssetError(
      "ASSET_SCRIPT_INVALID",
      "Asset decimals are outside the supported range.",
    );
  }
}

/**
 * Convert a database row into a canonical descriptor.
 *
 * The database constraints enforce most of this, but the check is repeated at
 * the boundary so a bad manual insert cannot become a trusted asset.
 */
export function assetDescriptorFromRow(row: AssetRow): AssetDescriptor {
  if (!isAssetNetwork(row.network)) {
    throw new AssetError("ASSET_SCRIPT_INVALID", "Asset network is invalid.");
  }
  if (row.kind !== "CKB" && row.kind !== "UDT") {
    throw new AssetError("ASSET_SCRIPT_INVALID", "Asset kind is invalid.");
  }
  if (typeof row.symbol !== "string" || row.symbol.length === 0) {
    throw new AssetError("ASSET_SCRIPT_INVALID", "Asset symbol is invalid.");
  }
  assertDecimalRange(row.decimals);

  const kind: AssetKind = row.kind;

  if (kind === "CKB") {
    if (
      row.decimals !== CKB_DECIMALS ||
      row.udtCodeHash !== null ||
      row.udtHashType !== null ||
      row.udtArgs !== null
    ) {
      throw new AssetError(
        "ASSET_SCRIPT_INVALID",
        "CKB asset must use 8 decimals and have no UDT script.",
      );
    }

    return {
      id: row.id,
      network: row.network,
      kind,
      symbol: row.symbol,
      decimals: row.decimals,
      active: row.active,
      udtTypeScript: null,
    };
  }

  if (
    row.udtCodeHash === null ||
    row.udtCodeHash.length !== 32 ||
    row.udtHashType === null ||
    row.udtArgs === null
  ) {
    throw new AssetError(
      "ASSET_SCRIPT_INVALID",
      "UDT asset is missing a complete type script.",
    );
  }

  return {
    id: row.id,
    network: row.network,
    kind,
    symbol: row.symbol,
    decimals: row.decimals,
    active: row.active,
    udtTypeScript: validateUdtTypeScript({
      codeHash: bytesToHex(row.udtCodeHash),
      hashType: row.udtHashType as HashType,
      args: bytesToHex(row.udtArgs),
    }),
  };
}

export interface AssetEnablement {
  udtEnabled: boolean;
}

/** Throw unless the asset is active and its kind is currently enabled. */
export function assertAssetEnabled(
  asset: AssetDescriptor,
  { udtEnabled }: AssetEnablement,
): void {
  if (!asset.active) {
    throw new AssetError(
      "INACTIVE_ASSET",
      `Asset ${asset.symbol} is not active.`,
    );
  }
  if (asset.kind === "UDT" && !udtEnabled) {
    throw new AssetError(
      "UDT_DISABLED",
      `UDT asset ${asset.symbol} is not enabled on this deployment.`,
    );
  }
}

function sameUdtScript(
  expected: UdtTypeScript,
  actual: UdtTypeScript,
): boolean {
  return (
    expected.codeHash === actual.codeHash &&
    expected.hashType === actual.hashType &&
    expected.args === actual.args
  );
}

export interface InvoiceMatchInput {
  asset: AssetDescriptor;
  orderTotalUnits: bigint;
  invoice: InvoiceAssetView;
  udtEnabled: boolean;
}

/**
 * Verify that a merchant-side invoice/settlement belongs to the order's asset.
 *
 * A payment is only valid for the exact asset and exact amount. CKB and a UDT
 * are never interchangeable, and two UDTs with the same symbol are distinct if
 * their type scripts differ.
 */
export function assertInvoiceMatchesOrder({
  asset,
  orderTotalUnits,
  invoice,
  udtEnabled,
}: InvoiceMatchInput): void {
  assertAssetEnabled(asset, { udtEnabled });

  const expectedCurrency = networkCurrency(asset.network);
  if (invoice.currency !== expectedCurrency) {
    throw new AssetError(
      "ASSET_NETWORK_MISMATCH",
      `Invoice currency ${invoice.currency} does not match ${expectedCurrency}.`,
    );
  }

  if (invoice.amountUnits !== orderTotalUnits) {
    throw new AssetError(
      "INVOICE_AMOUNT_MISMATCH",
      "Invoice amount does not match the order total.",
    );
  }

  if (asset.kind === "CKB") {
    if (invoice.udtTypeScript !== null) {
      throw new AssetError(
        "INVOICE_ASSET_MISMATCH",
        "A UDT invoice cannot satisfy a CKB order.",
      );
    }
    return;
  }

  if (invoice.udtTypeScript === null || asset.udtTypeScript === null) {
    throw new AssetError(
      "INVOICE_ASSET_MISMATCH",
      "A CKB invoice cannot satisfy a UDT order.",
    );
  }

  const actual = normalizeUdtTypeScript(
    invoice.udtTypeScript,
    "INVOICE_ASSET_MISMATCH",
  );
  if (!sameUdtScript(asset.udtTypeScript, actual)) {
    throw new AssetError(
      "INVOICE_ASSET_MISMATCH",
      "Invoice UDT type script does not match the order's asset.",
    );
  }
}
