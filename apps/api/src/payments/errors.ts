// Payment/invoice orchestration errors.
//
// Asset mismatches stay `AssetError`; these cover order/payment lifecycle
// rejections that are not asset errors.

export type PaymentErrorCode =
  | "INVALID_PAYMENT_INPUT"
  | "PAYMENT_NOT_FOUND"
  | "PAYMENT_TERMINAL"
  | "PAYMENT_MISMATCH"
  | "PAYMENT_NOT_PAYABLE";

const STATUS_BY_CODE: Record<PaymentErrorCode, number> = {
  INVALID_PAYMENT_INPUT: 400,
  PAYMENT_NOT_FOUND: 404,
  PAYMENT_TERMINAL: 409,
  PAYMENT_MISMATCH: 409,
  PAYMENT_NOT_PAYABLE: 409,
};

export class PaymentError extends Error {
  readonly code: PaymentErrorCode;
  readonly statusCode: number;

  constructor(code: PaymentErrorCode, message: string) {
    super(message);
    this.name = "PaymentError";
    this.code = code;
    this.statusCode = STATUS_BY_CODE[code];
  }
}

export function isPaymentError(error: unknown): error is PaymentError {
  return error instanceof PaymentError;
}
