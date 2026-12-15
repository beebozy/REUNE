// Reune product domain types (web demo layer).
//
// The UI is written against these types. A future API adapter can map the
// backend's event/ticket/order records into this shape without touching pages.

export type Role = "attendee" | "creator";

export type EventStatus = "DRAFT" | "PUBLISHED" | "CANCELLED" | "ENDED";

export type TicketStatus = "ISSUING" | "VALID" | "CHECKED_IN" | "VOID";

export type OrderStatus = "PENDING" | "PAID" | "ISSUED";

export type Accent = "lime" | "coral" | "ink";

export interface Organizer {
  id: string;
  name: string;
  handle: string;
  avatarUrl: string;
  verified: boolean;
}

export interface TicketType {
  id: string;
  name: string;
  description: string;
  /** Price in whole CKB. 0 means a free ticket. */
  priceCkb: number;
  capacity: number;
  sold: number;
  perks: string[];
}

export interface EventItem {
  id: string;
  slug: string;
  title: string;
  summary: string;
  description: string;
  category: string;
  venue: string;
  city: string;
  country: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  coverUrl: string;
  accent: Accent;
  organizer: Organizer;
  organizerId: string;
  status: EventStatus;
  ticketTypes: TicketType[];
  createdAt: string;
}

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  handle: string;
  role: Role;
  walletAddress?: string;
  createdAt: string;
}

export interface TicketRecord {
  id: string;
  /** Opaque admission token embedded in the QR code. */
  code: string;
  orderId: string;
  eventId: string;
  ticketTypeId: string;
  holderName: string;
  holderEmail: string;
  status: TicketStatus;
  purchasedAt: string;
  checkedInAt?: string;
  walletAddress: string;
  pricePaidCkb: number;
}

export interface OrderRecord {
  id: string;
  eventId: string;
  ticketTypeId: string;
  quantity: number;
  unitPriceCkb: number;
  /** Service fee is currently zero; shown so pricing is transparent. */
  serviceFeeCkb: number;
  totalCkb: number;
  holderName: string;
  holderEmail: string;
  status: OrderStatus;
  createdAt: string;
  walletAddress?: string;
  paymentHash?: string;
  invoice?: string;
  ticketIds: string[];
  /** True when this order is fulfilled through the live API/Fiber flow. */
  live?: boolean;
  /** UUID of the corresponding order in the Reune backend. */
  backendOrderId?: string;
}

export interface NewEventInput {
  title: string;
  summary: string;
  description: string;
  category: string;
  venue: string;
  city: string;
  country: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  coverUrl: string;
  accent: Accent;
  status: EventStatus;
  ticketTypes: Array<{
    id?: string;
    name: string;
    description: string;
    priceCkb: number;
    capacity: number;
    perks: string[];
  }>;
}

export interface CheckInResult {
  result: "valid" | "already" | "invalid";
  ticket?: TicketRecord;
  event?: EventItem;
}
