import { ccc } from "@ckb-ccc/ccc";
import type {
  CellDep,
  FundingTerms,
  FundingWallet,
  Script,
  Transaction,
} from "fiber-lsp-sdk";
import { ONE_EPOCH, SHANNONS_PER_CKB } from "./config";
import { hexIndex } from "./hex";

/**
 * CKB testnet enforces a minimum fee rate of 1000 shannons/KW on the funding
 * transaction. The LSP computes the fee from the *unsigned* transaction size,
 * but the fee is paid by the funding inputs' witnesses, which the wallet fills
 * in later. JoyID's lock witness is larger than the placeholder the LSP sized
 * against, so a rate of exactly 1000 under-pays once the tx is signed.
 *
 * Measured on testnet: the unsigned estimate was 0.897 KW (897 shannons at
 * 1000/KW) while the signed tx was 1.179 KW (1179 shannons required), so the
 * final tx is ~31% larger. Submitting 2x the minimum leaves ~52% headroom over
 * that growth; the absolute over-payment is only a few thousand shannons and
 * remains far below `maxFundingFee` (1 CKB).
 */
const FUNDING_FEE_RATE = 2000n;
const COMMITMENT_FEE_RATE = 1000n;

export interface FundingConfig {
  /** CKB the attendee contributes to the channel. */
  channelCkb: bigint;
  /** CKB the LSP auto-contributes and fully reserves (default 100). */
  remoteFundingCkb: bigint;
  /** Upper bound on the funding fee the wallet accepts, in CKB. */
  maxFundingFeeCkb?: bigint;
}

function toSdkScript(script: ccc.Script): Script {
  return {
    code_hash: script.codeHash,
    hash_type: script.hashType,
    args: script.args,
  };
}

/** Convert the SDK's raw transaction into a CCC transaction shape. */
function toCccTransactionLike(tx: Transaction): ccc.TransactionLike {
  return {
    version: tx.version,
    cellDeps: tx.cell_deps.map((dep) => ({
      outPoint: {
        txHash: dep.out_point.tx_hash,
        index: dep.out_point.index,
      },
      depType: dep.dep_type === "dep_group" ? "depGroup" : "code",
    })),
    headerDeps: tx.header_deps,
    inputs: tx.inputs.map((input) => ({
      previousOutput: {
        txHash: input.previous_output.tx_hash,
        index: input.previous_output.index,
      },
      since: input.since,
    })),
    outputs: tx.outputs.map((output) => ({
      capacity: output.capacity,
      lock: {
        codeHash: output.lock.code_hash,
        hashType: output.lock.hash_type,
        args: output.lock.args,
      },
      type: output.type
        ? {
            codeHash: output.type.code_hash,
            hashType: output.type.hash_type,
            args: output.type.args,
          }
        : undefined,
    })),
    outputsData: tx.outputs_data,
    witnesses: tx.witnesses,
  };
}

/**
 * Adapt a CCC signer (JoyID popup) to the LSP SDK's FundingWallet contract.
 *
 * The wallet owns the funding inputs; the LSP only freezes an unsigned funding
 * transaction. We approve it after a structural sanity check, then sign only the
 * witnesses with `signOnlyTransaction` and hand the witnesses back. The SDK
 * independently re-verifies the transaction against trusted chain data, so this
 * adapter must not be the sole gate — it only refuses obvious mismatches early.
 */
export function createFundingWallet(options: {
  signer: ccc.Signer;
  client: ccc.Client;
  config: FundingConfig;
}): FundingWallet {
  const { signer, client, config } = options;
  const maxFundingFee = (config.maxFundingFeeCkb ?? 1n) * SHANNONS_PER_CKB;

  return {
    async getFundingTerms(): Promise<FundingTerms> {
      const address = await signer.getRecommendedAddressObj();
      const lock = toSdkScript(address.script);

      // The funding inputs are locked by the wallet's own lock script, so the
      // node needs that lock's cell deps. For JoyID this is the JoyID lock, not
      // secp256k1.
      const known = await client.getKnownScript(ccc.KnownScript.JoyId);
      // Some known-script deps are type-ID cells whose outpoint changes when the
      // code cell moves (the JoyID lock cell has already moved; the configured
      // outpoint is spent). The LSP submits `fundingLockScriptCellDeps` verbatim,
      // so passing the configured outpoints makes the node fail with
      // `Resolve failed Unknown(OutPoint(...))`. Resolve each `type` dep to its
      // current live cell first; `getCellDeps` falls back to the configured
      // outpoint only when no live type cell can be found.
      const resolvedDeps = await client.getCellDeps(known.cellDeps);
      const fundingLockScriptCellDeps: CellDep[] = resolvedDeps.map((dep) => ({
        out_point: {
          tx_hash: dep.outPoint.txHash,
          index: hexIndex(dep.outPoint.index),
        },
        dep_type: dep.depType === "depGroup" ? "dep_group" : "code",
      }));
      // The hosted LSP contributes its 100 CKB remote funding from its own
      // secp256k1-blake160 input. The node adds that lock's dep group to the
      // funding tx; include it in the wallet's allowed dependency list too so
      // SDK funding verification accepts the transaction. `network.fundingCellDeps`
      // is reserved for the Fiber FundingLock contract deps used by close templates.
      const secpGroup: CellDep = {
        out_point: {
          tx_hash:
            "0xf8de3bb47d055cdf460d93a2a6e1b05f7432f9777c8c474abf4eec1d4aee5d37",
          index: "0x0",
        },
        dep_type: "dep_group",
      };
      if (
        !fundingLockScriptCellDeps.some(
          (dep) =>
            dep.out_point.tx_hash === secpGroup.out_point.tx_hash &&
            dep.out_point.index === secpGroup.out_point.index &&
            dep.dep_type === secpGroup.dep_type,
        )
      ) {
        fundingLockScriptCellDeps.push(secpGroup);
      }

      const fundingAmount = config.channelCkb * SHANNONS_PER_CKB;

      return {
        fundingAmount,
        shutdownScript: lock,
        fundingLockScript: lock,
        fundingLockScriptCellDeps,
        commitmentDelayEpoch: ONE_EPOCH,
        commitmentFeeRate: COMMITMENT_FEE_RATE,
        fundingFeeRate: FUNDING_FEE_RATE,
        maxFundingFee,
        maxWalletDebit: fundingAmount + maxFundingFee,
        remoteFundingAmount: config.remoteFundingCkb * SHANNONS_PER_CKB,
        tlcExpiryDeltaMs: 14_400_000,
        closeFeeRate: 1000n,
      };
    },

    async verifyFunding(tx, terms) {
      const expected = terms.fundingAmount + terms.remoteFundingAmount;
      const channelOutput = tx.outputs[0];
      if (!channelOutput || BigInt(channelOutput.capacity) !== expected) {
        throw new Error(
          `Channel output capacity ${channelOutput?.capacity ?? "missing"} does not ` +
            `equal fundingAmount + remoteFundingAmount (${expected})`,
        );
      }
      // Approve every input, in order, as the FundingWallet contract requires.
      return tx.inputs.map((input) => input.previous_output);
    },

    async signFundingTransaction(tx) {
      const cccTx = ccc.Transaction.from(toCccTransactionLike(tx));
      // Resolve previous-output metadata needed to compute each input sighash.
      await Promise.all(
        cccTx.inputs.map((input) => input.completeExtraInfos(client)),
      );
      const signed = await signer.signOnlyTransaction(cccTx);
      // Only witnesses may change; the SDK rejects any raw-body mutation.
      return { ...tx, witnesses: signed.witnesses };
    },
  };
}
