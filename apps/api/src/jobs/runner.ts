// Single-process job runner.
//
// The runner never overlaps its own ticks. Multi-process safety comes from the
// queue's `FOR UPDATE SKIP LOCKED` claim, not from this loop.

import type { Database } from "../db/client.js";
import {
  claimNextJob,
  completeJob,
  failJob,
  reapStaleJobs,
} from "./repository.js";
import type { JobHandler, JobType } from "./types.js";

export interface JobRunnerOptions {
  db: Database;
  workerId: string;
  handlers: Partial<Record<JobType, JobHandler>>;
  pollIntervalMs?: number;
  leaseSeconds?: number;
  /** Clock injection for tests. */
  now?: () => Date;
  log?: {
    info: (obj: unknown, message?: string) => void;
    error: (obj: unknown, message?: string) => void;
  };
}

export class JobRunner {
  private readonly db: Database;
  private readonly workerId: string;
  private readonly handlers: Partial<Record<JobType, JobHandler>>;
  private readonly pollIntervalMs: number;
  private readonly leaseSeconds: number;
  private readonly now: () => Date;
  private readonly log: JobRunnerOptions["log"];

  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = true;

  constructor(options: JobRunnerOptions) {
    this.db = options.db;
    this.workerId = options.workerId;
    this.handlers = options.handlers;
    this.pollIntervalMs = options.pollIntervalMs ?? 1000;
    this.leaseSeconds = options.leaseSeconds ?? 60;
    this.now = options.now ?? (() => new Date());
    this.log = options.log;
  }

  /** Process at most `max` jobs. Returns the number of jobs attempted. */
  async tick(max = 10): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let processed = 0;

    try {
      const types = Object.keys(this.handlers) as JobType[];
      for (let i = 0; i < max; i += 1) {
        const job = await claimNextJob(this.db, {
          workerId: this.workerId,
          types,
          now: this.now(),
        });
        if (!job) break;

        processed += 1;
        const handler = this.handlers[job.type];
        if (!handler) {
          // Defensive: the claim only selects configured types.
          await failJob(this.db, job.id, {
            error: `No handler registered for job type ${job.type}.`,
            now: this.now(),
          });
          continue;
        }

        try {
          await handler(job);
          await completeJob(this.db, job.id, this.now());
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          this.log?.error(
            { err: error, jobId: job.id, type: job.type },
            "job failed",
          );
          await failJob(this.db, job.id, { error: message, now: this.now() });
        }
      }

      const reaped = await reapStaleJobs(this.db, {
        leaseSeconds: this.leaseSeconds,
        now: this.now(),
      });
      if (reaped.requeued > 0 || reaped.dead > 0) {
        this.log?.info(reaped, "reaped stale jobs");
      }
    } finally {
      this.running = false;
    }

    return processed;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    const loop = async () => {
      if (this.stopped) return;
      try {
        await this.tick();
      } catch (error) {
        this.log?.error({ err: error }, "job runner tick failed");
      }
      if (!this.stopped) {
        this.timer = setTimeout(loop, this.pollIntervalMs);
      }
    };
    void loop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    // Let an in-flight tick finish rather than abandoning a running job.
    while (this.running) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}
