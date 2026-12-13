// Explicit asset/payment errors. Callers map these to stable HTTP responses;
// never substitute CKB or silently ignore an asset mismatch.

export type AssetErrorCode =
  | "UNKNOWN_ASSET"
  | "INACTIVE_ASSET"
  | "UDT_DISABLED"
  | "ASSET_NETWORK_MISMATCH"
  | "ASSET_PRICE_MISSING"
  | "ASSET_LIQUIDITY_UNAVAILABLE"
  | "ASSET_SCRIPT_INVALID"
  | "INVOICE_ASSET_MISMATCH"
  | "INVOICE_AMOUNT_MISMATCH"
  | "AMOUNT_NOT_REPRESENTABLE"
  | "DECIMALS_MISMATCH";

const STATUS_BY_CODE: Record<AssetErrorCode, number> = {
  UNKNOWN_ASSET: 404,
  INACTIVE_ASSET: 409,
  // A UDT that exists but is not enabled is unavailable to callers.
  UDT_DISABLED: 404,
  ASSET_NETWORK_MISMATCH: 400,
  ASSET_PRICE_MISSING: 404,
  ASSET_LIQUIDITY_UNAVAILABLE: 409,
  ASSET_SCRIPT_INVALID: 500,
  INVOICE_ASSET_MISMATCH: 409,
  INVOICE_AMOUNT_MISMATCH: 409,
  AMOUNT_NOT_REPRESENTABLE: 400,
  DECIMALS_MISMATCH: 400,
};

export class AssetError extends Error {
  readonly code: AssetErrorCode;
  readonly statusCode: number;

  constructor(code: AssetErrorCode, message: string) {
    super(message);
    this.name = "AssetError";
    this.code = code;
    this.statusCode = STATUS_BY_CODE[code];
  }
}

export function isAssetError(error: unknown): error is AssetError {
  return error instanceof AssetError;
}
