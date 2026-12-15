// CKB ticket issuance.
//
// One paid order, one ticket. The flow is deliberately resumable:
//
//   1. Build and sign the mint transaction without touching the network.
//   2. Persist the signed transaction and its hash in `ticket_issuance_attempts`
//      before broadcasting. A crash after this point resumes the same tx instead
//      of minting a second ticket.
//   3. Broadcast, wait for commitment, then mark the ticket ISSUED.
//
// The ticket type script enforces exactly one output cell, a canonical Type ID,
// the committed recipient lock, and an input locked to the issuer. See
// packages/ticket-script/contract/src/main.rs.

import { and, eq, inArray, sql } from "drizzle-orm";
import { ccc } from "@ckb-ccc/ccc";

import type { Database } from "../db/client.js";
import {
  events,
  orders,
  ticketIssuanceAttempts,
  ticketScriptDeployments,
  ticketTypes,
  tickets,
} from "../db/schema.js";
import {
  bytesToHex,
  ckbBlake2b256,
  encodeTicketArgs,
  encodeTicketData,
} from "../ticket/payload.js";

/** 313 CKB. Occupied size for the ticket cell is 311 bytes (2 CKB of slack). */
export const TICKET_CELL_CAPACITY = 313n * 100_000_000n;

export class IssuanceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IssuanceError";
  }
}

/** blake2b-256(event UUID UTF-8). Stable for the lifetime of the event row. */
export function deriveChainEventId(eventUuid: string): Uint8Array {
  return ckbBlake2b256(new TextEncoder().encode(eventUuid));
}

/** The 16 raw bytes of a canonical UUID. */
export function deriveTicketTypeId(ticketTypeUuid: string): Uint8Array {
  const body = ticketTypeUuid.replace(/-/g, "");
  if (!/^[0-9a-fA-F]{32}$/.test(body)) {
    throw new IssuanceError("ticket type id is not a UUID.");
  }
  return new Uint8Array(Buffer.from(body, "hex"));
}

/**
 * Canonical metadata committed by `metadata_hash`. Only immutable identifiers
 * are included so later display edits cannot invalidate an issued ticket.
 */
export function deriveMetadataHash(input: {
  eventId: string;
  ticketTypeId: string;
  ticketUid: string;
}): Uint8Array {
  const canonical = JSON.stringify({
    v: 1,
    eventId: input.eventId,
    ticketTypeId: input.ticketTypeId,
    ticketUid: input.ticketUid,
  });
  return ckbBlake2b256(new TextEncoder().encode(canonical));
}

/**
 * Canonical Type ID: blake2b(serialized first CellInput || ticket output index
 * as u64 LE). Mirrors ckb-std `validate_type_id` on the mint path.
 *
 * CKB's molecule `CellInput` layout is `since: u64 || previous_output.tx_hash:
 * Byte32 || previous_output.index: u32`, all little-endian. The since field
 * comes FIRST, not after the outpoint.
 */
export function deriveTypeId(
  firstInput: { txHash: string; index: bigint | number; since?: bigint | number },
  outputIndex: number,
): Uint8Array {
  const txHash = firstInput.txHash.startsWith("0x")
    ? firstInput.txHash.slice(2)
    : firstInput.txHash;
  if (!/^[0-9a-fA-F]{64}$/.test(txHash)) {
    throw new IssuanceError("first input tx hash is not 32 bytes.");
  }
  const index = BigInt(firstInput.index);
  if (index < 0n || index > 0xffffffffn) {
    throw new IssuanceError("first input index is out of range.");
  }
  const since = BigInt(firstInput.since ?? 0);
  if (since < 0n || since > 0xffffffffffffffffn) {
    throw new IssuanceError("first input since is out of range.");
  }
  const outIndex = BigInt(outputIndex);
  if (outIndex < 0n || outIndex > 0xffffffffffffffffn) {
    throw new IssuanceError("ticket output index is out of range.");
  }

  const preimage = Buffer.alloc(8 + 32 + 4 + 8);
  preimage.writeBigUInt64LE(since, 0);
  Buffer.from(txHash, "hex").copy(preimage, 8);
  preimage.writeUInt32LE(Number(index), 40);
  preimage.writeBigUInt64LE(outIndex, 44);
  return ckbBlake2b256(preimage);
}

