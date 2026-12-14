// Merchant Fiber node boundary types.
//
// These mirror the node RPC payloads verified against fnn v0.11.0-rc1. The
// worker is the only process allowed to talk to the merchant node; the API sees
// only the normalized terms below.

export type FiberNetwork = "testnet" | "devnet";
export type FiberCurrency = "Fibt" | "Fibd";
export type HashType = "data" | "data1" | "data2" | "type";

export interface UdtTypeScript {
  codeHash: string;
  hashType: HashType;
  args: string;
}

export interface CreateInvoiceInput {
  amountUnits: bigint;
  expirySeconds: number;
  finalExpiryDeltaMs: number;
  description?: string;
  udtTypeScript?: UdtTypeScript | null;
}

export interface InvoiceTerms {
  invoice: string;
  paymentHash: string;
  amountUnits: bigint;
  currency: FiberCurrency;
  udtTypeScript: UdtTypeScript | null;
  expiresAt: Date;
}

export const INVOICE_STATUSES = [
  "Open",
  "Received",
  "Paid",
  "Expired",
  "Cancelled",
] as const;

export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export interface InvoiceState extends InvoiceTerms {
  status: InvoiceStatus;
}

export interface MerchantHealth {
  ok: boolean;
  rpcUrl: string;
  nodeVersion: string | null;
  chainHash: string | null;
  syncedToGraph: boolean | null;
  channelReady: boolean;
  readyChannelCount: number;
  /** Largest `remote_balance` among ready channels, in shannons. */
  remoteBalance: bigint;
  /** Sum of `remote_balance` across ready channels, in shannons. */
  totalRemoteBalance: bigint;
  error?: string;
}

/** The narrow port the worker exposes to the rest of Reune. */
export interface MerchantFiberPort {
  health(): Promise<MerchantHealth>;
  createInvoice(input: CreateInvoiceInput): Promise<InvoiceTerms>;
  getInvoice(paymentHash: string): Promise<InvoiceState>;
  cancelInvoice(paymentHash: string): Promise<InvoiceStatus>;
}
