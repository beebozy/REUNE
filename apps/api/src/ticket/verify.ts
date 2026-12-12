// Official Reune ticket predicate.
//
// A Cell is a Reune ticket only when *all* of the following hold:
//
//   1. Its type code hash and hash type match a known deployment.
//   2. The deployment is active or retired; a candidate deployment is not
//      recognized.
//   3. Its type args are exactly the expected 96 bytes, and the issuer hash in
//      those args is the deployment's pinned issuer.
//   4. Its type args recipient, output lock hash, and ledger recipient agree.
//   5. Its outpoint and mint transaction match the ledger record.
//   6. Its 121-byte data payload matches the ledger record.
//   7. The issuing transaction is committed, the Cell is live, and the
//      confirmation policy is satisfied.
//
// An unknown code hash, an unknown issuer, or a Cell that is not in the ledger
// is never reported as an official Reune ticket. This is the application-level
// pinning the type script cannot do by itself: the script only sees the
// attacker-controlled `issuer_lock_hash` in its args.

import {
  bytesEqual,
  parseTicketArgs,
  parseTicketData,
  TicketCodecError,
  type TicketArgs,
  type TicketData,
} from "./payload.js";

export type DeploymentStatus =
  | "candidate"
  | "active"
  | "retired"
  | "rejected"
  | "revoked";

export interface OutPoint {
  txHash: string;
  index: number;
}

export interface DeploymentRecord {
  network: "devnet" | "testnet";
  status: DeploymentStatus;
  codeHash: string;
  hashType: string;
  issuerLockHash: string;
}

export interface ChainTicketCell {
  outpoint: OutPoint;
  type: {
    codeHash: string;
    hashType: string;
    args: Uint8Array;
  };
  lockHash: string;
  data: Uint8Array;
  live: boolean;
  status: "committed" | "pending" | "proposed" | "unknown";
  confirmations: number;
}

export interface IssuanceRecord {
  ticketUid: string;
  eventId: string;
  ticketTypeId: string;
  metadataHash: string;
  recipientLockHash: string;
  expectedTypeArgs: Uint8Array;
  outpoint: OutPoint;
  issuanceTxHash: string;
}

export interface VerifyOptions {
  network: "devnet" | "testnet";
  minConfirmations: number;
  now?: number;
  maxClockSkewSeconds?: number;
}

export type TicketVerificationErrorCode =
  | "UNKNOWN_NETWORK"
  | "DEPLOYMENT_NOT_ACTIVE"
  | "DEPLOYMENT_NOT_CANDIDATE"
  | "UNKNOWN_CODE_HASH"
  | "UNKNOWN_HASH_TYPE"
  | "INVALID_TYPE_ARGS"
  | "TYPE_ARGS_MISMATCH"
  | "UNKNOWN_ISSUER"
  | "RECIPIENT_MISMATCH"
  | "OUTPOINT_MISMATCH"
  | "INVALID_DATA"
  | "UNSUPPORTED_DATA_VERSION"
  | "DATA_MISMATCH"
  | "INVALID_ISSUED_AT"
  | "NOT_LIVE"
  | "NOT_COMMITTED"
  | "INSUFFICIENT_CONFIRMATIONS";

export class TicketVerificationError extends Error {
  constructor(
    readonly code: TicketVerificationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "TicketVerificationError";
  }
}

export interface VerifiedTicket {
  official: true;
  data: TicketData;
  args: TicketArgs;
}

/**
 * Decide whether a chain Cell is an official Reune ticket.
 *
 * Throws `TicketVerificationError` on the first failed check. Callers must treat
 * any error as "not an official Reune ticket" and must not display the Cell as
 * such.
 */
export function verifyOfficialTicket(
  cell: ChainTicketCell,
  record: IssuanceRecord,
  deployment: DeploymentRecord,
  options: VerifyOptions,
): VerifiedTicket {
  return verifyTicket(cell, record, deployment, options, false);
}

/**
 * Verify a ticket against a candidate deployment during a canary.
 *
 * This is deliberately a separate entry point: candidate tickets must never be
 * displayed or treated as official. Use it only in the internal canary path,
 * before the deployment is promoted to `active`.
 */
export function verifyCanaryTicket(
  cell: ChainTicketCell,
  record: IssuanceRecord,
  deployment: DeploymentRecord,
  options: VerifyOptions,
): VerifiedTicket {
  if (deployment.status !== "candidate") {
    throw new TicketVerificationError(
      "DEPLOYMENT_NOT_CANDIDATE",
      "canary verification requires a candidate deployment",
    );
  }
  return verifyTicket(cell, record, deployment, options, true);
}

