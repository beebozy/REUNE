// Issuer worker.
//
// This is the only process allowed to hold the CKB issuer key. It:
//   - loads the ACTIVE ticket-script deployment for the configured network,
//   - verifies the signing key matches the pinned issuer lock hash,
//   - claims ISSUE_TICKET jobs and mints exactly one ticket per paid order.
//
// Broadcast is gated by `ISSUER_ENABLE_BROADCAST=true` so an operator must opt
// in explicitly to signing and spending CKB. Keep the key in the process
// environment (never in the repo, database, browser, LSP, or merchant node).

import { existsSync } from "node:fs";
import { and, eq, inArray } from "drizzle-orm";
import { ccc } from "@ckb-ccc/ccc";

import {
  closeDatabase,
  createDatabase,
  databaseUrlFromEnv,
} from "../db/client.js";
import { getActiveTicketDeployment } from "../db/deployments.js";
import {
  orders,
  ticketIssuanceAttempts,
  tickets,
} from "../db/schema.js";
import { claimNextJob, completeJob, failJob } from "../jobs/repository.js";
import { issueTicket } from "./service.js";

// Load apps/api/.env when run from the package directory.
if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

const DATABASE_URL = databaseUrlFromEnv();
if (!DATABASE_URL) throw new Error("DATABASE_URL is required");

const NETWORK = (process.env.CKB_NETWORK?.trim() || "testnet") as
  | "devnet"
  | "testnet";
if (NETWORK !== "testnet") {
  throw new Error(
    `Issuer worker currently supports testnet only (got ${NETWORK}).`,
  );
}
const CKB_RPC_URL = process.env.CKB_RPC_URL?.trim();
const ISSUER_PRIVATE_KEY = process.env.ISSUER_PRIVATE_KEY?.trim();
const ENABLE_BROADCAST = process.env.ISSUER_ENABLE_BROADCAST?.trim() === "true";

if (!ISSUER_PRIVATE_KEY) {
  throw new Error(
    "ISSUER_PRIVATE_KEY is required. Set it in the process environment; never commit it.",
  );
}
if (!ENABLE_BROADCAST) {
  throw new Error(
    "ISSUER_ENABLE_BROADCAST=true is required to sign and broadcast issuance transactions.",
  );
}

const db = createDatabase(DATABASE_URL);

const client = CKB_RPC_URL
  ? new ccc.ClientPublicTestnet({ url: CKB_RPC_URL })
  : new ccc.ClientPublicTestnet();
const signer = new ccc.SignerCkbPrivateKey(client, ISSUER_PRIVATE_KEY);

const deployment = await getActiveTicketDeployment(db.db, NETWORK);
if (!deployment) {
  throw new Error(
    `No active ticket_script_deployments row for ${NETWORK}. Record one first.`,
  );
}
const activeDeployment = deployment;

const issuerAddress = await signer.getAddressObjSecp256k1();
const issuerLockHash = issuerAddress.script.hash().toLowerCase();
const pinnedIssuer = `0x${Buffer.from(activeDeployment.issuerLockHash).toString("hex")}`;
if (issuerLockHash !== pinnedIssuer) {
  throw new Error(
    `Issuer key does not match the pinned deployment issuer (${issuerLockHash} != ${pinnedIssuer}).`,
  );
}

let stopped = false;

async function handleIssueTicket(job: {
  id: string;
  payload: unknown;
}): Promise<void> {
  const payload = job.payload as Record<string, unknown>;
  const ticketId = typeof payload.ticketId === "string" ? payload.ticketId : null;
  const orderId = typeof payload.orderId === "string" ? payload.orderId : null;
  if (!ticketId || !orderId) {
    throw new Error("ISSUE_TICKET payload is missing ticketId/orderId.");
  }

  await issueTicket({
    db: db.db,
    client,
    signer,
    deployment: activeDeployment,
    ticketId,
    orderId,
  });
}

async function markDeadIfNoLiveAttempt(ticketId: string): Promise<void> {
  const [live] = await db.db
    .select({ id: ticketIssuanceAttempts.id })
    .from(ticketIssuanceAttempts)
    .where(
      and(
        eq(ticketIssuanceAttempts.ticketId, ticketId),
        inArray(ticketIssuanceAttempts.status, ["BUILT", "SIGNED", "SUBMITTED"]),
      ),
    )
    .limit(1);
  if (live) return;

  const now = new Date();
  const [ticket] = await db.db
    .select({ orderId: tickets.orderId })
    .from(tickets)
    .where(eq(tickets.id, ticketId))
    .limit(1);
  await db.db
    .update(tickets)
    .set({ status: "ISSUANCE_FAILED", updatedAt: now })
    .where(eq(tickets.id, ticketId));
  if (ticket) {
    await db.db
      .update(orders)
      .set({ status: "ISSUANCE_FAILED", updatedAt: now })
      .where(eq(orders.id, ticket.orderId));
  }
}

async function loop(): Promise<void> {
  while (!stopped) {
    const job = await claimNextJob(db.db, {
      workerId: `issuer-${process.pid}`,
      types: ["ISSUE_TICKET"],
    });
    if (!job) {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      continue;
    }

    try {
      await handleIssueTicket(job);
      await completeJob(db.db, job.id);
    } catch (error) {
      console.error("issue job failed", job.id, error);
      const state = await failJob(db.db, job.id, {
        error: error instanceof Error ? error.message : String(error),
      });
      if (state === "DEAD") {
        const payload = job.payload as Record<string, unknown>;
        if (typeof payload.ticketId === "string") {
          await markDeadIfNoLiveAttempt(payload.ticketId);
        }
      }
    }
  }
}

process.on("SIGINT", async () => {
  stopped = true;
  await closeDatabase(db);
  process.exit(0);
});
process.on("SIGTERM", async () => {
  stopped = true;
  await closeDatabase(db);
  process.exit(0);
});

console.log(
  `Reune issuer worker started on ${NETWORK} ` +
    `(deployment ${activeDeployment.label}, issuer ${issuerLockHash}).`,
);
await loop();
