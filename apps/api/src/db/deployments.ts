// Record ticket-script deployments.
//
// Deployment records are operator data, not schema: the same migration set runs
// against every environment, while each network gets its own recorded script.
// A deployment is only usable for issuance when its status is `active`.

import { and, eq } from "drizzle-orm";

import type { Database } from "./client.js";
import { ticketScriptDeployments } from "./schema.js";

export type TicketDeploymentNetwork = "devnet" | "testnet";
export type TicketDeploymentStatus =
  | "candidate"
  | "active"
  | "retired"
  | "rejected"
  | "revoked";
export type TicketDeploymentHashType = "data" | "data1" | "data2" | "type";

export interface TicketDeploymentInput {
  network: TicketDeploymentNetwork;
  label: string;
  status: TicketDeploymentStatus;
  codeHash: string;
  hashType: TicketDeploymentHashType;
  depTxHash: string;
  depIndex: number;
  issuerLockHash: string;
  activatedAt: string | null;
  approvedBy: string | null;
}

export class TicketDeploymentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TicketDeploymentError";
  }
}

const HEX32 = /^0x[0-9a-f]{64}$/;
const NETWORKS = new Set<TicketDeploymentNetwork>(["devnet", "testnet"]);
const STATUSES = new Set<TicketDeploymentStatus>([
  "candidate",
  "active",
  "retired",
  "rejected",
  "revoked",
]);
const HASH_TYPES = new Set<TicketDeploymentHashType>([
  "data",
  "data1",
  "data2",
  "type",
]);

function hex32(value: string, field: string): string {
  const normalized = value.toLowerCase();
  if (!HEX32.test(normalized)) {
    throw new TicketDeploymentError(`${field} must be 32-byte hex.`);
  }
  return normalized;
}

function bytes(value: string): Uint8Array {
  return Buffer.from(value.slice(2), "hex");
}

export async function recordTicketDeployment(
  db: Database,
  input: TicketDeploymentInput,
): Promise<typeof ticketScriptDeployments.$inferSelect> {
  if (!NETWORKS.has(input.network)) {
    throw new TicketDeploymentError("network must be devnet or testnet.");
  }
  if (!STATUSES.has(input.status)) {
    throw new TicketDeploymentError("status is invalid.");
  }
  if (!HASH_TYPES.has(input.hashType)) {
    throw new TicketDeploymentError("hashType is invalid.");
  }
  if (typeof input.label !== "string" || input.label.trim() === "") {
    throw new TicketDeploymentError("label is required.");
  }
  if (!Number.isInteger(input.depIndex) || input.depIndex < 0) {
    throw new TicketDeploymentError("depIndex must be a non-negative integer.");
  }

  const codeHash = hex32(input.codeHash, "codeHash");
  const depTxHash = hex32(input.depTxHash, "depTxHash");
  const issuerLockHash = hex32(input.issuerLockHash, "issuerLockHash");

  let activatedAt: Date | null = null;
  if (input.activatedAt !== null) {
    activatedAt = new Date(input.activatedAt);
    if (Number.isNaN(activatedAt.getTime())) {
      throw new TicketDeploymentError("activatedAt must be an ISO timestamp.");
    }
  }
  if (input.status === "active") {
    if (!activatedAt) {
      throw new TicketDeploymentError("active deployments require activatedAt.");
    }
    if (!input.approvedBy || input.approvedBy.trim() === "") {
      throw new TicketDeploymentError("active deployments require approvedBy.");
    }
  }

  return db.transaction(async (tx) => {
    if (input.status === "active") {
      const [current] = await tx
        .select()
        .from(ticketScriptDeployments)
        .where(
          and(
            eq(ticketScriptDeployments.network, input.network),
            eq(ticketScriptDeployments.status, "active"),
          ),
        )
        .limit(1);

      if (
        current &&
        (Buffer.from(current.codeHash).toString("hex") !== codeHash.slice(2) ||
          current.hashType !== input.hashType)
      ) {
        throw new TicketDeploymentError(
          `An active deployment already exists for ${input.network}; retire it first.`,
        );
      }
    }

    const now = new Date();
    const [row] = await tx
      .insert(ticketScriptDeployments)
      .values({
        network: input.network,
        label: input.label.trim(),
        status: input.status,
        codeHash: bytes(codeHash),
        hashType: input.hashType,
        depTxHash: bytes(depTxHash),
        depIndex: input.depIndex,
        issuerLockHash: bytes(issuerLockHash),
        activatedAt: activatedAt ?? undefined,
        approvedBy: input.approvedBy?.trim() || null,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          ticketScriptDeployments.network,
          ticketScriptDeployments.codeHash,
          ticketScriptDeployments.hashType,
        ],
        set: {
          label: input.label.trim(),
          status: input.status,
          depTxHash: bytes(depTxHash),
          depIndex: input.depIndex,
          issuerLockHash: bytes(issuerLockHash),
          activatedAt: activatedAt ?? undefined,
          approvedBy: input.approvedBy?.trim() || null,
          updatedAt: now,
        },
      })
      .returning();

    if (!row) {
      throw new TicketDeploymentError("Deployment insert returned no row.");
    }
    return row;
  });
}

/** Load the active deployment a network uses for new issuance. */
export async function getActiveTicketDeployment(
  db: Database,
  network: TicketDeploymentNetwork,
): Promise<typeof ticketScriptDeployments.$inferSelect | null> {
  const [row] = await db
    .select()
    .from(ticketScriptDeployments)
    .where(
      and(
        eq(ticketScriptDeployments.network, network),
        eq(ticketScriptDeployments.status, "active"),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Decode the JSON shape accepted by the record-deployment CLI. */
export function parseTicketDeploymentInput(value: unknown): TicketDeploymentInput {
  if (typeof value !== "object" || value === null) {
    throw new TicketDeploymentError("Deployment record must be a JSON object.");
  }
  const record = value as Record<string, unknown>;
  const text = (field: string): string => {
    const fieldValue = record[field];
    if (typeof fieldValue !== "string") {
      throw new TicketDeploymentError(`${field} must be a string.`);
    }
    return fieldValue;
  };

  return {
    network: text("network") as TicketDeploymentNetwork,
    label: text("label"),
    status: text("status") as TicketDeploymentStatus,
    codeHash: text("codeHash"),
    hashType: text("hashType") as TicketDeploymentHashType,
    depTxHash: text("depTxHash"),
    depIndex: record.depIndex as number,
    issuerLockHash: text("issuerLockHash"),
    activatedAt:
      record.activatedAt === null
        ? null
        : typeof record.activatedAt === "string"
          ? record.activatedAt
          : (() => {
              throw new TicketDeploymentError(
                "activatedAt must be a string or null.",
              );
            })(),
    approvedBy:
      record.approvedBy === null
        ? null
        : typeof record.approvedBy === "string"
          ? record.approvedBy
          : (() => {
              throw new TicketDeploymentError(
                "approvedBy must be a string or null.",
              );
            })(),
  };
}
