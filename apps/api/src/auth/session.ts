// Wallet-based session authentication (ADR-0004).
//
// Flow:
//   POST /api/auth/challenge -> one-time nonce + canonical login message
//   wallet signs the message (JoyID / CCC)
//   POST /api/auth/verify    -> verifies signature, consumes nonce, issues an
//                               opaque bearer session (only SHA-256 stored)
// Organizer endpoints require the session wallet to be in organizer_wallets.

import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { ccc } from "@ckb-ccc/ccc";

import type { Database } from "../db/client.js";
import {
  authChallenges,
  authSessions,
  organizerWallets,
  users,
} from "../db/schema.js";

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const HEX32 = /^0x[0-9a-fA-F]{64}$/;

export type AuthSessionErrorCode =
  | "INVALID_AUTH_INPUT"
  | "ADDRESS_LOCK_HASH_MISMATCH"
  | "CHALLENGE_NOT_FOUND"
  | "CHALLENGE_EXPIRED"
  | "INVALID_SIGNATURE"
  | "UNAUTHORIZED";

const STATUS_BY_CODE: Record<AuthSessionErrorCode, number> = {
  INVALID_AUTH_INPUT: 400,
  ADDRESS_LOCK_HASH_MISMATCH: 400,
  CHALLENGE_NOT_FOUND: 401,
  CHALLENGE_EXPIRED: 401,
  INVALID_SIGNATURE: 401,
  UNAUTHORIZED: 401,
};

export class AuthSessionError extends Error {
  readonly statusCode: number;
  constructor(
    readonly code: AuthSessionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AuthSessionError";
    this.statusCode = STATUS_BY_CODE[code];
  }
}

export function isAuthSessionError(error: unknown): error is AuthSessionError {
  return error instanceof AuthSessionError;
}

export interface SignedMessage {
  signature: string;
  identity: string;
  signType: string;
}

export interface LoginChallenge {
  nonce: string;
  message: string;
  expiresAt: string;
}

export interface SessionUserView {
  id: string;
  address: string;
  lockHash: string;
  displayName: string | null;
  isOrganizer: boolean;
  organizerLabel: string | null;
}

export interface SessionResult {
  token: string;
  expiresAt: string;
  user: SessionUserView;
}

export function buildLoginMessage(input: {
  address: string;
  lockHash: string;
  nonce: string;
}): string {
  return [
    "Reune login v1",
    `address: ${input.address}`,
    `lock_hash: ${input.lockHash.toLowerCase()}`,
    `nonce: ${input.nonce}`,
  ].join("\n");
}

function assertLockHash(value: unknown): string {
  if (typeof value !== "string" || !HEX32.test(value)) {
    throw new AuthSessionError(
      "INVALID_AUTH_INPUT",
      "lockHash must be 32-byte hex.",
    );
  }
  return value.toLowerCase();
}

function assertAddress(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 200) {
    throw new AuthSessionError("INVALID_AUTH_INPUT", "address is required.");
  }
  return value.trim();
}

async function assertAddressMatchesLockHash(
  address: string,
  lockHash: string,
): Promise<void> {
  let derived: string;
  try {
    const client = new ccc.ClientPublicTestnet();
    const parsed = await ccc.Address.fromString(address, client);
    derived = parsed.script.hash().toLowerCase();
  } catch {
    throw new AuthSessionError("INVALID_AUTH_INPUT", "address is not a valid CKB testnet address.");
  }
  if (derived !== lockHash) {
    throw new AuthSessionError(
      "ADDRESS_LOCK_HASH_MISMATCH",
      "Address does not match the claimed lock hash.",
    );
  }
}

function hexBytes(hex: string): Uint8Array {
  return new Uint8Array(Buffer.from(hex.slice(2), "hex"));
}

function tokenHash(token: string): Uint8Array {
  return new Uint8Array(createHash("sha256").update(token).digest());
}

export async function createLoginChallenge(
  db: Database,
  input: { address: unknown; lockHash: unknown },
  now: Date = new Date(),
): Promise<LoginChallenge> {
  const address = assertAddress(input.address);
  const lockHash = assertLockHash(input.lockHash);
  await assertAddressMatchesLockHash(address, lockHash);

  const nonce = randomBytes(16).toString("hex");
  const expiresAt = new Date(now.getTime() + CHALLENGE_TTL_MS);
  await db.insert(authChallenges).values({
    nonce,
    address,
    lockHash: hexBytes(lockHash),
    expiresAt,
    createdAt: now,
  });

  return {
    nonce,
    message: buildLoginMessage({ address, lockHash, nonce }),
    expiresAt: expiresAt.toISOString(),
  };
}

export interface VerifyLoginInput {
  address: unknown;
  lockHash: unknown;
  nonce: unknown;
  signature: unknown;
}

function parseSignature(value: unknown): ccc.Signature {
  if (typeof value !== "object" || value === null) {
    throw new AuthSessionError("INVALID_AUTH_INPUT", "signature is required.");
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.signature !== "string" ||
    typeof record.identity !== "string" ||
    typeof record.signType !== "string" ||
    record.signature.length === 0 ||
    record.signature.length > 20_000
  ) {
    throw new AuthSessionError("INVALID_AUTH_INPUT", "signature is malformed.");
  }
  return new ccc.Signature(
    record.signature,
    record.identity,
    record.signType as ccc.SignerSignType,
  );
}