function verifyTicket(
  cell: ChainTicketCell,
  record: IssuanceRecord,
  deployment: DeploymentRecord,
  options: VerifyOptions,
  allowCandidate: boolean,
): VerifiedTicket {
  if (deployment.network !== options.network) {
    throw new TicketVerificationError(
      "UNKNOWN_NETWORK",
      `deployment is for ${deployment.network}, expected ${options.network}`,
    );
  }

  // Only active and retired deployments are official. `candidate` is limited to
  // the internal canary, `rejected` is a failed canary, and `revoked` is a
  // security failure. None of those may be shown as a Reune ticket.
  const recognized =
    deployment.status === "active" || deployment.status === "retired";
  if (!recognized && !(allowCandidate && deployment.status === "candidate")) {
    throw new TicketVerificationError(
      "DEPLOYMENT_NOT_ACTIVE",
      "ticket deployment is not active or retired",
    );
  }

  if (cell.type.codeHash !== deployment.codeHash) {
    throw new TicketVerificationError(
      "UNKNOWN_CODE_HASH",
      "ticket type code hash is not a known Reune deployment",
    );
  }

  if (cell.type.hashType !== deployment.hashType) {
    throw new TicketVerificationError(
      "UNKNOWN_HASH_TYPE",
      "ticket type hash type does not match the deployment",
    );
  }

  if (cell.type.args.length !== 96) {
    throw new TicketVerificationError(
      "INVALID_TYPE_ARGS",
      `ticket args must be 96 bytes, got ${cell.type.args.length}`,
    );
  }

  // Exact args equality is the simplest way to bind type id, recipient, and
  // issuer to the ledger. It also prevents a known code hash from being reused
  // with different args under the same issuance record.
  if (!bytesEqual(cell.type.args, record.expectedTypeArgs)) {
    throw new TicketVerificationError(
      "TYPE_ARGS_MISMATCH",
      "ticket args do not match the expected issuance args",
    );
  }

  const args = parseArgs(cell.type.args);

  if (args.issuerLockHash !== deployment.issuerLockHash) {
    throw new TicketVerificationError(
      "UNKNOWN_ISSUER",
      "ticket issuer is not the pinned Reune issuer",
    );
  }

  if (args.recipientLockHash !== record.recipientLockHash) {
    throw new TicketVerificationError(
      "RECIPIENT_MISMATCH",
      "ticket args recipient does not match the issuance record",
    );
  }

  if (cell.lockHash !== record.recipientLockHash) {
    throw new TicketVerificationError(
      "RECIPIENT_MISMATCH",
      "ticket output is not locked to the issuance recipient",
    );
  }

  if (
    record.outpoint.txHash !== record.issuanceTxHash ||
    cell.outpoint.txHash !== record.outpoint.txHash ||
    cell.outpoint.index !== record.outpoint.index
  ) {
    throw new TicketVerificationError(
      "OUTPOINT_MISMATCH",
      "ticket outpoint does not match the issuance record",
    );
  }

  const data = parseData(cell.data);

  if (
    data.eventId !== record.eventId ||
    data.ticketTypeId !== record.ticketTypeId ||
    data.ticketUid !== record.ticketUid ||
    data.metadataHash !== record.metadataHash
  ) {
    throw new TicketVerificationError(
      "DATA_MISMATCH",
      "ticket data does not match the issuance record",
    );
  }

  const now = options.now ?? Math.floor(Date.now() / 1000);
  const skew = options.maxClockSkewSeconds ?? 300;
  if (data.issuedAt <= 0n || data.issuedAt > BigInt(now + skew)) {
    throw new TicketVerificationError(
      "INVALID_ISSUED_AT",
      "ticket issuance timestamp is not plausible",
    );
  }

  if (!cell.live) {
    throw new TicketVerificationError("NOT_LIVE", "ticket Cell is not live");
  }

  if (cell.status !== "committed") {
    throw new TicketVerificationError(
      "NOT_COMMITTED",
      "ticket transaction is not committed",
    );
  }

  if (cell.confirmations < options.minConfirmations) {
    throw new TicketVerificationError(
      "INSUFFICIENT_CONFIRMATIONS",
      `ticket has ${cell.confirmations} confirmations, requires ${options.minConfirmations}`,
    );
  }

  return { official: true, data, args };
}

function parseData(bytes: Uint8Array): TicketData {
  try {
    return parseTicketData(bytes);
  } catch (error) {
    if (error instanceof TicketCodecError) {
      if (error.code === "UNSUPPORTED_DATA_VERSION") {
        throw new TicketVerificationError("UNSUPPORTED_DATA_VERSION", error.message);
      }
      throw new TicketVerificationError("INVALID_DATA", error.message);
    }
    throw error;
  }
}

function parseArgs(bytes: Uint8Array): TicketArgs {
  try {
    return parseTicketArgs(bytes);
  } catch (error) {
    if (error instanceof TicketCodecError) {
      throw new TicketVerificationError("INVALID_TYPE_ARGS", error.message);
    }
    throw error;
  }
}
