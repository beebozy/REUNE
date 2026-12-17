// Unit tests for the in-memory public route rate limiter.

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  clientKey,
  FixedWindowRateLimiter,
  matchRateLimitRule,
  type RateLimitRule,
} from "../src/http/rate-limit.js";

const RULE: RateLimitRule = { prefix: "/api/orders", limit: 2, windowMs: 10_000 };

describe("public API rate limiter", () => {
  test("allows up to the limit then blocks until the window resets", () => {
    const limiter = new FixedWindowRateLimiter();
    const start = 1_000_000;
    assert.equal(limiter.consume("orders:1.2.3.4", RULE, start).allowed, true);
    assert.equal(limiter.consume("orders:1.2.3.4", RULE, start + 100).allowed, true);
    const blocked = limiter.consume("orders:1.2.3.4", RULE, start + 200);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.remaining, 0);
    assert.equal(blocked.retryAfterSeconds, 10);

    const reset = limiter.consume("orders:1.2.3.4", RULE, start + 10_000);
    assert.equal(reset.allowed, true);
  });

  test("tracks client keys independently", () => {
    const limiter = new FixedWindowRateLimiter();
    const start = 1_000_000;
    limiter.consume("orders:1.1.1.1", RULE, start);
    limiter.consume("orders:1.1.1.1", RULE, start);
    assert.equal(limiter.consume("orders:1.1.1.1", RULE, start).allowed, false);
    assert.equal(limiter.consume("orders:2.2.2.2", RULE, start).allowed, true);
  });

  test("matches the most specific route prefix only", () => {
    const orders = matchRateLimitRule("/api/orders");
    assert.equal(orders?.prefix, "/api/orders");
    assert.equal(matchRateLimitRule("/api/orders/123/invoice")?.prefix, "/api/orders");
    assert.equal(matchRateLimitRule("/api/payments/0xabc/refresh")?.prefix, "/api/payments");
    assert.equal(matchRateLimitRule("/api/check-in")?.prefix, "/api/check-in");
    assert.equal(matchRateLimitRule("/api/health"), null);
    assert.equal(matchRateLimitRule("/api/orders-fake"), null);
  });

  test("resolves the client key from x-forwarded-for, then socket IP", () => {
    assert.equal(
      clientKey({
        ip: "127.0.0.1",
        headers: { "x-forwarded-for": "203.0.113.5, 10.0.0.1" },
      }),
      "203.0.113.5",
    );
    assert.equal(
      clientKey({ ip: "127.0.0.1", headers: {} }),
      "127.0.0.1",
    );
  });
});
