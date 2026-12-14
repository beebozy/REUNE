// Order creation errors.
//
// These are business rejections, not infrastructure failures. Routes map them
// to stable HTTP responses; the caller never receives a raw database error.

export type OrderErrorCode =
  | "INVALID_ORDER_INPUT"
  | "ORDER_IDEMPOTENCY_CONFLICT"
  | "ORDER_ALREADY_ACTIVE"
  | "CHECKOUT_NONCE_REUSED"
  | "EVENT_NOT_AVAILABLE"
  | "TICKET_TYPE_NOT_AVAILABLE"
  | "TICKET_SOLD_OUT"
  | "ORDER_NOT_FOUND"
  | "ORDER_NOT_PAYABLE";

const STATUS_BY_CODE: Record<OrderErrorCode, number> = {
  INVALID_ORDER_INPUT: 400,
  ORDER_IDEMPOTENCY_CONFLICT: 409,
  ORDER_ALREADY_ACTIVE: 409,
  CHECKOUT_NONCE_REUSED: 409,
  EVENT_NOT_AVAILABLE: 409,
  TICKET_TYPE_NOT_AVAILABLE: 404,
  TICKET_SOLD_OUT: 409,
  ORDER_NOT_FOUND: 404,
  ORDER_NOT_PAYABLE: 409,
};

export class OrderError extends Error {
  readonly code: OrderErrorCode;
  readonly statusCode: number;

  constructor(code: OrderErrorCode, message: string) {
    super(message);
    this.name = "OrderError";
    this.code = code;
    this.statusCode = STATUS_BY_CODE[code];
  }
}

export function isOrderError(error: unknown): error is OrderError {
  return error instanceof OrderError;
}
