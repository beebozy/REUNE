// Ticket payload and type-argument codecs.
//
// The on-chain ticket type script deliberately does not parse the data payload.
// The backend is responsible for decoding it, binding it to an issuance record,
// and rejecting anything that does not match the ledger.
//
// Data layout (121 bytes, fixed-size fields concatenated):
//
//   version          u8          [0, 1)
//   event_id         [u8; 32]    [1, 33)
//   ticket_type_id   [u8; 16]    [33, 49)
//   ticket_uid       [u8; 32]    [49, 81)
//   issued_at        u64 LE      [81, 89)
//   metadata_hash    [u8; 32]    [89, 121)

import { blake2b } from "@noble/hashes/blake2b";

export const TICKET_DATA_LEN = 121;
export const TICKET_DATA_VERSION = 1;
export const TICKET_ARGS_LEN = 96;

const EVENT_ID_OFFSET = 1;
const TICKET_TYPE_ID_OFFSET = 33;
const TICKET_UID_OFFSET = 49;
const ISSUED_AT_OFFSET = 81;
const METADATA_HASH_OFFSET = 89;

// CKB's blake2b personalization. Keep this identical to ckb-hash so values can
// be cross-checked against `ckb-cli util blake2b` and the contract.
const CKB_HASH_PERSONALIZATION = new TextEncoder().encode("ckb-default-hash");

export type TicketCodecErrorCode =
  | "INVALID_HEX"
  | "INVALID_DATA_LENGTH"
  | "UNSUPPORTED_DATA_VERSION"
  | "INVALID_ARGS_LENGTH";

export class TicketCodecError extends Error {
  constructor(
    readonly code: TicketCodecErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "TicketCodecError";
  }
}

export interface TicketData {
  version: number;
  eventId: string;
  ticketTypeId: string;
  ticketUid: string;
  issuedAt: bigint;
  metadataHash: string;
}

export interface TicketArgs {
  typeId: string;
  recipientLockHash: string;
  issuerLockHash: string;
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = "0x";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

export function hexToBytes(hex: string): Uint8Array {
  const body = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (body.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(body)) {
    throw new TicketCodecError("INVALID_HEX", "expected an even-length hex string");
  }
  const bytes = new Uint8Array(body.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(body.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let i = 0; i < left.length; i += 1) {
    difference |= left[i] ^ right[i];
  }
  return difference === 0;
}

/** CKB-compatible blake2b-256. */
export function ckbBlake2b256(bytes: Uint8Array): Uint8Array {
  return blake2b(bytes, {
    dkLen: 32,
    personalization: CKB_HASH_PERSONALIZATION,
  });
}

/**
 * Hash canonical metadata JSON. Callers must canonicalize first (sorted keys,
 * UTF-8, no insignificant whitespace) so the hash is reproducible.
 */
export function metadataHashFromCanonicalJson(canonicalJson: string): string {
  return bytesToHex(ckbBlake2b256(new TextEncoder().encode(canonicalJson)));
}

export function parseTicketData(bytes: Uint8Array): TicketData {
  if (bytes.length !== TICKET_DATA_LEN) {
    throw new TicketCodecError(
      "INVALID_DATA_LENGTH",
      `ticket data must be ${TICKET_DATA_LEN} bytes, got ${bytes.length}`,
    );
  }

  const version = bytes[0];
  if (version !== TICKET_DATA_VERSION) {
    throw new TicketCodecError(
      "UNSUPPORTED_DATA_VERSION",
      `unsupported ticket data version ${version}`,
    );
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    version,
    eventId: bytesToHex(bytes.subarray(EVENT_ID_OFFSET, TICKET_TYPE_ID_OFFSET)),
    ticketTypeId: bytesToHex(
      bytes.subarray(TICKET_TYPE_ID_OFFSET, TICKET_UID_OFFSET),
    ),
    ticketUid: bytesToHex(bytes.subarray(TICKET_UID_OFFSET, ISSUED_AT_OFFSET)),
    issuedAt: view.getBigUint64(ISSUED_AT_OFFSET, true),
    metadataHash: bytesToHex(
      bytes.subarray(METADATA_HASH_OFFSET, TICKET_DATA_LEN),
    ),
  };
}

export function encodeTicketData(data: TicketData): Uint8Array {
  if (data.version !== TICKET_DATA_VERSION) {
    throw new TicketCodecError(
      "UNSUPPORTED_DATA_VERSION",
      `unsupported ticket data version ${data.version}`,
    );
  }

  const eventId = fixedBytes(data.eventId, 32, "event id");
  const ticketTypeId = fixedBytes(data.ticketTypeId, 16, "ticket type id");
  const ticketUid = fixedBytes(data.ticketUid, 32, "ticket uid");
  const metadataHash = fixedBytes(data.metadataHash, 32, "metadata hash");

  const bytes = new Uint8Array(TICKET_DATA_LEN);
  bytes[0] = data.version;
  bytes.set(eventId, EVENT_ID_OFFSET);
  bytes.set(ticketTypeId, TICKET_TYPE_ID_OFFSET);
  bytes.set(ticketUid, TICKET_UID_OFFSET);
  new DataView(bytes.buffer).setBigUint64(ISSUED_AT_OFFSET, data.issuedAt, true);
  bytes.set(metadataHash, METADATA_HASH_OFFSET);
  return bytes;
}

export function parseTicketArgs(bytes: Uint8Array): TicketArgs {
  if (bytes.length !== TICKET_ARGS_LEN) {
    throw new TicketCodecError(
      "INVALID_ARGS_LENGTH",
      `ticket args must be ${TICKET_ARGS_LEN} bytes, got ${bytes.length}`,
    );
  }
  return {
    typeId: bytesToHex(bytes.subarray(0, 32)),
    recipientLockHash: bytesToHex(bytes.subarray(32, 64)),
    issuerLockHash: bytesToHex(bytes.subarray(64, 96)),
  };
}

export function encodeTicketArgs(args: TicketArgs): Uint8Array {
  const bytes = new Uint8Array(TICKET_ARGS_LEN);
  bytes.set(fixedBytes(args.typeId, 32, "type id"), 0);
  bytes.set(fixedBytes(args.recipientLockHash, 32, "recipient lock hash"), 32);
  bytes.set(fixedBytes(args.issuerLockHash, 32, "issuer lock hash"), 64);
  return bytes;
}

function fixedBytes(hex: string, length: number, label: string): Uint8Array {
  const bytes = hexToBytes(hex);
  if (bytes.length !== length) {
    throw new TicketCodecError(
      "INVALID_HEX",
      `${label} must be ${length} bytes, got ${bytes.length}`,
    );
  }
  return bytes;
}
