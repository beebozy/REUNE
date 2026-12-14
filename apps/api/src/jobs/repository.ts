// PostgreSQL-backed job queue.
//
// Claiming uses `SELECT ... FOR UPDATE SKIP LOCKED` so multiple workers can run
// concurrently without handing the same job to two processes. A crashed worker
// leaves a RUNNING row; `reapStaleJobs` returns it to the queue (or marks it DEAD
// when its attempt budget is exhausted).

import { and, asc, eq, inArray, lt, lte, sql } from "drizzle-orm";

import type { Database } from "../db/client.js";
import { jobs } from "../db/schema.js";
import type { ClaimedJob, EnqueueJobInput, JobPayload, JobType } from "./types.js";

type JobRow = typeof jobs.$inferSelect;

export interface EnqueueJobResult {
  id: string;
  /** False when an existing deduplicated job satisfied the request. */
  inserted: boolean;
}

export async function enqueueJob(
  db: Database,
  input: EnqueueJobInput,
): Promise<EnqueueJobResult> {
  const [inserted] = await db
    .insert(jobs)
    .values({
      type: input.type,
      payload: input.payload,
      dedupeKey: input.dedupeKey ?? null,
      runAt: input.runAt ?? new Date(),
      maxAttempts: input.maxAttempts ?? 5,
    })
    .onConflictDoNothing({ target: jobs.dedupeKey })
    .returning({ id: jobs.id });

  if (inserted) return { id: inserted.id, inserted: true };

  if (!input.dedupeKey) {
    throw new Error("Job insert did not return a row without a dedupe key.");
  }

  const [existing] = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(eq(jobs.dedupeKey, input.dedupeKey))
    .limit(1);

  if (!existing) {
    throw new Error("Deduplicated job disappeared while enqueueing.");
  }
  return { id: existing.id, inserted: false };
}

export interface ClaimNextJobInput {
  workerId: string;
  types: readonly JobType[];
  now?: Date;
}

/**
 * Atomically claim one runnable job. Returns null when nothing is available.
 * The caller must always call `completeJob` or `failJob`.
 */
export async function claimNextJob(
  db: Database,
  { workerId, types, now = new Date() }: ClaimNextJobInput,
): Promise<ClaimedJob | null> {
  if (types.length === 0) return null;

  return db.transaction(async (tx) => {
    const [candidate] = await tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          eq(jobs.status, "PENDING"),
          inArray(jobs.type, types as JobType[]),
          lte(jobs.runAt, now),
        ),
      )
      .orderBy(asc(jobs.runAt), asc(jobs.createdAt))
      .limit(1)
      .for("update", { skipLocked: true });

    if (!candidate) return null;

    const [claimed] = await tx
      .update(jobs)
      .set({
        status: "RUNNING",
        attempts: sql`${jobs.attempts} + 1`,
        lockedBy: workerId,
        lockedAt: now,
        updatedAt: now,
      })
      .where(eq(jobs.id, candidate.id))
      .returning({
        id: jobs.id,
        type: jobs.type,
        payload: jobs.payload,
        attempts: jobs.attempts,
        maxAttempts: jobs.maxAttempts,
      });

    if (!claimed) {
      throw new Error("Claimed job disappeared inside its transaction.");
    }

    return {
      id: claimed.id,
      type: claimed.type as JobType,
      payload: claimed.payload,
      attempts: claimed.attempts,
      maxAttempts: claimed.maxAttempts,
    };
  });
}

export async function completeJob(
  db: Database,
  jobId: string,
  now = new Date(),
): Promise<void> {
  await db
    .update(jobs)
    .set({
      status: "SUCCEEDED",
      lockedBy: null,
      lockedAt: null,
      lastError: null,
      updatedAt: now,
    })
    .where(eq(jobs.id, jobId));
}

/** Exponential backoff in seconds: 2, 10, 30, 60, 300 (cap). */
export function retryDelaySeconds(attempts: number): number {
  if (attempts <= 1) return 2;
  if (attempts === 2) return 10;
  if (attempts === 3) return 30;
  if (attempts === 4) return 60;
  return 300;
}

export interface FailJobOptions {
  error: string;
  now?: Date;
  retryDelay?: (attempts: number) => number;
}

export async function failJob(
  db: Database,
  jobId: string,
  { error, now = new Date(), retryDelay = retryDelaySeconds }: FailJobOptions,
): Promise<"PENDING" | "DEAD"> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        attempts: jobs.attempts,
        maxAttempts: jobs.maxAttempts,
      })
      .from(jobs)
      .where(eq(jobs.id, jobId))
      .for("update")
      .limit(1);

    if (!row) {
      throw new Error(`Job ${jobId} does not exist.`);
    }

    if (row.attempts >= row.maxAttempts) {
      await tx
        .update(jobs)
        .set({
          status: "DEAD",
          lockedBy: null,
          lockedAt: null,
          lastError: error.slice(0, 4000),
          updatedAt: now,
        })
        .where(eq(jobs.id, jobId));
      return "DEAD" as const;
    }

    const runAt = new Date(now.getTime() + retryDelay(row.attempts) * 1000);
    await tx
      .update(jobs)
      .set({
        status: "PENDING",
        runAt,
        lockedBy: null,
        lockedAt: null,
        lastError: error.slice(0, 4000),
        updatedAt: now,
      })
      .where(eq(jobs.id, jobId));
    return "PENDING" as const;
  });
}

export interface ReapStaleJobsInput {
  leaseSeconds: number;
  now?: Date;
}

/**
 * Return RUNNING jobs whose worker lease expired to the queue. Jobs that have
 * already used their attempt budget become DEAD instead of retrying forever.
 */
export async function reapStaleJobs(
  db: Database,
  { leaseSeconds, now = new Date() }: ReapStaleJobsInput,
): Promise<{ requeued: number; dead: number }> {
  const cutoff = new Date(now.getTime() - leaseSeconds * 1000);

  return db.transaction(async (tx) => {
    const stale = await tx
      .select({
        id: jobs.id,
        attempts: jobs.attempts,
        maxAttempts: jobs.maxAttempts,
      })
      .from(jobs)
      .where(and(eq(jobs.status, "RUNNING"), lt(jobs.lockedAt, cutoff)))
      .for("update", { skipLocked: true });

    let requeued = 0;
    let dead = 0;
    for (const row of stale) {
      if (row.attempts >= row.maxAttempts) {
        await tx
          .update(jobs)
          .set({
            status: "DEAD",
            lockedBy: null,
            lockedAt: null,
            lastError: "Worker lease expired after the final attempt.",
            updatedAt: now,
          })
          .where(eq(jobs.id, row.id));
        dead += 1;
      } else {
        await tx
          .update(jobs)
          .set({
            status: "PENDING",
            lockedBy: null,
            lockedAt: null,
            lastError: "Worker lease expired.",
            updatedAt: now,
          })
          .where(eq(jobs.id, row.id));
        requeued += 1;
      }
    }

    return { requeued, dead };
  });
}

export async function getJob(
  db: Database,
  jobId: string,
): Promise<JobRow | null> {
  const [row] = await db
    .select()
    .from(jobs)
    .where(eq(jobs.id, jobId))
    .limit(1);
  return row ?? null;
}

export function jobPayloadString(
  payload: JobPayload,
  key: string,
): string | null {
  const value = payload[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}
