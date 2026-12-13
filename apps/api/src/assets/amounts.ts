// Integer base-unit conversion.
//
// All money is stored as bigint in an asset's smallest unit. Strings are parsed
// exactly; excess fractional precision is rejected rather than rounded, because
// silent rounding can change the amount a user pays.

import { AssetError } from "./errors.js";

const DECIMAL_PATTERN = /^(0|[1-9]\d*)(?:\.(\d+))?$/;
const MAX_INPUT_LENGTH = 80;

function assertDecimals(decimals: number): void {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new AssetError(
      "DECIMALS_MISMATCH",
      `Asset decimals must be an integer between 0 and 18 (received ${decimals}).`,
    );
  }
}

/**
 * Convert a non-negative decimal string to integer base units.
 *
 * `toBaseUnits("1.5", 8) === 150_000_000n`.
 * Throws AMOUNT_NOT_REPRESENTABLE for scientific notation, signs, leading
 * zeros, more fractional digits than the asset supports, or absurdly long input.
 */
export function toBaseUnits(amount: string, decimals: number): bigint {
  assertDecimals(decimals);

  if (typeof amount !== "string" || amount.length === 0) {
    throw new AssetError(
      "AMOUNT_NOT_REPRESENTABLE",
      "Amount must be a non-empty decimal string.",
    );
  }
  if (amount.length > MAX_INPUT_LENGTH) {
    throw new AssetError(
      "AMOUNT_NOT_REPRESENTABLE",
      "Amount exceeds the supported input length.",
    );
  }

  const match = DECIMAL_PATTERN.exec(amount);
  if (!match) {
    throw new AssetError(
      "AMOUNT_NOT_REPRESENTABLE",
      "Amount must be a plain non-negative decimal string.",
    );
  }

  const whole = match[1] ?? "";
  const fraction = match[2] ?? "";
  if (fraction.length > decimals) {
    throw new AssetError(
      "AMOUNT_NOT_REPRESENTABLE",
      `Amount has more than ${decimals} fractional digits.`,
    );
  }

  const factor = 10n ** BigInt(decimals);
  const scaledFraction = fraction.padEnd(decimals, "0");
  return BigInt(whole) * factor + BigInt(scaledFraction || "0");
}

/** Format integer base units for display; never used for arithmetic. */
export function formatBaseUnits(units: bigint, decimals: number): string {
  assertDecimals(decimals);

  const negative = units < 0n;
  const absolute = negative ? -units : units;
  const factor = 10n ** BigInt(decimals);
  const whole = absolute / factor;
  const fraction = (absolute % factor)
    .toString()
    .padStart(decimals, "0")
    .replace(/0+$/, "");

  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}
