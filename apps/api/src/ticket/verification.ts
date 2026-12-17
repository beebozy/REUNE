// On-chain verification of a persisted ticket record.
//
// Combines the database ledger record with the live CKB Cell and runs the
// official-ticket predicate (`verifyOfficialTicket`). The function never trusts
// the browser or a tx hash alone: the Cell must be live, committed, match the
// pinned deployment, issuer, recipient, args, data, and confirmation policy.

import { eq } from "drizzle-orm";

import type { Database } from "../db/client.js";
import { ticketScriptDeployments, tickets } from "../db/schema.js";
import {
  deriveChainEventId,
  deriveMetadataHash,
  deriveTicketTypeId,
} from "../issuance/service.js";
import { bytesToHex } from "./payload.js";
import type { TicketChainReader } from "./chain.js";
import {
  TicketVerificationError,
  verifyOfficialTicket,
  type DeploymentRecord,
  type IssuanceRecord,
  type OutPoint,
  type TicketVerificationErrorCode,
} from "./verify.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class TicketVerificationRequestError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "TicketVerificationRequestError";
  }
}

export interface TicketVerificationResult {
  verified: boolean;
  ticketId: string;
  ticketStatus: string;
  code: TicketVerificationErrorCode | string | null;
  message: string | null;
  network: string | null;
  confirmations: number | null;
  minConfirmations: number;
  txHash: string | null;
  outpoint: OutPoint | null;
  checkedAt: string;
}

export interface VerifyTicketRecordInput {
  ticketId: string;
  minConfirmations?: number;
  now?: Date;
}

export async function verifyTicketRecord(
  db: Database,
  reader: TicketChainReader,
  input: VerifyTicketRecordInput,
): Promise<TicketVerificationResult> {
  if (!UUID_PATTERN.test(input.ticketId)) {
    throw new TicketVerificationRequestError(
      400,
      "INVALID_TICKET_ID",
      "ticketId must be a UUID.",
    );
  }
  const minConfirmations = input.minConfirmations ?? 3;
  const now = input.now ?? new Date();
  const checkedAt = now.toISOString();

  const [ticket] = await db
    .select()
    .from(tickets)
    .where(eq(tickets.id, input.ticketId))
    .limit(1);
  if (!ticket) {
    throw new TicketVerificationRequestError(
      404,
      "TICKET_NOT_FOUND",
      "Ticket was not found.",
    );
  }

  const notIssued = (code: string, message: string): TicketVerificationResult => ({
    verified: false,
    ticketId: ticket.id,
    ticketStatus: ticket.status,
    code,
    message,
    network: null,
    confirmations: null,
    minConfirmations,
    txHash: ticket.issuanceTxHash
      ? bytesToHex(ticket.issuanceTxHash).toLowerCase()
      : null,
    outpoint: null,
    checkedAt,
  });

  if (ticket.status === "PENDING_ISSUANCE" || ticket.status === "SUBMITTING") {
    return notIssued("TICKET_NOT_ISSUED", "Ticket issuance is not complete yet.");
  }
  if (ticket.status === "ISSUANCE_FAILED") {
    return notIssued("TICKET_NOT_ISSUED", "Ticket issuance failed.");
  }
  if (
    !ticket.deploymentId ||
    !ticket.typeArgs ||
    !ticket.issuanceTxHash ||
    !ticket.ckbOutpointTxHash ||
    ticket.ckbOutpointIndex === null
  ) {
    return notIssued(
      "INCOMPLETE_TICKET_RECORD",
      "Ticket has no complete on-chain issuance record.",
    );
  }

  const [deploymentRow] = await db
    .select()
    .from(ticketScriptDeployments)
    .where(eq(ticketScriptDeployments.id, ticket.deploymentId))
    .limit(1);
  if (!deploymentRow) {
    return notIssued(
      "UNKNOWN_DEPLOYMENT",
      "Ticket references an unknown script deployment.",
    );
  }
  if (deploymentRow.network !== "testnet" && deploymentRow.network !== "devnet") {
    return notIssued("UNKNOWN_NETWORK", "Ticket deployment network is unsupported.");
  }

  const ticketUid = bytesToHex(ticket.ticketUid).toLowerCase();
  const recipientLockHash = bytesToHex(ticket.recipientLockHash).toLowerCase();
  const issuanceTxHash = bytesToHex(ticket.issuanceTxHash).toLowerCase();
  const outpoint: OutPoint = {
    txHash: bytesToHex(ticket.ckbOutpointTxHash).toLowerCase(),
    index: ticket.ckbOutpointIndex,
  };

  const record: IssuanceRecord = {
    ticketUid,
    eventId: bytesToHex(deriveChainEventId(ticket.eventId)).toLowerCase(),
    ticketTypeId: bytesToHex(deriveTicketTypeId(ticket.ticketTypeId)).toLowerCase(),
    metadataHash: bytesToHex(
      deriveMetadataHash({
        eventId: ticket.eventId,
        ticketTypeId: ticket.ticketTypeId,
        ticketUid,
      }),
    ).toLowerCase(),
    recipientLockHash,
    expectedTypeArgs: ticket.typeArgs,
    outpoint,
    issuanceTxHash,
  };

  const deployment: DeploymentRecord = {
    network: deploymentRow.network,
    status: deploymentRow.status as DeploymentRecord["status"],
    codeHash: bytesToHex(deploymentRow.codeHash).toLowerCase(),
    hashType: deploymentRow.hashType,
    issuerLockHash: bytesToHex(deploymentRow.issuerLockHash).toLowerCase(),
  };

  let cell;
  try {
    cell = await reader.getTicketCell({ outpoint, minConfirmations });
  } catch (error) {
    return {
      verified: false,
      ticketId: ticket.id,
      ticketStatus: ticket.status,
      code: "CHAIN_UNAVAILABLE",
      message:
        error instanceof Error
          ? `Could not read CKB chain: ${error.message}`
          : "Could not read CKB chain.",
      network: deployment.network,
      confirmations: null,
      minConfirmations,
      txHash: issuanceTxHash,
      outpoint,
      checkedAt,
    };
  }

  if (!cell) {
    return {
      verified: false,
      ticketId: ticket.id,
      ticketStatus: ticket.status,
      code: "CHAIN_CELL_NOT_FOUND",
      message: "Ticket transaction or Cell was not found on chain.",
      network: deployment.network,
      confirmations: 0,
      minConfirmations,
      txHash: issuanceTxHash,
      outpoint,
      checkedAt,
    };
  }

  try {
    verifyOfficialTicket(cell, record, deployment, {
      network: deployment.network,
      minConfirmations,
      now: Math.floor(now.getTime() / 1000),
    });
    return {
      verified: true,
      ticketId: ticket.id,
      ticketStatus: ticket.status,
      code: null,
      message: null,
      network: deployment.network,
      confirmations: cell.confirmations,
      minConfirmations,
      txHash: issuanceTxHash,
      outpoint,
      checkedAt,
    };
  } catch (error) {
    if (error instanceof TicketVerificationError) {
      return {
        verified: false,
        ticketId: ticket.id,
        ticketStatus: ticket.status,
        code: error.code,
        message: error.message,
        network: deployment.network,
        confirmations: cell.confirmations,
        minConfirmations,
        txHash: issuanceTxHash,
        outpoint,
        checkedAt,
      };
    }
    throw error;
  }
}

export function isTicketVerificationRequestError(
  error: unknown,
): error is TicketVerificationRequestError {
  return error instanceof TicketVerificationRequestError;
}
