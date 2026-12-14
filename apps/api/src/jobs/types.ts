// Job queue types.
//
// Jobs are the only mechanism for moving work between the API and the
// merchant/issuer workers. A handler must be idempotent: the queue can retry a
// job after a crash, and two processes must never be able to claim the same row
// at once (claim uses `FOR UPDATE SKIP LOCKED`).

export const JOB_TYPES = [
  "EXPIRE_RESERVATION",
  "RECONCILE_PAYMENT",
  "ISSUE_TICKET",
  "CONFIRM_TICKET",
  "REFRESH_TENANT_TOKEN",
  "ALERT",
] as const;

export type JobType = (typeof JOB_TYPES)[number];

export const JOB_STATUSES = [
  "PENDING",
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
  "DEAD",
] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

export interface JobPayload {
  [key: string]: unknown;
}

export interface EnqueueJobInput {
  type: JobType;
  payload: JobPayload;
  /** When set, a second enqueue with the same key is a no-op. */
  dedupeKey?: string;
  runAt?: Date;
  maxAttempts?: number;
}

export interface ClaimedJob {
  id: string;
  type: JobType;
  payload: JobPayload;
  attempts: number;
  maxAttempts: number;
}

export type JobHandler = (job: ClaimedJob) => Promise<void>;
