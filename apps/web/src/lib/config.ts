import type { NetworkConfig } from "fiber-lsp-sdk";

function env(value: string | undefined, fallback: string): string {
  return value && value.length > 0 ? value : fallback;
}

// The LSP has no CORS and rejects preflight, so the browser never talks to it
// directly. Both registration and tenant RPC go through the Reune API. Leaving
// `VITE_API_BASE_URL` empty keeps the calls same-origin; the Vite dev server
// proxies `/api/...` to the API. The SDK requires an absolute HTTP(S) URL, so we
// qualify it with the current origin. Set `VITE_API_BASE_URL` only when the web
// app and API are served from different origins in production.
const configuredApiBase = import.meta.env.VITE_API_BASE_URL ?? "";
const apiBaseUrl =
  configuredApiBase.length > 0
    ? configuredApiBase.replace(/\/$/, "")
    : window.location.origin;
const apiUrl = (path: string) => `${apiBaseUrl}${path}`;

export const config = {
  apiBaseUrl,
  registerUrl: apiUrl("/api/tenants/register"),
  lspRpcUrl: apiUrl("/api/lsp"),
  lspNodePublicKey: import.meta.env.VITE_LSP_NODE_PUBKEY ?? "",
  ckbRpcUrl: env(import.meta.env.VITE_CKB_RPC_URL, "https://testnet.ckb.dev/rpc"),
  channelCkb: BigInt(env(import.meta.env.VITE_CHANNEL_CKB, "5000")),
  remoteFundingCkb: BigInt(env(import.meta.env.VITE_LSP_REMOTE_FUNDING_CKB, "100")),
  maxPaymentFeeCkb: BigInt(env(import.meta.env.VITE_MAX_PAYMENT_FEE_CKB, "1")),
  joyIdAppUrl: import.meta.env.VITE_JOYID_APP_URL ?? "",
};

/**
 * Trusted Fiber testnet parameters (Fiber v0.11.0-rc1, currency `Fibt`).
 *
 * These are contract identities, not secrets. They are duplicated from the
 * validation harness because a shared package is not warranted for a spike.
 */
export const FIBT_NETWORK: NetworkConfig = {
  currency: "Fibt",
  fundingLock: {
    code_hash:
      "0x6c67887fe201ee0c7853f1682c0b77c0e6214044c156c7558269390a8afa6d7c",
    hash_type: "type",
    args: "0x",
  },
  commitmentLock: {
    code_hash:
      "0x740dee83f87c6f309824d8fd3fbdd3c8380ee6fc9acc90b1a748438afcdf81d8",
    hash_type: "type",
    args: "0x",
  },
  commitmentCellDeps: 2,
  epochDurationMs: 14_400_000,
  minimumShutdownFee: 100_000_000n,
  // These are the Fiber FundingLock contract's cell deps on CKB testnet,
  // matching what the node puts in its cooperative closing transaction.
  // The SDK's close template (`makeClose`/`closeTemplate`) builds its expected
  // closing tx and fee from this list:
  //   - FundingLock type-ID cell (0x12c569…:1)
  //   - CkbAuth code cell (0x12c569…:0)
  // Both are `dep_type: code`; each adds 37 bytes, so a mismatched list changes
  // the close fee (e.g. 456/493 vs the node's 530 shannons at 1000 fee rate)
  // and makes the SDK reject signing content with
  // "incorrect close destination, amount, asset or fee".
  //
  // Wallet lock deps (JoyID + the LSP's secp256k1-blake160 dep group used for
  // remote funding inputs) are supplied via `FundingTerms.fundingLockScriptCellDeps`,
  // which is also the allow-list union used to verify the funding transaction.
  fundingCellDeps: [
    {
      out_point: {
        tx_hash:
          "0x12c569a258dd9c5bd99f632bb8314b1263b90921ba31496467580d6b79dd14a7",
        index: "0x1",
      },
      dep_type: "code",
    },
    {
      out_point: {
        tx_hash:
          "0x12c569a258dd9c5bd99f632bb8314b1263b90921ba31496467580d6b79dd14a7",
        index: "0x0",
      },
      dep_type: "code",
    },
  ],
  minTlcExpiryDeltaMs: 14_400_000,
  tlcExpiryLimitMs: 14 * 86_400_000,
};

/** CKB EpochNumberWithFraction::new(1, 0, 1).full_value(). */
export const ONE_EPOCH = (1n << 40n) | 1n;

export const SHANNONS_PER_CKB = 100_000_000n;
