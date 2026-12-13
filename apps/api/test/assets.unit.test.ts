// Unit tests for asset identity, enablement, amounts, and invoice matching.
//
// No database or Fiber node is required. These encode the rules that keep CKB
// and a UDT from being mistaken for one another.

import assert from "node:assert/strict";
import test from "node:test";

import {
  assetDescriptorFromRow,
  assertAssetEnabled,
  assertInvoiceMatchesOrder,
  isUdtEnabled,
  networkCurrency,
  parseAssetNetwork,
  validateUdtTypeScript,
  type AssetRow,
} from "../src/assets/asset.js";
import { formatBaseUnits, toBaseUnits } from "../src/assets/amounts.js";
import { AssetError, type AssetErrorCode } from "../src/assets/errors.js";
import type { AssetDescriptor, UdtTypeScript } from "../src/assets/types.js";

const ASSET_ID = "11111111-1111-4111-8111-111111111111";
const UDT_CODE_HASH = `0x${"aa".repeat(32)}`;
const UDT_ARGS = `0x${"bb".repeat(32)}`;
const UDT_SCRIPT: UdtTypeScript = {
  codeHash: UDT_CODE_HASH,
  hashType: "data2",
  args: UDT_ARGS,
};

function ckbAsset(overrides: Partial<AssetDescriptor> = {}): AssetDescriptor {
  return {
    id: ASSET_ID,
    network: "testnet",
    kind: "CKB",
    symbol: "CKB",
    decimals: 8,
    active: true,
    udtTypeScript: null,
    ...overrides,
  };
}

function udtAsset(overrides: Partial<AssetDescriptor> = {}): AssetDescriptor {
  return {
    id: ASSET_ID,
    network: "testnet",
    kind: "UDT",
    symbol: "RUSD",
    decimals: 6,
    active: true,
    udtTypeScript: UDT_SCRIPT,
    ...overrides,
  };
}

function assertAssetError(code: AssetErrorCode, fn: () => void): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof AssetError, "expected an AssetError");
    assert.equal(error.code, code);
    return true;
  });
}

test("UDT enablement is an explicit opt-in", () => {
  assert.equal(isUdtEnabled(undefined), false);
  assert.equal(isUdtEnabled(""), false);
  assert.equal(isUdtEnabled("false"), false);
  assert.equal(isUdtEnabled("0"), false);
  assert.equal(isUdtEnabled("yes"), false);
  assert.equal(isUdtEnabled("true"), true);
  assert.equal(isUdtEnabled("TRUE"), true);
  assert.equal(isUdtEnabled(" true "), true);
});

test("asset networks are limited to devnet and testnet", () => {
  assert.equal(parseAssetNetwork("testnet"), "testnet");
  assert.equal(parseAssetNetwork("devnet"), "devnet");
  assertAssetError("ASSET_NETWORK_MISMATCH", () => parseAssetNetwork("mainnet"));
  assertAssetError("ASSET_NETWORK_MISMATCH", () => parseAssetNetwork(undefined));
});

test("Fiber network currency is not the payment asset", () => {
  assert.equal(networkCurrency("testnet"), "Fibt");
  assert.equal(networkCurrency("devnet"), "Fibd");
});

test("decimal strings convert to exact base units", () => {
  assert.equal(toBaseUnits("0", 8), 0n);
  assert.equal(toBaseUnits("1.5", 8), 150_000_000n);
  assert.equal(toBaseUnits("0.00000001", 8), 1n);
  assert.equal(toBaseUnits("12", 0), 12n);
  assert.equal(toBaseUnits("1.234567", 6), 1_234_567n);
});

test("inexact or malformed amounts are rejected, never rounded", () => {
  for (const amount of [
    "1.123456789",
    "-1",
    "+1",
    "1e8",
    "1.",
    ".5",
    "01",
    " 1",
    "1 ",
    "1,5",
    "",
  ]) {
    assertAssetError("AMOUNT_NOT_REPRESENTABLE", () => toBaseUnits(amount, 8));
  }
  assertAssetError("DECIMALS_MISMATCH", () => toBaseUnits("1", 19));
  assertAssetError("DECIMALS_MISMATCH", () => toBaseUnits("1", -1));
  assertAssetError("DECIMALS_MISMATCH", () => toBaseUnits("1", 1.5));
});

test("base units format without floating point", () => {
  assert.equal(formatBaseUnits(0n, 8), "0");
  assert.equal(formatBaseUnits(150_000_000n, 8), "1.5");
  assert.equal(formatBaseUnits(1n, 8), "0.00000001");
  assert.equal(formatBaseUnits(-1_500_000n, 6), "-1.5");
});

test("CKB rows must use 8 decimals and no UDT script", () => {
  const row: AssetRow = {
    id: ASSET_ID,
    network: "testnet",
    kind: "CKB",
    symbol: "CKB",
    decimals: 8,
    active: true,
    udtCodeHash: null,
    udtHashType: null,
    udtArgs: null,
  };
  const asset = assetDescriptorFromRow(row);
  assert.equal(asset.kind, "CKB");
  assert.equal(asset.udtTypeScript, null);

  assertAssetError("ASSET_SCRIPT_INVALID", () =>
    assetDescriptorFromRow({ ...row, decimals: 6 }),
  );
  assertAssetError("ASSET_SCRIPT_INVALID", () =>
    assetDescriptorFromRow({
      ...row,
      udtCodeHash: new Uint8Array(32),
      udtHashType: "data2",
      udtArgs: new Uint8Array(0),
    }),
  );
});

