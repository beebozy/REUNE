// Normalized merchant-worker boundary types.
//
// The API never talks to the Fiber node directly. Everything here is the small
// internal HTTP contract exposed by `apps/merchant`.

import type { NetworkCurrency, UdtTypeScript } from "../assets/types.js";

export const MERCHANT_INVOICE_STATUSES = [
  "Open",
  "Received",
  "Paid",
  "Expired",
  "Cancelled",
] as const;

export type MerchantInvoiceStatus =
  (typeof MERCHANT_INVOICE_STATUSES)[number];

export interface MerchantInvoiceTerms {
  invoice: string;
  paymentHash: string;
  amountUnits: bigint;
  currency: NetworkCurrency;
  udtTypeScript: UdtTypeScript | null;
  expiresAt: Date;
}

export interface MerchantInvoiceState extends MerchantInvoiceTerms {
  status: MerchantInvoiceStatus;
}

export interface MerchantNodeHealth {
  ok: boolean;
  rpcUrl: string;
  version: string | null;
  chainHash: string | null;
  syncedToGraph: boolean | null;
  channelReady: boolean;
  readyChannelCount: number;
  remoteBalance: bigint;
  totalRemoteBalance: bigint;
  error?: string;
}

export interface MerchantWorkerHealth {
  ok: boolean;
  database: boolean;
  node: MerchantNodeHealth;
  invoiceDefaults: {
    expirySeconds: number;
    finalExpiryDeltaMs: number;
  };
  udtEnabled: boolean;
}

export interface CreateMerchantInvoiceInput {
  orderId: string;
  amountUnits: bigint;
  currency: NetworkCurrency;
  udtTypeScript: UdtTypeScript | null;
  description?: string;
}

export interface MerchantClientPort {
  health(): Promise<MerchantWorkerHealth>;
  createInvoice(
    input: CreateMerchantInvoiceInput,
  ): Promise<{ terms: MerchantInvoiceTerms; reused: boolean }>;
  getInvoice(paymentHash: string): Promise<MerchantInvoiceState>;
  cancelInvoice(paymentHash: string): Promise<MerchantInvoiceStatus>;
}