export interface IssueTicketInput {
  db: Database;
  client: ccc.Client;
  signer: ccc.Signer;
  deployment: typeof ticketScriptDeployments.$inferSelect;
  ticketId: string;
  orderId: string;
  now?: Date;
  /** Poll interval for commitment checks. */
  pollIntervalMs?: number;
  /** Max time to wait for commitment before leaving the tx resumable. */
  commitTimeoutMs?: number;
}

export interface IssueTicketResult {
  ticketId: string;
  txHash: string;
  resumed: boolean;
}

/** Mint one ticket for a paid order. Safe to retry. */
export async function issueTicket(input: IssueTicketInput): Promise<IssueTicketResult> {
  const now = input.now ?? new Date();
  const [ticket] = await input.db
    .select()
    .from(tickets)
    .where(eq(tickets.id, input.ticketId))
    .limit(1);

  if (!ticket) throw new IssuanceError(`Ticket ${input.ticketId} does not exist.`);
  if (ticket.orderId !== input.orderId) {
    throw new IssuanceError("Ticket does not belong to the supplied order.");
  }
  if (ticket.status === "ISSUED" || ticket.status === "CHECKED_IN") {
    return {
      ticketId: ticket.id,
      txHash: ticket.issuanceTxHash ? bytesToHex(ticket.issuanceTxHash) : "",
      resumed: true,
    };
  }
  if (ticket.status !== "PENDING_ISSUANCE" && ticket.status !== "SUBMITTING") {
    throw new IssuanceError(`Ticket ${ticket.id} is ${ticket.status}; refusing to mint.`);
  }

  const ticketOutputIndex = 0;
  const codeHash = `0x${Buffer.from(input.deployment.codeHash).toString("hex")}`;
  const depTxHash = `0x${Buffer.from(input.deployment.depTxHash).toString("hex")}`;
  const issuerLockHash = `0x${Buffer.from(input.deployment.issuerLockHash).toString("hex")}`;

  const resume = await loadLiveAttempt(input.db, ticket.id);
  if (resume?.rawSignedTx && resume.txHash) {
    const signed = ccc.Transaction.fromBytes(resume.rawSignedTx);
    const txHash = `0x${Buffer.from(resume.txHash).toString("hex")}`;
    await broadcastAndConfirm(input, {
      signed,
      txHash,
      ticketId: ticket.id,
      orderId: input.orderId,
      attemptId: resume.id,
      ticketOutputIndex:
        ticket.ckbOutpointIndex ?? ticketOutputIndex,
      now,
    });
    return { ticketId: ticket.id, txHash, resumed: true };
  }

  // A tx was submitted but its attempt row is gone. Only confirm; never rebuild.
  if (ticket.status === "SUBMITTING" && ticket.issuanceTxHash) {
    const txHash = bytesToHex(ticket.issuanceTxHash);
    const response = await input.client.getTransaction(txHash);
    if (response?.status === "committed") {
      await finalize(input.db, {
        ticketId: ticket.id,
        orderId: input.orderId,
        attemptId: null,
        txHash,
        ticketOutputIndex: ticket.ckbOutpointIndex ?? ticketOutputIndex,
        now,
      });
      return { ticketId: ticket.id, txHash, resumed: true };
    }
    throw new IssuanceError(
      `Ticket ${ticket.id} has submitted tx ${txHash} without a resumable attempt; manual reconciliation required.`,
    );
  }

  const [order] = await input.db
    .select()
    .from(orders)
    .where(eq(orders.id, input.orderId))
    .limit(1);
  if (!order) throw new IssuanceError(`Order ${input.orderId} does not exist.`);

  const [event] = await input.db
    .select()
    .from(events)
    .where(eq(events.id, ticket.eventId))
    .limit(1);
  const [ticketType] = await input.db
    .select()
    .from(ticketTypes)
    .where(eq(ticketTypes.id, ticket.ticketTypeId))
    .limit(1);
  if (!event || !ticketType) {
    throw new IssuanceError("Ticket event or ticket type is missing.");
  }

  const recipient = await ccc.Address.fromString(ticket.recipientAddress, input.client);
  const recipientLockHash = bytesToHex(ticket.recipientLockHash);
  if (recipient.script.hash().toLowerCase() !== recipientLockHash) {
    throw new IssuanceError("Recipient address does not match the stored lock hash.");
  }

  const issuedAtSeconds = BigInt(Math.floor(now.getTime() / 1000));
  const ticketUid = bytesToHex(ticket.ticketUid);
  const eventId = bytesToHex(deriveChainEventId(event.id));
  const ticketTypeId = bytesToHex(deriveTicketTypeId(ticketType.id));
  const metadataHash = bytesToHex(
    deriveMetadataHash({
      eventId: event.id,
      ticketTypeId: ticketType.id,
      ticketUid,
    }),
  );
  const ticketData = encodeTicketData({
    version: 1,
    eventId,
    ticketTypeId,
    ticketUid,
    issuedAt: issuedAtSeconds,
    metadataHash,
  });

  const placeholderArgs = bytesToHex(
    encodeTicketArgs({
      typeId: `0x${"00".repeat(32)}`,
      recipientLockHash,
      issuerLockHash,
    }),
  );

  const tx = ccc.Transaction.default();
  tx.addOutput(
    {
      capacity: TICKET_CELL_CAPACITY,
      lock: recipient.script,
      type: {
        codeHash,
        hashType: input.deployment.hashType as ccc.HashType,
        args: placeholderArgs,
      },
    },
    bytesToHex(ticketData),
  );
  tx.addCellDeps({
    outPoint: { txHash: depTxHash, index: input.deployment.depIndex },
    depType: "code",
  });

  // Adds issuer inputs and a change output. The ticket stays at output 0.
  await tx.completeFeeBy(input.signer);

  const firstInput = tx.inputs[0];
  if (!firstInput) throw new IssuanceError("Fee completion produced no inputs.");
  const typeId = bytesToHex(
    deriveTypeId(
      {
        txHash: firstInput.previousOutput.txHash,
        index: BigInt(firstInput.previousOutput.index.toString()),
        since: BigInt(firstInput.since.toString()),
      },
      ticketOutputIndex,
    ),
  );

  const finalArgs = bytesToHex(
    encodeTicketArgs({ typeId, recipientLockHash, issuerLockHash }),
  );
  const ticketOutput = tx.outputs[ticketOutputIndex];
  if (!ticketOutput?.type || ticketOutput.type.codeHash.toLowerCase() !== codeHash) {
    throw new IssuanceError("Ticket output is not at the expected index.");
  }
  ticketOutput.type = ccc.Script.from({
    codeHash,
    hashType: input.deployment.hashType as ccc.HashType,
    args: finalArgs,
  });

  const signed = await input.signer.signOnlyTransaction(tx);
  const txHash = signed.hash();
  const rawSignedTx = signed.toHex();

  const attemptId = await input.db.transaction(async (db) => {
    const [maxRow] = await db
      .select({
        max: sql<number>`coalesce(max(${ticketIssuanceAttempts.attemptNo}), 0)`,
      })
      .from(ticketIssuanceAttempts)
      .where(eq(ticketIssuanceAttempts.ticketId, ticket.id));
    const attemptNo = Number(maxRow?.max ?? 0) + 1;

    const [attempt] = await db
      .insert(ticketIssuanceAttempts)
      .values({
        ticketId: ticket.id,
        attemptNo,
        status: "SIGNED",
        txHash: Buffer.from(txHash.slice(2), "hex"),
        expectedTypeArgs: Buffer.from(finalArgs.slice(2), "hex"),
        rawSignedTx,
        updatedAt: now,
      })
      .returning({ id: ticketIssuanceAttempts.id });
    if (!attempt) throw new IssuanceError("Issuance attempt insert returned no row.");

    await db
      .update(tickets)
      .set({
        status: "SUBMITTING",
        deploymentId: input.deployment.id,
        typeCodeHash: Buffer.from(codeHash.slice(2), "hex"),
        typeHashType: input.deployment.hashType,
        typeArgs: Buffer.from(finalArgs.slice(2), "hex"),
        issuanceTxHash: Buffer.from(txHash.slice(2), "hex"),
        ckbOutpointTxHash: Buffer.from(txHash.slice(2), "hex"),
        ckbOutpointIndex: ticketOutputIndex,
        issuedAt: now,
        updatedAt: now,
      })
      .where(eq(tickets.id, ticket.id));

    return attempt.id;
  });

  await broadcastAndConfirm(input, {
    signed,
    txHash,
    ticketId: ticket.id,
    orderId: input.orderId,
    attemptId,
    ticketOutputIndex,
    now,
  });

  return { ticketId: ticket.id, txHash, resumed: false };
}