async function getOrCreateUser(
  tx: Database,
  address: string,
  lockHashBytes: Uint8Array,
  now: Date,
): Promise<typeof users.$inferSelect> {
  const [existing] = await tx
    .select()
    .from(users)
    .where(eq(users.primaryLockHash, lockHashBytes))
    .limit(1);
  if (existing) return existing;
  const [created] = await tx
    .insert(users)
    .values({
      primaryAddress: address,
      primaryLockHash: lockHashBytes,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning();
  if (created) return created;
  const [again] = await tx
    .select()
    .from(users)
    .where(eq(users.primaryLockHash, lockHashBytes))
    .limit(1);
  if (!again) throw new Error("Failed to create user for wallet session.");
  return again;
}

export async function verifyLogin(
  db: Database,
  input: VerifyLoginInput,
  now: Date = new Date(),
): Promise<SessionResult> {
  const address = assertAddress(input.address);
  const lockHash = assertLockHash(input.lockHash);
  if (typeof input.nonce !== "string" || !/^[0-9a-f]{32}$/.test(input.nonce)) {
    throw new AuthSessionError("INVALID_AUTH_INPUT", "nonce is malformed.");
  }
  const signature = parseSignature(input.signature);

  const [challenge] = await db
    .select()
    .from(authChallenges)
    .where(eq(authChallenges.nonce, input.nonce))
    .limit(1);
  if (!challenge) {
    throw new AuthSessionError("CHALLENGE_NOT_FOUND", "Login challenge was not found.");
  }
  if (challenge.usedAt) {
    throw new AuthSessionError("CHALLENGE_NOT_FOUND", "Login challenge was already used.");
  }
  if (challenge.expiresAt.getTime() <= now.getTime()) {
    throw new AuthSessionError("CHALLENGE_EXPIRED", "Login challenge has expired.");
  }
  if (
    challenge.address !== address ||
    `0x${Buffer.from(challenge.lockHash).toString("hex")}` !== lockHash
  ) {
    throw new AuthSessionError(
      "INVALID_AUTH_INPUT",
      "Login challenge does not belong to this wallet.",
    );
  }

  const message = buildLoginMessage({ address, lockHash, nonce: input.nonce });
  let valid = false;
  try {
    valid = await ccc.Signer.verifyMessage(message, signature);
  } catch {
    valid = false;
  }
  if (!valid) {
    throw new AuthSessionError("INVALID_SIGNATURE", "Wallet signature is invalid.");
  }
  await assertAddressMatchesLockHash(address, lockHash);

  const lockHashBytes = hexBytes(lockHash);
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);

  return db.transaction(async (tx) => {
    const [consumed] = await tx
      .update(authChallenges)
      .set({ usedAt: now })
      .where(and(eq(authChallenges.nonce, input.nonce as string), isNull(authChallenges.usedAt)))
      .returning({ nonce: authChallenges.nonce });
    if (!consumed) {
      throw new AuthSessionError("CHALLENGE_NOT_FOUND", "Login challenge was already used.");
    }

    const scoped = tx as unknown as Database;
    const user = await getOrCreateUser(scoped, address, lockHashBytes, now);
    await tx.insert(authSessions).values({
      userId: user.id,
      tokenHash: tokenHash(token),
      expiresAt,
      createdAt: now,
    });

    const [organizer] = await tx
      .select()
      .from(organizerWallets)
      .where(
        and(
          eq(organizerWallets.lockHash, lockHashBytes),
          eq(organizerWallets.active, true),
        ),
      )
      .limit(1);

    return {
      token,
      expiresAt: expiresAt.toISOString(),
      user: {
        id: user.id,
        address: user.primaryAddress,
        lockHash,
        displayName: user.displayName,
        isOrganizer: Boolean(organizer),
        organizerLabel: organizer?.label ?? null,
      },
    };
  });
}

export interface AuthenticatedSession {
  sessionId: string;
  user: SessionUserView;
  expiresAt: Date;
}

export async function authenticateSession(
  db: Database,
  authorization: string | undefined,
  now: Date = new Date(),
): Promise<AuthenticatedSession> {
  if (!authorization || !authorization.startsWith("Bearer ")) {
    throw new AuthSessionError("UNAUTHORIZED", "Missing bearer session token.");
  }
  const token = authorization.slice("Bearer ".length).trim();
  if (!/^[0-9a-f]{64}$/.test(token)) {
    throw new AuthSessionError("UNAUTHORIZED", "Invalid session token.");
  }
  const [session] = await db
    .select()
    .from(authSessions)
    .where(eq(authSessions.tokenHash, tokenHash(token)))
    .limit(1);
  if (
    !session ||
    session.revokedAt ||
    session.expiresAt.getTime() <= now.getTime()
  ) {
    throw new AuthSessionError("UNAUTHORIZED", "Session is invalid or expired.");
  }
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.id, session.userId))
    .limit(1);
  if (!user) {
    throw new AuthSessionError("UNAUTHORIZED", "Session user no longer exists.");
  }
  const [organizer] = await db
    .select()
    .from(organizerWallets)
    .where(
      and(
        eq(organizerWallets.lockHash, user.primaryLockHash),
        eq(organizerWallets.active, true),
      ),
    )
    .limit(1);
  const lockHash = `0x${Buffer.from(user.primaryLockHash).toString("hex")}`;
  return {
    sessionId: session.id,
    expiresAt: session.expiresAt,
    user: {
      id: user.id,
      address: user.primaryAddress,
      lockHash,
      displayName: user.displayName,
      isOrganizer: Boolean(organizer),
      organizerLabel: organizer?.label ?? null,
    },
  };
}

export async function revokeSession(
  db: Database,
  sessionId: string,
  now: Date = new Date(),
): Promise<void> {
  await db
    .update(authSessions)
    .set({ revokedAt: now })
    .where(eq(authSessions.id, sessionId));
}
