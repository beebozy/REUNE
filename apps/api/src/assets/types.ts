// Shared asset types.
//
// The database is the source of truth for asset identity. Client-supplied
// symbols or type scripts are only used to look up a row; they are never
// trusted as the canonical identity.

export const ASSET_NETWORKS = ["devnet", "testnet"] as const;
export type AssetNetwork = (typeof ASSET_NETWORKS)[number];

export const HASH_TYPES = ["data", "data1", "data2", "type"] as const;
export type HashType = (typeof HASH_TYPES)[number];

export type AssetKind = "CKB" | "UDT";

/** Network identity used by Fiber. Not the payment asset. */
export type NetworkCurrency = "Fibb" | "Fibt" | "Fibd";

/** Canonical UDT type script. Hex strings are lowercase and 0x-prefixed. */
export interface UdtTypeScript {
  codeHash: string;
  hashType: HashType;
  args: string;
}

export interface AssetDescriptor {
  id: string;
  network: AssetNetwork;
  kind: AssetKind;
  symbol: string;
  decimals: number;
  active: boolean;
  /** Null for CKB; the exact canonical script for a UDT. */
  udtTypeScript: UdtTypeScript | null;
}

/** The asset-relevant view of a merchant invoice or settlement record. */
export interface InvoiceAssetView {
  amountUnits: bigint;
  currency: string;
  udtTypeScript: UdtTypeScript | null;
}