async function loadLiveAttempt(db: Database, ticketId: string) {
  const [row] = await db
    .select()
    .from(ticketIssuanceAttempts)
    .where(
      and(
        eq(ticketIssuanceAttempts.ticketId, ticketId),
        inArray(ticketIssuanceAttempts.status, ["BUILT", "SIGNED", "SUBMITTED"]),
      ),
    )
    .limit(1);
  return row ?? null;
}

async function broadcastAndConfirm(
  input: IssueTicketInput,
  ctx: {
    signed: ccc.Transaction;
    txHash: string;
    ticketId: string;
    orderId: string;
    attemptId: string | null;
    ticketOutputIndex: number;
    now: Date;
  },
): Promise<void> {
  try {
    await input.client.sendTransaction(ctx.signed);
  } catch (error) {
    // A resumed attempt may already be in the pool or chain. Treat an existing
    // transaction as success; only rethrow when the node has never seen it.
    const existing = await input.client.getTransaction(ctx.txHash);
    if (!existing) throw error;
  }
  if (ctx.attemptId) {
    await input.db
      .update(ticketIssuanceAttempts)
      .set({ status: "SUBMITTED", updatedAt: new Date() })
      .where(eq(ticketIssuanceAttempts.id, ctx.attemptId));
  }

  const response = await input.client.waitTransaction(
    ctx.txHash,
    0,
    input.commitTimeoutMs ?? 120_000,
    input.pollIntervalMs ?? 2_000,
  );
  if (!response || response.status !== "committed") {
    throw new IssuanceError(
      `Transaction ${ctx.txHash} was submitted but is not committed yet.`,
    );
  }

  await finalize(input.db, {
    ticketId: ctx.ticketId,
    orderId: ctx.orderId,
    attemptId: ctx.attemptId,
    txHash: ctx.txHash,
    ticketOutputIndex: ctx.ticketOutputIndex,
    now: ctx.now,
  });
}

async function finalize(
  db: Database,
  ctx: {
    ticketId: string;
    orderId: string;
    attemptId: string | null;
    txHash: string;
    ticketOutputIndex: number;
    now: Date;
  },
): Promise<void> {
  await db.transaction(async (tx) => {
    if (ctx.attemptId) {
      await tx
        .update(ticketIssuanceAttempts)
        .set({ status: "COMMITTED", updatedAt: new Date() })
        .where(eq(ticketIssuanceAttempts.id, ctx.attemptId));
    }
    const [updated] = await tx
      .update(tickets)
      .set({
        status: "ISSUED",
        issuanceTxHash: Buffer.from(ctx.txHash.slice(2), "hex"),
        ckbOutpointTxHash: Buffer.from(ctx.txHash.slice(2), "hex"),
        ckbOutpointIndex: ctx.ticketOutputIndex,
        updatedAt: ctx.now,
      })
      .where(and(eq(tickets.id, ctx.ticketId), eq(tickets.status, "SUBMITTING")))
      .returning({ id: tickets.id });

    if (updated) {
      await tx
        .update(orders)
        .set({ status: "TICKET_ISSUED", updatedAt: ctx.now })
        .where(eq(orders.id, ctx.orderId));
    }
  });
}
