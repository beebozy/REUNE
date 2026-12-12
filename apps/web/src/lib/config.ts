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
  // The hosted LSP funds its `remoteFundingAmount` (100 CKB) from its own
  // on-chain wallet input, so the frozen funding tx includes a second input
  // locked by the LSP's secp256k1-blake160 lock and therefore needs that lock's
  // cell-dep group. The SDK only accepts cell deps present in
  // `network.fundingCellDeps` ∪ `FundingTerms.fundingLockScriptCellDeps`, so the
  // node's own funding-lock dep must be declared here or verification fails with
  // "Unapproved funding dependency". Wallet lock deps (e.g. JoyID) still come
  // via `FundingTerms.fundingLockScriptCellDeps`.
  //
  // This is CKB testnet's secp256k1-blake160 dep group (`KnownScript.
  // Secp256k1Blake160`), a canonical system contract identity. Revisit if the
  // LSP is ever configured with a non-secp256k1 funding lock.
  fundingCellDeps: [
    {
      out_point: {
        tx_hash:
          "0xf8de3bb47d055cdf460d93a2a6e1b05f7432f9777c8c474abf4eec1d4aee5d37",
        index: "0x0",
      },
      dep_type: "dep_group",
    },
  ],
  minTlcExpiryDeltaMs: 14_400_000,
  tlcExpiryLimitMs: 14 * 86_400_000,
};

/** CKB EpochNumberWithFraction::new(1, 0, 1).full_value(). */
export const ONE_EPOCH = (1n << 40n) | 1n;

export const SHANNONS_PER_CKB = 100_000_000n;
