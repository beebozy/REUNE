// Reune Phase-0 harness (V2/V3/V4).
//
// Validates the last unproven funding path without the browser UI:
//   1. SDK tenant registration against the local Hosted LSP (V2).
//   2. Hosted tenant opens a private channel with a locally held dev wallet
//      via external funding: terms -> frozen tx -> wallet verify -> wallet
//      sign -> submit (V3/V4).
//   3. Once ready, the tenant pays a merchant invoice (full V4b topology).
//
// The wallet here is a CCC secp256k1 private-key signer. It is the same
// CCC/`signOnlyTransaction` path JoyID uses in the browser, so a pass here
// de-risks the JoyID leg; a JoyID-specific redirect bridge is still separate.
//
// This file is a disposable validation harness, not product code.

import { fiberlsp, MemoryStorage, debugRegisterTenant } from "fiber-lsp-sdk";
import { ccc } from "@ckb-ccc/ccc";
import fs from "node:fs";

function requireEnv(name, hint) {
  const value = process.env[name];
  if (!value || !value.trim()) {
    console.error(`\nMissing required environment variable: ${name}`);
    if (hint) console.error(hint);
    console.error("Copy validation/.env.example to validation/.env and fill it in.\n");
    process.exit(1);
  }
  return value.trim();
}

const CONFIG = {
  lspRpcUrl: process.env.LSP_RPC_URL || "http://127.0.0.1:8227",
  ckbRpcUrl: process.env.CKB_RPC_URL || "https://testnet.ckb.dev/rpc",
  // LSP public node id from `lsp_get_status.public_node_id` (no 0x).
  lspNodePublicKey: requireEnv(
    "LSP_PUBKEY",
    "The LSP node public key, without a 0x prefix (from `lsp_get_status.public_node_id`).",
  ),
  // Secrets: never commit these. They belong to disposable testnet identities.
  operatorToken: requireEnv(
    "OPERATOR_TOKEN",
    "Operator Biscuit token for `lsp_register_tenant`. Keep it server-side.",
  ),
  attendeePrivateKey: requireEnv(
    "ATTENDEE_PRIVATE_KEY",
    "32-byte hex private key of a faucet-funded attendee testnet wallet.",
  ),
  channelCkb: BigInt(process.env.CHANNEL_CKB || "50000"),
  // Optional: override trusted Fiber contract cell-deps (JSON array).
  networkDepsFile: process.env.NETWORK_DEPS_FILE || null,
  merchantInvoice: process.env.MERCHANT_INVOICE || null,
};

const SHANNONS = 100_000_000n;
const log = (...a) => console.log(...a);
const j = (v) =>
  JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2);

// ---------------------------------------------------------------------------
// CKB JSON-RPC (trusted chain source for the SDK ChainProvider)
// ---------------------------------------------------------------------------

