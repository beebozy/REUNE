import type { Hex } from "fiber-lsp-sdk";

/**
 * Narrow an untrusted RPC string to the SDK's `0x${string}` hex type.
 * Throws on anything that is not 0x-prefixed, so malformed data fails loudly.
 */
export function asHex(value: string): Hex {
  if (typeof value !== "string" || !value.startsWith("0x")) {
    throw new Error(`Expected 0x-prefixed hex, received: ${String(value)}`);
  }
  return value as Hex;
}

/** Normalize an index (hex string, number, or bigint) to a hex string. */
export function hexIndex(value: string | number | bigint): Hex {
  if (typeof value === "string") {
    return value.startsWith("0x")
      ? (value as Hex)
      : (`0x${BigInt(value).toString(16)}` as Hex);
  }
  return `0x${BigInt(value).toString(16)}` as Hex;
}