test("UDT rows produce a canonical lowercase type script", () => {
  const asset = assetDescriptorFromRow({
    id: ASSET_ID,
    network: "testnet",
    kind: "UDT",
    symbol: "RUSD",
    decimals: 6,
    active: true,
    udtCodeHash: Uint8Array.from(Buffer.from("AA".repeat(32), "hex")),
    udtHashType: "data2",
    udtArgs: Uint8Array.from(Buffer.from("BB".repeat(32), "hex")),
  });
  assert.deepEqual(asset.udtTypeScript, {
    codeHash: `0x${"aa".repeat(32)}`,
    hashType: "data2",
    args: `0x${"bb".repeat(32)}`,
  });
});

test("UDT type scripts reject malformed hex and hash types", () => {
  assertAssetError("ASSET_SCRIPT_INVALID", () =>
    validateUdtTypeScript({ ...UDT_SCRIPT, codeHash: "0x1234" }),
  );
  assertAssetError("ASSET_SCRIPT_INVALID", () =>
    validateUdtTypeScript({
      ...UDT_SCRIPT,
      hashType: "data3" as unknown as UdtTypeScript["hashType"],
    }),
  );
  assertAssetError("ASSET_SCRIPT_INVALID", () =>
    validateUdtTypeScript({ ...UDT_SCRIPT, args: "0xabc" }),
  );
});

test("asset enablement rejects inactive assets and disabled UDTs", () => {
  assert.doesNotThrow(() =>
    assertAssetEnabled(ckbAsset(), { udtEnabled: false }),
  );
  assertAssetError("INACTIVE_ASSET", () =>
    assertAssetEnabled(ckbAsset({ active: false }), { udtEnabled: true }),
  );
  assertAssetError("UDT_DISABLED", () =>
    assertAssetEnabled(udtAsset(), { udtEnabled: false }),
  );
  assert.doesNotThrow(() =>
    assertAssetEnabled(udtAsset(), { udtEnabled: true }),
  );
});

test("a CKB invoice must be CKB and exact", () => {
  const invoice = {
    amountUnits: 200_000_000n,
    currency: "Fibt",
    udtTypeScript: null,
  };

  assert.doesNotThrow(() =>
    assertInvoiceMatchesOrder({
      asset: ckbAsset(),
      orderTotalUnits: 200_000_000n,
      invoice,
      udtEnabled: false,
    }),
  );

  assertAssetError("ASSET_NETWORK_MISMATCH", () =>
    assertInvoiceMatchesOrder({
      asset: ckbAsset(),
      orderTotalUnits: 200_000_000n,
      invoice: { ...invoice, currency: "Fibd" },
      udtEnabled: false,
    }),
  );

  assertAssetError("INVOICE_AMOUNT_MISMATCH", () =>
    assertInvoiceMatchesOrder({
      asset: ckbAsset(),
      orderTotalUnits: 200_000_000n,
      invoice: { ...invoice, amountUnits: 1n },
      udtEnabled: false,
    }),
  );

  assertAssetError("INVOICE_ASSET_MISMATCH", () =>
    assertInvoiceMatchesOrder({
      asset: ckbAsset(),
      orderTotalUnits: 200_000_000n,
      invoice: { ...invoice, udtTypeScript: UDT_SCRIPT },
      udtEnabled: true,
    }),
  );
});

test("a UDT invoice must match the exact registered type script", () => {
  const invoice = {
    amountUnits: 5_000_000n,
    currency: "Fibt",
    udtTypeScript: UDT_SCRIPT,
  };

  assert.doesNotThrow(() =>
    assertInvoiceMatchesOrder({
      asset: udtAsset(),
      orderTotalUnits: 5_000_000n,
      invoice,
      udtEnabled: true,
    }),
  );

  // Script identity is compared canonically, not by display string.
  assert.doesNotThrow(() =>
    assertInvoiceMatchesOrder({
      asset: udtAsset(),
      orderTotalUnits: 5_000_000n,
      invoice: {
        ...invoice,
        udtTypeScript: {
          ...UDT_SCRIPT,
          codeHash: `0x${"AA".repeat(32)}`,
        },
      },
      udtEnabled: true,
    }),
  );

  assertAssetError("UDT_DISABLED", () =>
    assertInvoiceMatchesOrder({
      asset: udtAsset(),
      orderTotalUnits: 5_000_000n,
      invoice,
      udtEnabled: false,
    }),
  );

  assertAssetError("INVOICE_ASSET_MISMATCH", () =>
    assertInvoiceMatchesOrder({
      asset: udtAsset(),
      orderTotalUnits: 5_000_000n,
      invoice: { ...invoice, udtTypeScript: null },
      udtEnabled: true,
    }),
  );

  assertAssetError("INVOICE_ASSET_MISMATCH", () =>
    assertInvoiceMatchesOrder({
      asset: udtAsset(),
      orderTotalUnits: 5_000_000n,
      invoice: {
        ...invoice,
        udtTypeScript: { ...UDT_SCRIPT, args: `0x${"cc".repeat(32)}` },
      },
      udtEnabled: true,
    }),
  );

  assertAssetError("INVOICE_ASSET_MISMATCH", () =>
    assertInvoiceMatchesOrder({
      asset: udtAsset(),
      orderTotalUnits: 5_000_000n,
      invoice: { ...invoice, udtTypeScript: { ...UDT_SCRIPT, args: "0xabc" } },
      udtEnabled: true,
    }),
  );
});