async function ckbRpc(method, params) {
  const res = await fetch(CONFIG.ckbRpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }),
  });
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${j(body.error)}`);
  return body.result;
}

const normIndex = (i) => (typeof i === "number" ? "0x" + i.toString(16) : i);

function toSdkTx(tx) {
  return {
    version: tx.version,
    cell_deps: tx.cell_deps.map((d) => ({
      out_point: { tx_hash: d.out_point.tx_hash, index: normIndex(d.out_point.index) },
      dep_type: d.dep_type,
    })),
    header_deps: tx.header_deps,
    inputs: tx.inputs.map((i) => ({
      since: i.since,
      previous_output: {
        tx_hash: i.previous_output.tx_hash,
        index: normIndex(i.previous_output.index),
      },
    })),
    outputs: tx.outputs.map((o) => ({
      capacity: o.capacity,
      lock: o.lock,
      type: o.type ?? null,
    })),
    outputs_data: tx.outputs_data,
    witnesses: tx.witnesses ?? [],
  };
}

const chain = {
  async getLiveCell(op) {
    const r = await ckbRpc("get_live_cell", [
      { tx_hash: op.tx_hash, index: op.index },
      true,
    ]);
    if (!r || !r.cell) return null;
    return {
      output: {
        capacity: r.cell.output.capacity,
        lock: r.cell.output.lock,
        type: r.cell.output.type ?? null,
      },
      data: r.cell.data?.content ?? "0x",
    };
  },
  async getTransaction(hash) {
    const r = await ckbRpc("get_transaction", [hash]);
    if (!r || r.tx_status?.status !== "committed") return null;
    return toSdkTx(r.transaction);
  },
  async getCell(op) {
    // Resolve from the creating transaction so already-spent funding inputs
    // still resolve, as the SDK requires during verification.
    const r = await ckbRpc("get_transaction", [op.tx_hash]);
    if (!r || !r.transaction) return null;
    const idx = Number(BigInt(op.index));
    const o = r.transaction.outputs[idx];
    if (!o) return null;
    return {
      output: { capacity: o.capacity, lock: o.lock, type: o.type ?? null },
      data: r.transaction.outputs_data[idx],
    };
  },
};

// ---------------------------------------------------------------------------
// Trusted network parameters (Fiber testnet, v0.11.0-rc1)
// ---------------------------------------------------------------------------

const FIBT_NETWORK = {
  currency: "Fibt",
  // Fiber FundingLock / CommitmentLock deployed on CKB testnet (args empty).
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
  // The node includes its contract deps; the wallet's lock deps are supplied
  // separately via FundingTerms.fundingLockScriptCellDeps.
  fundingCellDeps: CONFIG.networkDepsFile
    ? JSON.parse(fs.readFileSync(CONFIG.networkDepsFile, "utf8"))
    : [],
  minTlcExpiryDeltaMs: 14_400_000,
  tlcExpiryLimitMs: 14 * 86_400_000,
};

// CKB EpochNumberWithFraction::new(1, 0, 1).full_value():
// (length << 40) | (index << 24) | number
const ONE_EPOCH = (1n << 40n) | 1n;

// ---------------------------------------------------------------------------
// Dev wallet (CCC secp256k1 signer)
// ---------------------------------------------------------------------------

const cccClient = new ccc.ClientPublicTestnet();
const signer = new ccc.SignerCkbPrivateKey(cccClient, CONFIG.attendeePrivateKey);
const addressObj = await signer.getRecommendedAddressObj();
const walletLock = {
  code_hash: addressObj.script.codeHash,
  hash_type: addressObj.script.hashType,
  args: addressObj.script.args,
};

const secp = await cccClient.getKnownScript(ccc.KnownScript.Secp256k1Blake160);
const walletLockCellDeps = secp.cellDeps.map((d) => ({
  out_point: {
    tx_hash: d.cellDep.outPoint.txHash,
    index: normIndex(d.cellDep.outPoint.index),
  },
  dep_type: d.cellDep.depType === "depGroup" ? "dep_group" : "code",
}));

const terms = {
  fundingAmount: CONFIG.channelCkb * SHANNONS,
  shutdownScript: walletLock,
  fundingLockScript: walletLock,
  fundingLockScriptCellDeps: walletLockCellDeps,
  commitmentDelayEpoch: ONE_EPOCH,
  commitmentFeeRate: 1000n,
  fundingFeeRate: 1000n,
  maxFundingFee: 1n * SHANNONS,
  maxWalletDebit: CONFIG.channelCkb * SHANNONS + 1n * SHANNONS,
  // The LSP auto-accepts with `auto_accept_channel_ckb_funding_amount`, whose
  // default is MIN_OCCUPIED_CAPACITY (99 CKB) + DEFAULT_MIN_SHUTDOWN_FEE
  // (1 CKB) = 100 CKB. get_funding_and_reserved_amount() then carves all 100 CKB
  // into the remote reserve (0 usable remote balance). The SDK requires
  // `context.remote_amount === terms.remoteFundingAmount` and
  // `outputs[0].capacity === fundingAmount + remoteFundingAmount`, so this must
  // be 100 CKB, not 0. It is deterministic for an LSP with default config.
  remoteFundingAmount: 100n * SHANNONS,
  tlcExpiryDeltaMs: 14_400_000,
  closeFeeRate: 1000n,
};

function toCccTxLike(tx) {
  return {
    version: tx.version,
    cellDeps: tx.cell_deps.map((d) => ({
      outPoint: { txHash: d.out_point.tx_hash, index: d.out_point.index },
      depType: d.dep_type === "dep_group" ? "depGroup" : "code",
    })),
    headerDeps: tx.header_deps,
    inputs: tx.inputs.map((i) => ({
      previousOutput: {
        txHash: i.previous_output.tx_hash,
        index: i.previous_output.index,
      },
      since: i.since,
    })),
    outputs: tx.outputs.map((o) => ({
      capacity: o.capacity,
      lock: {
        codeHash: o.lock.code_hash,
        hashType: o.lock.hash_type,
        args: o.lock.args,
      },
      type: o.type
        ? { codeHash: o.type.code_hash, hashType: o.type.hash_type, args: o.type.args }
        : undefined,
    })),
    outputsData: tx.outputs_data,
    witnesses: tx.witnesses,
  };
}

let dumpedFundingTx = false;

const wallet = {
  async getFundingTerms() {
    return terms;
  },

  async verifyFunding(tx, approvedTerms) {
    // The SDK re-verifies everything independently; here we only log the frozen
    // transaction and assert the one structural invariant we own.
    if (!dumpedFundingTx) {
      dumpedFundingTx = true;
      log("\n=== frozen unsigned_funding_tx (from node) ===");
      log(j(tx));
    }
    const expected = approvedTerms.fundingAmount + approvedTerms.remoteFundingAmount;
    const out0 = tx.outputs[0];
    if (!out0 || BigInt(out0.capacity) !== expected) {
      throw new Error(
        `Channel output capacity ${out0?.capacity} != fundingAmount+remoteFundingAmount (${expected})`,
      );
    }
    // Approve every input, in order, as the contract requires.
    return tx.inputs.map((i) => i.previous_output);
  },

  async signFundingTransaction(tx) {
    const cccTx = ccc.Transaction.from(toCccTxLike(tx));
    // Resolve previous-output metadata needed to compute each input sighash.
    await Promise.all(cccTx.inputs.map((i) => i.completeExtraInfos(cccClient)));
    const signed = await signer.signOnlyTransaction(cccTx);
    log(`signed funding tx: ${signed.witnesses.length} witness(es)`);
    // Only witnesses may change; the SDK rejects any raw-body mutation.
    return { ...tx, witnesses: signed.witnesses };
  },
};

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

log("attendee address:", await signer.getRecommendedAddress());
log("wallet lock:", j(walletLock));
log("channel funding:", CONFIG.channelCkb.toString(), "CKB; LSP remote contribution: 100 CKB (reserved)");

const storage = new MemoryStorage();
const lsp = new fiberlsp({
  storage,
  chain,
  onConfirm: async () => true,
  pollIntervalMs: 1500,
});

const registration = {
  async register(params) {
    log("\n=== lsp_register_tenant params ===");
    log(j(params));
    const result = await debugRegisterTenant({
      rpcUrl: CONFIG.lspRpcUrl,
      token: CONFIG.operatorToken,
      params,
    });
    log("tenant registered:", result.tenant?.tenant_id);
    return result;
  },
};

log("\n=== V2: tenant registration (SDK proof) ===");
const info = await lsp.setup({
  fiberLsp: {
    rpcUrl: CONFIG.lspRpcUrl,
    nodePublicKey: CONFIG.lspNodePublicKey,
    network: FIBT_NETWORK,
  },
  registration,
});
log("tenant info:", j(info));

log("\n=== V3/V4: external-funded channel open ===");
const client = lsp.createClient(info.tenantId);
let channel;
try {
  channel = await client.openChannel({ wallet });
  log("\n=== openChannel result ===");
  log(j(channel));
} catch (error) {
  log("\n=== openChannel FAILED ===");
  log(error?.stack || String(error));
  // Surface the stored proposal for diagnosis even when verification failed.
  const record = await storage.get(`tenant/${info.tenantId}`);
  const openings = record?.openings ?? [];
  for (const o of openings) {
    log(`\n--- opening stage=${o.stage} ---`);
    log("terms:", j(o.terms));
    if (o.proposal) {
      log("proposal.channel_id:", o.proposal.channel_id);
      log("unsigned_funding_tx:", j(o.proposal.unsigned_funding_tx));
      log("opening_context:", j(o.proposal.opening_context));
    }
  }
  await client.cleanup().catch(() => {});
  await lsp.cleanup(info.tenantId).catch(() => {});
  process.exit(1);
}

// The SDK has no waitForChannelReady; readiness (funding tx committed and both
// refunds verified on chain) is surfaced by listChannels() polling, which also
// drives the client's background recovery rounds.
async function waitForReady(channelId, timeoutMs = 240_000) {
  const startedAt = Date.now();
  let last;
  while (Date.now() - startedAt < timeoutMs) {
    const channels = await client.listChannels();
    last = channels.find((c) => c.channelId === channelId);
    if (last?.ready) return last;
    if (last?.failureReason) throw new Error(`channel failed: ${last.failureReason}`);
    log(
      `  … waiting for channel ready (state=${last?.state ?? "unknown"}, ` +
        `local=${last?.localBalance ?? "?"}, elapsed=${Math.round((Date.now() - startedAt) / 1000)}s)`,
    );
    await new Promise((r) => setTimeout(r, 5000));
  }
  throw new Error(`channel did not become ready in time; last=${j(last)}`);
}

log("\n=== V3/V4: wait for channel ready (on-chain funding confirmation) ===");
const ready = await waitForReady(channel.channelId);
log("\n=== channel READY ===");
log(j(ready));

if (CONFIG.merchantInvoice) {
  log("\n=== V4b: tenant pays merchant invoice (tenant -> LSP -> merchant) ===");
  const parsed = client.parseInvoice(CONFIG.merchantInvoice);
  log("invoice parsed:", j({ amount: parsed.amount, currency: parsed.currency, expiresAt: parsed.expiresAt }));
  const sent = await client.payInvoice({
    channelId: ready.channelId,
    invoice: CONFIG.merchantInvoice,
    maxFee: 2n * SHANNONS,
  });
  log("payment submitted:", j({ status: sent.status, complete: sent.complete, fee: sent.fee }));

  // The payer must stay online until the HTLC settles: settlement is an
  // interactive commitment update, so exiting on `Inflight` strands the TLC.
  // `status=Success` precedes full local reconciliation (`complete=true`), so
  // keep polling until `complete` or a terminal failure.
  const startedAt = Date.now();
  let payment = sent;
  while (Date.now() - startedAt < 180_000) {
    payment = await client.getPayment({ paymentHash: sent.paymentHash, direction: "outgoing" });
    log(
      `  … payment status=${payment?.status ?? "?"} complete=${payment?.complete ?? "?"} ` +
        `elapsed=${Math.round((Date.now() - startedAt) / 1000)}s`,
    );
    if (payment?.complete || payment?.status === "Failed") break;
    await new Promise((r) => setTimeout(r, 3000));
  }
  log("\n=== payment FINAL ===");
  log(j(payment));
  const settled = ["Success", "Paid"].includes(payment?.status);
  if (!settled) {
    log("PAYMENT DID NOT SETTLE");
    await client.cleanup().catch(() => {});
    await lsp.cleanup(info.tenantId).catch(() => {});
    process.exit(2);
  }
  if (!payment?.complete) {
    // Settlement succeeded at the network level but the payer's local channel
    // records had not fully reconciled before the wait elapsed.
    log("NOTE: status=Success but local reconciliation (complete) not yet true");
  }
}

await client.cleanup().catch(() => {});
await lsp.cleanup(info.tenantId).catch(() => {});
process.exit(0);
