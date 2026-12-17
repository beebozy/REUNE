// Static server-signed QR check-in tokens (ADR-0008).
//
// Token format: `reuneqr.v1.<base64url(payload)>.<base64url(hmac-sha256)>`
// Payload contains no PII: ticket_uid, event_id, order_id, expires_at, nonce.
// The signature is HMAC-SHA-256 over the first two token segments.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const QR_TOKEN_PREFIX = "reuneqr.v1";
const MAX_TOKEN_LENGTH = 2048;

export interface QrTokenPayload {
  v: 1;
  ticket_uid: string;
  event_id: string;
  order_id: string;
  expires_at: number;
  nonce: string;
}

export type QrTokenErrorCode =
  | "INVALID_TOKEN"
  | "INVALID_PAYLOAD"
  | "INVALID_SIGNATURE"
  | "TOKEN_EXPIRED";

export class QrTokenError extends Error {
  constructor(
    readonly code: QrTokenErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "QrTokenError";
  }
}

function signingKey(secret: string): Buffer {
  if (!secret || secret.length < 16) {
    throw new QrTokenError(
      "INVALID_TOKEN",
      "QR signing secret must be at least 16 characters.",
    );
  }
  // Domain-separated key so the raw application secret is not used directly.
  return createHmac("sha256", secret).update("reune-qr-token-v1").digest();
}

function sign(signingInput: string, secret: string): string {
  return createHmac("sha256", signingKey(secret))
    .update(signingInput)
    .digest("base64url");
}

export interface CreateQrTokenInput {
  ticketUid: string;
  eventId: string;
  orderId: string;
  expiresAt: number;
  secret: string;
  nonce?: string;
}

export function createQrToken(input: CreateQrTokenInput): string {
  if (
    !/^0x[0-9a-f]{64}$/.test(input.ticketUid) ||
    !/^[0-9a-f-]{36}$/i.test(input.eventId) ||
    !/^[0-9a-f-]{36}$/i.test(input.orderId) ||
    !Number.isInteger(input.expiresAt) ||
    input.expiresAt <= 0
  ) {
    throw new QrTokenError("INVALID_PAYLOAD", "QR token payload is invalid.");
  }
  const payload: QrTokenPayload = {
    v: 1,
    ticket_uid: input.ticketUid.toLowerCase(),
    event_id: input.eventId.toLowerCase(),
    order_id: input.orderId.toLowerCase(),
    expires_at: input.expiresAt,
    nonce: (input.nonce ?? randomBytes(16).toString("hex")).toLowerCase(),
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const signingInput = `${QR_TOKEN_PREFIX}.${encoded}`;
  return `${signingInput}.${sign(signingInput, input.secret)}`;
}

export interface VerifyQrTokenOptions {
  secret: string;
  nowSeconds?: number;
}

export function verifyQrToken(
  token: string,
  options: VerifyQrTokenOptions,
): QrTokenPayload {
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
    throw new QrTokenError("INVALID_TOKEN", "QR token is malformed.");
  }
  const parts = token.split(".");
  if (parts.length !== 4 || `${parts[0]}.${parts[1]}` !== QR_TOKEN_PREFIX) {
    throw new QrTokenError("INVALID_TOKEN", "QR token has an unsupported format.");
  }
  const encoded = parts[2];
  const providedSignature = parts[3];
  if (!encoded || !providedSignature) {
    throw new QrTokenError("INVALID_TOKEN", "QR token is incomplete.");
  }

  const expectedSignature = sign(`${parts[0]}.${parts[1]}.${encoded}`, options.secret);
  const provided = Buffer.from(providedSignature);
  const expected = Buffer.from(expectedSignature);
  if (
    provided.length !== expected.length ||
    !timingSafeEqual(provided, expected)
  ) {
    throw new QrTokenError("INVALID_SIGNATURE", "QR token signature is invalid.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    throw new QrTokenError("INVALID_PAYLOAD", "QR token payload is not valid JSON.");
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new QrTokenError("INVALID_PAYLOAD", "QR token payload is invalid.");
  }
  const payload = parsed as Partial<QrTokenPayload>;
  if (
    payload.v !== 1 ||
    typeof payload.ticket_uid !== "string" ||
    !/^0x[0-9a-f]{64}$/.test(payload.ticket_uid) ||
    typeof payload.event_id !== "string" ||
    typeof payload.order_id !== "string" ||
    typeof payload.expires_at !== "number" ||
    !Number.isInteger(payload.expires_at) ||
    typeof payload.nonce !== "string" ||
    !/^[0-9a-f]{8,128}$/.test(payload.nonce)
  ) {
    throw new QrTokenError("INVALID_PAYLOAD", "QR token payload fields are invalid.");
  }

  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (payload.expires_at <= now) {
    throw new QrTokenError("TOKEN_EXPIRED", "QR token has expired.");
  }
  return payload as QrTokenPayload;
}
