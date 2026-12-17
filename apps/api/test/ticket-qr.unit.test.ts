// Unit tests for static server-signed QR check-in tokens.

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createQrToken,
  QrTokenError,
  QR_TOKEN_PREFIX,
  verifyQrToken,
} from "../src/ticket/qr.js";

const SECRET = "test-secret-at-least-16-chars";
const TICKET_UID = `0x${"aa".repeat(32)}`;
const EVENT_ID = "11111111-1111-4111-8111-111111111111";
const ORDER_ID = "22222222-2222-4222-8222-222222222222";
const NOW = 1_800_000_000;

function makeToken(expiresAt = NOW + 3600): string {
  return createQrToken({
    ticketUid: TICKET_UID,
    eventId: EVENT_ID,
    orderId: ORDER_ID,
    expiresAt,
    secret: SECRET,
    nonce: "0123456789abcdef",
  });
}

describe("QR check-in tokens", () => {
  test("creates and verifies a signed token with the documented payload", () => {
    const token = makeToken();
    assert.ok(token.startsWith(`${QR_TOKEN_PREFIX}.`));
    const payload = verifyQrToken(token, { secret: SECRET, nowSeconds: NOW });
    assert.deepEqual(payload, {
      v: 1,
      ticket_uid: TICKET_UID,
      event_id: EVENT_ID,
      order_id: ORDER_ID,
      expires_at: NOW + 3600,
      nonce: "0123456789abcdef",
    });
  });

  test("rejects a tampered payload or signature", () => {
    const token = makeToken();
    const parts = token.split(".");
    assert.equal(parts.length, 4);
    const tamperedPayload = `${parts[0]}.${parts[1]}.${parts[2]}.${"A".repeat(
      parts[3].length,
    )}`;
    assert.throws(
      () => verifyQrToken(tamperedPayload, { secret: SECRET, nowSeconds: NOW }),
      (error: unknown) =>
        error instanceof QrTokenError && error.code === "INVALID_SIGNATURE",
    );

    const reencoded = Buffer.from(
      JSON.stringify({
        v: 1,
        ticket_uid: TICKET_UID,
        event_id: EVENT_ID,
        order_id: ORDER_ID,
        expires_at: NOW + 9999,
        nonce: "0123456789abcdef",
      }),
    ).toString("base64url");
    const tamperedPayload2 = `${parts[0]}.${parts[1]}.${reencoded}.${parts[3]}`;
    assert.throws(
      () => verifyQrToken(tamperedPayload2, { secret: SECRET, nowSeconds: NOW }),
      (error: unknown) =>
        error instanceof QrTokenError && error.code === "INVALID_SIGNATURE",
    );
  });

  test("rejects tokens signed with a different secret", () => {
    const token = makeToken();
    assert.throws(
      () =>
        verifyQrToken(token, {
          secret: "another-secret-at-least-16-chars",
          nowSeconds: NOW,
        }),
      (error: unknown) =>
        error instanceof QrTokenError && error.code === "INVALID_SIGNATURE",
    );
  });

  test("rejects expired tokens", () => {
    const token = makeToken(NOW - 1);
    assert.throws(
      () => verifyQrToken(token, { secret: SECRET, nowSeconds: NOW }),
      (error: unknown) =>
        error instanceof QrTokenError && error.code === "TOKEN_EXPIRED",
    );
  });

  test("rejects malformed tokens and short secrets", () => {
    assert.throws(
      () => verifyQrToken("not-a-token", { secret: SECRET, nowSeconds: NOW }),
      (error: unknown) =>
        error instanceof QrTokenError && error.code === "INVALID_TOKEN",
    );
    assert.throws(
      () =>
        createQrToken({
          ticketUid: TICKET_UID,
          eventId: EVENT_ID,
          orderId: ORDER_ID,
          expiresAt: NOW + 3600,
          secret: "short",
        }),
      (error: unknown) =>
        error instanceof QrTokenError && error.code === "INVALID_TOKEN",
    );
  });
});
