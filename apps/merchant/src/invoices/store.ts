// Durable, idempotent invoice creation records.
//
// An order may be retried by the API after a timeout or crash. The worker must
// return the original invoice instead of creating a second payable invoice. We
// write a CREATING record before calling the node, then CAS it to READY with the
// invoice terms. A CREATING record older than `staleAfterMs` may be retried; the
// abandoned invoice (if the node did create one) can only expire unpaid.

import { createHash } from "node:crypto";

import type { FiberCurrency, InvoiceTerms, UdtTypeScript } from "../fiber/types.js";
import type { RecordStore } from "../store/records.js";

export const INVOICE_SCOPE = "reune.merchant.invoice";
const STALE_CREATING_MS = 2 * 60 * 1000;

export type InvoiceRecordStatus = "CREATING" | "READY" | "FAILED";

export interface StoredInvoiceTerms {
  invoice: string;
  paymentHash: string;
  amountUnits: string;
  currency: FiberCurrency;
  udtTypeScript: UdtTypeScript | null;
  expiresAt: string;
}

export interface StoredInvoiceRecord {
  status: InvoiceRecordStatus;
  requestHash: string;
  requestedAt: string;
  terms?: StoredInvoiceTerms;
  error?: string;
}

export class InvoiceStoreError extends Error {
  readonly code: "INVOICE_IN_PROGRESS" | "INVOICE_REQUEST_CONFLICT";

  constructor(
    code: "INVOICE_IN_PROGRESS" | "INVOICE_REQUEST_CONFLICT",
    message: string,
  ) {
    super(message);
    this.name = "InvoiceStoreError";
    this.code = code;
  }
}

export interface InvoiceRequestIdentity {
  amountUnits: bigint;
  currency: FiberCurrency;
  udtTypeScript: UdtTypeScript | null;
}

export function invoiceRequestHash(
  identity: InvoiceRequestIdentity,
): string {
  const canonical = JSON.stringify({
    amountUnits: identity.amountUnits.toString(),
    currency: identity.currency,
    udtTypeScript: identity.udtTypeScript
      ? {
          codeHash: identity.udtTypeScript.codeHash.toLowerCase(),
          hashType: identity.udtTypeScript.hashType,
          args: identity.udtTypeScript.args.toLowerCase(),
        }
      : null,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

export function serializeTerms(terms: InvoiceTerms): StoredInvoiceTerms {
  return {
    invoice: terms.invoice,
    paymentHash: terms.paymentHash,
    amountUnits: terms.amountUnits.toString(),
    currency: terms.currency,
    udtTypeScript: terms.udtTypeScript,
    expiresAt: terms.expiresAt.toISOString(),
  };
}

export function deserializeTerms(terms: StoredInvoiceTerms): InvoiceTerms {
  return {
    invoice: terms.invoice,
    paymentHash: terms.paymentHash,
    amountUnits: BigInt(terms.amountUnits),
    currency: terms.currency,
    udtTypeScript: terms.udtTypeScript,
    expiresAt: new Date(terms.expiresAt),
  };
}

export type BeginInvoiceResult =
  | { kind: "create"; version: bigint }
  | { kind: "existing"; terms: InvoiceTerms };

export interface InvoiceStoreOptions {
  staleAfterMs?: number;
  now?: () => Date;
}

export class InvoiceStore {
  private readonly staleAfterMs: number;
  private readonly now: () => Date;

  constructor(
    private readonly records: RecordStore,
    options: InvoiceStoreOptions = {},
  ) {
    this.staleAfterMs = options.staleAfterMs ?? STALE_CREATING_MS;
    this.now = options.now ?? (() => new Date());
  }

  async begin(
    orderId: string,
    requestHash: string,
  ): Promise<BeginInvoiceResult> {
    const now = this.now();
    const fresh: StoredInvoiceRecord = {
      status: "CREATING",
      requestHash,
      requestedAt: now.toISOString(),
    };

    if (await this.records.create(INVOICE_SCOPE, orderId, fresh)) {
      return { kind: "create", version: 0n };
    }

    const existing = await this.records.get<StoredInvoiceRecord>(
      INVOICE_SCOPE,
      orderId,
    );
    if (!existing) {
      throw new Error("Invoice record disappeared after a conflicting insert.");
    }

    if (existing.value.requestHash !== requestHash) {
      throw new InvoiceStoreError(
        "INVOICE_REQUEST_CONFLICT",
        "An invoice already exists for this order with different terms.",
      );
    }

    if (existing.value.status === "READY" && existing.value.terms) {
      return {
        kind: "existing",
        terms: deserializeTerms(existing.value.terms),
      };
    }

    const ageMs = now.getTime() - existing.updatedAt.getTime();
    if (
      existing.value.status === "CREATING" &&
      ageMs < this.staleAfterMs
    ) {
      throw new InvoiceStoreError(
        "INVOICE_IN_PROGRESS",
        "Invoice creation is already in progress for this order.",
      );
    }

    // FAILED and stale CREATING records may be retried with the same terms.
    const replaced = await this.records.compareAndSet(
      INVOICE_SCOPE,
      orderId,
      existing.version,
      fresh,
    );
    if (!replaced) {
      throw new InvoiceStoreError(
        "INVOICE_IN_PROGRESS",
        "Another worker took over invoice creation for this order.",
      );
    }
    return { kind: "create", version: existing.version + 1n };
  }

  async complete(
    orderId: string,
    version: bigint,
    terms: InvoiceTerms,
  ): Promise<void> {
    // The record must still be the CREATING row written by `begin`. If it was
    // replaced concurrently, do not overwrite the newer attempt.
    const current = await this.records.get<StoredInvoiceRecord>(
      INVOICE_SCOPE,
      orderId,
    );
    if (
      !current ||
      current.version !== version ||
      current.value.status !== "CREATING"
    ) {
      throw new InvoiceStoreError(
        "INVOICE_IN_PROGRESS",
        "Invoice record changed while the node call was in flight.",
      );
    }

    const record: StoredInvoiceRecord = {
      ...current.value,
      status: "READY",
      terms: serializeTerms(terms),
    };

    const updated = await this.records.compareAndSet(
      INVOICE_SCOPE,
      orderId,
      version,
      record,
    );
    if (!updated) {
      throw new InvoiceStoreError(
        "INVOICE_IN_PROGRESS",
        "Invoice record changed while the node call was in flight.",
      );
    }
  }

  async fail(
    orderId: string,
    version: bigint,
    error: string,
  ): Promise<void> {
    const current = await this.records.get<StoredInvoiceRecord>(
      INVOICE_SCOPE,
      orderId,
    );
    if (!current || current.version !== version) return;
    const record: StoredInvoiceRecord = {
      ...current.value,
      status: "FAILED",
      error: error.slice(0, 1000),
    };
    await this.records.compareAndSet(
      INVOICE_SCOPE,
      orderId,
      version,
      record,
    );
  }

  async listReady(): Promise<
    Array<{ orderId: string; terms: InvoiceTerms }>
  > {
    const records = await this.records.list<StoredInvoiceRecord>(INVOICE_SCOPE);
    const ready: Array<{ orderId: string; terms: InvoiceTerms }> = [];
    for (const record of records) {
      if (record.value.status !== "READY" || !record.value.terms) continue;
      ready.push({
        orderId: record.key,
        terms: deserializeTerms(record.value.terms),
      });
    }
    return ready;
  }
}
