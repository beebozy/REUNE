// Lightweight in-memory fixed-window rate limiting for public API routes.
//
// This is abuse mitigation for a single-instance testnet deployment, not a
// distributed quota service. Use one process or accept per-instance limits.

export interface RateLimitRule {
  prefix: string;
  limit: number;
  windowMs: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

export class FixedWindowRateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(private readonly maxBuckets = 10_000) {}

  consume(key: string, rule: RateLimitRule, now = Date.now()): RateLimitDecision {
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      if (this.buckets.size >= this.maxBuckets) {
        this.prune(now);
      }
      bucket = { count: 0, resetAt: now + rule.windowMs };
      this.buckets.set(key, bucket);
    }

    if (bucket.count >= rule.limit) {
      return {
        allowed: false,
        limit: rule.limit,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
      };
    }

    bucket.count += 1;
    return {
      allowed: true,
      limit: rule.limit,
      remaining: Math.max(0, rule.limit - bucket.count),
      retryAfterSeconds: 0,
    };
  }

  private prune(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
    if (this.buckets.size >= this.maxBuckets) {
      // Still full of live windows: drop the oldest window deterministically.
      const first = this.buckets.keys().next().value;
      if (first !== undefined) this.buckets.delete(first);
    }
  }
}

export const DEFAULT_RATE_LIMIT_RULES: RateLimitRule[] = [
  { prefix: "/api/tenants/register", limit: 10, windowMs: 60_000 },
  { prefix: "/api/auth", limit: 60, windowMs: 60_000 },
  { prefix: "/api/events", limit: 120, windowMs: 60_000 },
  { prefix: "/api/organizer", limit: 120, windowMs: 60_000 },
  { prefix: "/api/orders", limit: 60, windowMs: 60_000 },
  { prefix: "/api/payments", limit: 120, windowMs: 60_000 },
  { prefix: "/api/check-in", limit: 120, windowMs: 60_000 },
  { prefix: "/api/tickets", limit: 240, windowMs: 60_000 },
  // The Fiber SDK polls list_channels/signing status every ~1.5s while a
  // channel opens/closes; keep enough headroom to avoid self-inflicted 429s.
  { prefix: "/api/lsp", limit: 600, windowMs: 60_000 },
];

export function matchRateLimitRule(
  path: string,
  rules: RateLimitRule[] = DEFAULT_RATE_LIMIT_RULES,
): RateLimitRule | null {
  for (const rule of rules) {
    if (path === rule.prefix || path.startsWith(`${rule.prefix}/`)) {
      return rule;
    }
  }
  return null;
}

/**
 * Resolve the client key for rate limiting. Vercel / reverse proxies set
 * x-forwarded-for; fall back to the socket address. The left-most address is
 * the best available client identity for the demo deployment.
 */
export function clientKey(request: {
  ip?: string;
  headers: Record<string, string | string[] | undefined>;
}): string {
  const forwarded = request.headers["x-forwarded-for"];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  if (typeof raw === "string" && raw.trim().length > 0) {
    return raw.split(",")[0]!.trim();
  }
  return request.ip ?? "unknown";
}
