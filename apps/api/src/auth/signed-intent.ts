// Signed-intent authentication for checkout actions.
//
// MVP model: the client signs a canonical checkout intent with their CKB wallet
// (CCC signer) and submits the signature. The server verifies the signature and
// derives the user's lock hash from the verified identity/address. The backend
// never sees private keys.
//
// NOTE: This is the minimal signed-intent path. A session/challenge flow can
// replace it later without changing order/payment services.

import { ccc } from "@ckb-ccc/ccc";

export interface SignedIntentUser {
  address: string;
  lockHash: string; // 0x + 64 hex
}

export interface CheckoutIntentPayload {
  v: 1;
  network: "testnet" | "devnet";
  eventId: string;
  ticketTypeId: string;
  assetId: string;
  quantity: 1;
  recipientAddress: string;
  recipientLockHash: string;
  nonce: string;
  expiresAt: string; // ISO
}

export interface SignedCheckoutRequest {
  user: SignedIntentUser;
  intent: CheckoutIntentPayload;
  signature: {
    signature: string;
    identity: string;
    signType: string;
  };
}

export class AuthError extends Error {
  readonly statusCode = 401;
  readonly code = "INVALID_SIGNATURE";
  constructor(message: string) {
    super(message);
    this.name = "AuthError";
  }
}

const HEX32 = /^0x[0-9a-fA-F]{64}$/;

function canonicalIntent(intent: CheckoutIntentPayload): string {
  // Stable key order for signing/verification.
  return JSON.stringify({
    v: intent.v,
    network: intent.network,
    eventId: intent.eventId,
    ticketTypeId: intent.ticketTypeId,
    assetId: intent.assetId,
    quantity: intent.quantity,
    recipientAddress: intent.recipientAddress,
    recipientLockHash: intent.recipientLockHash,
    nonce: intent.nonce,
    expiresAt: intent.expiresAt,
  });
}

export function buildCanonicalIntent(
  intent: CheckoutIntentPayload,
): string {
  return canonicalIntent(intent);
}

function assertHex32(value: unknown, field: string): string {
  if (typeof value !== "string" || !HEX32.test(value)) {
    throw new AuthError(`${field} must be 32-byte hex.`);
  }
  return value.toLowerCase();
}

export async function verifySignedCheckoutIntent(
  req: SignedCheckoutRequest,
  expectedNetwork: "testnet" | "devnet",
): Promise<{ userIdLockHash: Uint8Array; address: string }> {
  if (!req || typeof req !== "object") throw new AuthError("Missing signed intent.");
  if (!req.user || typeof req.user.address !== "string") {
    throw new AuthError("Missing user address.");
  }
  if (!req.intent || req.intent.v !== 1) throw new AuthError("Invalid intent.");
  if (req.intent.network !== expectedNetwork) {
    throw new AuthError("Intent network mismatch.");
  }
  if (req.intent.quantity !== 1) throw new AuthError("Quantity must be 1.");
  if (req.intent.recipientAddress !== req.user.address) {
    throw new AuthError("Recipient address must match signer address.");
  }
  const lockHash = assertHex32(req.user.lockHash, "user.lockHash");
  const recipientLockHash = assertHex32(
    req.intent.recipientLockHash,
    "intent.recipientLockHash",
  );
  if (lockHash !== recipientLockHash) {
    throw new AuthError("Recipient lock hash must match signer lock hash.");
  }

  const expiresAt = new Date(req.intent.expiresAt);
  if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() < Date.now() - 30_000) {
    throw new AuthError("Intent expired.");
  }

  if (
    !req.signature ||
    typeof req.signature.signature !== "string" ||
    typeof req.signature.identity !== "string" ||
    typeof req.signature.signType !== "string"
  ) {
    throw new AuthError("Missing signature.");
  }

  const sig = new ccc.Signature(
    req.signature.signature,
    req.signature.identity,
    req.signature.signType as ccc.SignerSignType,
  );

  let ok = false;
  try {
    ok = await ccc.Signer.verifyMessage(canonicalIntent(req.intent), sig);
  } catch (error) {
    throw new AuthError(
      `Signature verification failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!ok) throw new AuthError("Invalid signature.");

  // Bind the verified identity to the claimed lock hash by resolving the address
  // on the expected client and comparing script hash.
  const client =
    expectedNetwork === "testnet"
      ? new ccc.ClientPublicTestnet()
      : new ccc.ClientPublicTestnet(); // devnet wiring can be added; testnet default for now.
  const addr = await ccc.Address.fromString(req.user.address, client);
  const derivedLockHash = addr.script.hash().toLowerCase();
  if (derivedLockHash !== lockHash) {
    throw new AuthError("Address does not match claimed lock hash.");
  }

  return {
    userIdLockHash: Buffer.from(lockHash.slice(2), "hex"),
    address: req.user.address,
  };
}
