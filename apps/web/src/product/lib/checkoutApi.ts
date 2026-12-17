// Product UI client for the Reune checkout/payment API.
//
// The browser talks to the same-origin `/api` routes (Vite proxies them in
// dev). The API verifies the JoyID-signed checkout intent, resolves price and
// asset server-side, and talks to the merchant worker; the browser never sees
// merchant or LSP operator secrets.

import type { TicketRecord, TicketStatus } from "./types";

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/$/, "");

function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

export class CheckoutApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "CheckoutApiError";
    this.status = status;
    this.code = code;
  }
}

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(apiUrl(path), {
      ...init,
      headers: {
        "content-type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
  } catch (error) {
    throw new CheckoutApiError(
      0,
      "API_UNREACHABLE",
      `Could not reach the Reune API: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }

  if (!response.ok) {
    const record = (body ?? {}) as Record<string, unknown>;
    const code =
      typeof record.error === "string"
        ? record.error
        : typeof record.code === "string"
          ? record.code
          : `HTTP_${response.status}`;
    const message =
      typeof record.message === "string"
        ? record.message
        : typeof record.error === "string"
          ? record.error
          : `Request failed with HTTP ${response.status}.`;
    throw new CheckoutApiError(response.status, code, message);
  }

  return body as T;
}

// ---------------------------------------------------------------------------
// Signed checkout intent
// ---------------------------------------------------------------------------

export interface SignedIntentUser {
  address: string;
  lockHash: string;
}

export interface CheckoutIntentPayload {
  v: 1;
  network: "testnet";
  eventId: string;
  ticketTypeId: string;
  assetId: string;
  quantity: 1;
  recipientAddress: string;
  recipientLockHash: string;
  nonce: string;
  expiresAt: string;
}

export interface SignedIntentSignature {
  signature: string;
  identity: string;
  signType: string;
}

export interface SignedCheckoutRequest {
  user: SignedIntentUser;
  intent: CheckoutIntentPayload;
  signature: SignedIntentSignature;
}

/** Must match `apps/api/src/auth/signed-intent.ts` key order exactly. */
export function canonicalIntent(intent: CheckoutIntentPayload): string {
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

export function randomNonce(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `0x${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

// ---------------------------------------------------------------------------
// API payloads
// ---------------------------------------------------------------------------

export interface BackendAsset {
  id: string;
  network: string;
  kind: string;
  symbol: string;
  decimals: number;
}

export interface BackendOrder {
  id: string;
  status: string;
  eventId: string;
  ticketTypeId: string;
  assetId: string;
  quantity: number;
  unitPriceUnits: string;
  totalUnits: string;
  paymentHash: string | null;
  invoice: string | null;
  createdAt: string;
}

export interface BackendInvoice {
  orderId: string;
  paymentHash: string;
  invoice: string;
  amountUnits: string;
  currency: string;
  expiresAt: string;
  reused: boolean;
  orderStatus: string;
}

export interface BackendSettlement {
  invoiceStatus: "Open" | "Received" | "Paid" | "Expired" | "Cancelled";
  orderStatus: string;
  changed: boolean;
  ticketId: string | null;
  late: boolean;
  unfulfilled: boolean;
}

export interface BackendTicket {
  id: string;
  orderId: string;
  eventId: string;
  ticketTypeId: string;
  status: string;
  ticketUid: string;
  recipientAddress: string;
  issuanceTxHash: string | null;
  issuedAt: string | null;
  createdAt: string;
}

export interface BackendOrderView {
  order: BackendOrder;
  payment: {
    paymentHash: string;
    invoice: string;
    status: string;
    amountUnits: string;
    currency: string;
  } | null;
  ticket: BackendTicket | null;
}

export async function getCkbAssetId(): Promise<string> {
  const data = await apiRequest<{ assets?: BackendAsset[] }>(
    "/api/assets?network=testnet",
  );
  const ckb = data.assets?.find((asset) => asset.kind === "CKB");
  if (!ckb) {
    throw new CheckoutApiError(
      0,
      "CKB_ASSET_UNAVAILABLE",
      "The backend has no active CKB asset on testnet.",
    );
  }
  return ckb.id;
}

export async function createBackendOrder(
  signed: SignedCheckoutRequest,
  idempotencyKey: string,
): Promise<{ order: BackendOrder; reused: boolean }> {
  return apiRequest("/api/orders", {
    method: "POST",
    body: JSON.stringify({ ...signed, idempotencyKey }),
  });
}

export async function createBackendInvoice(
  orderId: string,
  signed: SignedCheckoutRequest,
): Promise<BackendInvoice> {
  return apiRequest(`/api/orders/${encodeURIComponent(orderId)}/invoice`, {
    method: "POST",
    body: JSON.stringify(signed),
  });
}

export async function getBackendTicket(
  ticketId: string,
): Promise<{ ticket: BackendTicket }> {
  return apiRequest(`/api/tickets/${encodeURIComponent(ticketId)}`);
}

export async function getBackendOrder(orderId: string): Promise<BackendOrderView> {
  return apiRequest(`/api/orders/${encodeURIComponent(orderId)}`);
}

export async function refreshBackendPayment(
  paymentHash: string,
): Promise<BackendSettlement> {
  return apiRequest(`/api/payments/${encodeURIComponent(paymentHash)}/refresh`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export interface BackendEventPrice {
  assetId: string;
  network: string;
  kind: string;
  symbol: string;
  decimals: number;
  unitAmount: string;
}

export interface BackendEventTicketType {
  id: string;
  name: string;
  description: string;
  capacity: number;
  reserved: number;
  sold: number;
  remaining: number;
  status: string;
  perks?: string[];
  price: BackendEventPrice | null;
}

export interface BackendEvent {
  id: string;
  slug: string;
  title: string;
  description: string;
  summary?: string;
  category?: string;
  venue: string;
  city?: string;
  country?: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  status: string;
  coverUrl: string | null;
  accent?: string;
  organizer: { id: string; name: string; address: string };
  ticketTypes: BackendEventTicketType[];
}

export async function getBackendEvents(): Promise<{ events: BackendEvent[] }> {
  return apiRequest("/api/events");
}

export interface BackendOrganizerEvent extends BackendEvent {
  stats: { paidOrders: number; ticketsIssued: number; checkedIn: number };
}

export interface AuthChallenge {
  nonce: string;
  message: string;
  expiresAt: string;
}

export interface AuthSessionUser {
  id: string;
  address: string;
  lockHash: string;
  displayName: string | null;
  isOrganizer: boolean;
  organizerLabel: string | null;
}

export interface AuthSession {
  token: string;
  expiresAt: string;
  user: AuthSessionUser;
}

export async function createAuthChallenge(
  address: string,
  lockHash: string,
): Promise<AuthChallenge> {
  return apiRequest("/api/auth/challenge", {
    method: "POST",
    body: JSON.stringify({ address, lockHash }),
  });
}

export async function verifyAuth(input: {
  address: string;
  lockHash: string;
  nonce: string;
  signature: { signature: string; identity: string; signType: string };
}): Promise<AuthSession> {
  return apiRequest("/api/auth/verify", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function getAuthMe(
  token: string,
): Promise<{ user: AuthSessionUser; expiresAt: string }> {
  return apiRequest("/api/auth/me", {
    headers: { authorization: `Bearer ${token}` },
  });
}

export async function logoutAuth(token: string): Promise<{ ok: boolean }> {
  return apiRequest("/api/auth/logout", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({}),
  });
}

export async function getOrganizerEvents(
  token: string,
): Promise<{ events: BackendOrganizerEvent[] }> {
  return apiRequest("/api/organizer/events", {
    headers: { authorization: `Bearer ${token}` },
  });
}

export interface OrganizerEventPayload {
  title: string;
  description: string;
  summary: string;
  category: string;
  venue: string;
  city: string;
  country: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  coverUrl: string | null;
  accent: string;
  status: string;
  ticketTypes: Array<{
    id?: string;
    name: string;
    description: string;
    priceCkb: number;
    capacity: number;
    perks: string[];
  }>;
}

export async function createOrganizerEventApi(
  token: string,
  payload: OrganizerEventPayload,
): Promise<{ event: BackendOrganizerEvent }> {
  return apiRequest("/api/organizer/events", {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
}

export async function updateOrganizerEventApi(
  token: string,
  eventId: string,
  payload: Partial<OrganizerEventPayload>,
): Promise<{ event: BackendOrganizerEvent }> {
  return apiRequest(`/api/organizer/events/${encodeURIComponent(eventId)}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
}

export interface BackendTicketVerification {
  verified: boolean;
  ticketId: string;
  ticketStatus: string;
  code: string | null;
  message: string | null;
  network: string | null;
  confirmations: number | null;
  minConfirmations: number;
  txHash: string | null;
  outpoint: { txHash: string; index: number } | null;
  checkedAt: string;
}

export async function getBackendTicketVerification(
  ticketId: string,
): Promise<BackendTicketVerification> {
  return apiRequest(
    `/api/tickets/${encodeURIComponent(ticketId)}/verification`,
  );
}

export interface BackendTicketQr {
  ticketId: string;
  token: string;
  expiresAt: string;
}

export async function getBackendTicketQr(ticketId: string): Promise<BackendTicketQr> {
  return apiRequest(`/api/tickets/${encodeURIComponent(ticketId)}/qr`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export interface BackendCheckIn {
  ok: boolean;
  ticketId: string;
  eventId: string;
  checkedInAt: string;
  ticket?: BackendTicket;
}

export async function checkInBackendTicket(
  ticketId: string,
  staffToken: string,
): Promise<BackendCheckIn> {
  return apiRequest(
    `/api/tickets/${encodeURIComponent(ticketId)}/check-in`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${staffToken}` },
      body: JSON.stringify({}),
    },
  );
}

export async function checkInBackendQr(
  token: string,
  staffToken: string,
): Promise<BackendCheckIn> {
  return apiRequest("/api/check-in", {
    method: "POST",
    headers: { authorization: `Bearer ${staffToken}` },
    body: JSON.stringify({ token }),
  });
}

// ---------------------------------------------------------------------------
// Mapping backend tickets into the product wallet shape
// ---------------------------------------------------------------------------

export function ticketStatusFromBackend(status: string): TicketStatus {
  if (status === "ISSUED") return "VALID";
  if (status === "CHECKED_IN") return "CHECKED_IN";
  if (status === "CANCELLED") return "VOID";
  return "ISSUING";
}

export function mapBackendTicket(input: {
  ticket: BackendTicket;
  productEventId: string;
  productTicketTypeId: string;
  holderName: string;
  holderEmail: string;
  walletAddress: string;
  pricePaidCkb: number;
}): TicketRecord {
  const { ticket } = input;
  const shortUid = ticket.ticketUid
    ? ticket.ticketUid.replace(/^0x/, "").slice(0, 18).toUpperCase()
    : ticket.id.replace(/-/g, "").slice(0, 18).toUpperCase();
  return {
    id: ticket.id,
    code: `REUNE-${shortUid}`,
    orderId: ticket.orderId,
    eventId: input.productEventId,
    ticketTypeId: input.productTicketTypeId,
    holderName: input.holderName,
    holderEmail: input.holderEmail,
    status: ticketStatusFromBackend(ticket.status),
    purchasedAt: ticket.createdAt ?? new Date().toISOString(),
    walletAddress: input.walletAddress,
    pricePaidCkb: input.pricePaidCkb,
  };
}
