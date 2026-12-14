// Local-first persistence for the product demo.
//
// Everything the demo creates lives in one versioned localStorage key. A real
// deployment replaces this module with server-backed repositories.

import type { EventItem, OrderRecord, SessionUser, TicketRecord } from "./types";

const STORAGE_KEY = "reune.product.v1";
const VERSION = 1;

export interface PersistedState {
  version: number;
  user: SessionUser | null;
  events: EventItem[];
  tickets: TicketRecord[];
  orders: OrderRecord[];
}

export function loadPersisted(): PersistedState | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    if (parsed.version !== VERSION) return null;
    return {
      version: VERSION,
      user: parsed.user ?? null,
      events: Array.isArray(parsed.events) ? parsed.events : [],
      tickets: Array.isArray(parsed.tickets) ? parsed.tickets : [],
      orders: Array.isArray(parsed.orders) ? parsed.orders : [],
    };
  } catch {
    return null;
  }
}

export function savePersisted(state: Omit<PersistedState, "version">): void {
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ version: VERSION, ...state }),
    );
  } catch {
    // Storage can be unavailable (private mode, quota). The demo still works
    // for the current session; it simply will not survive a reload.
  }
}

export function clearPersisted(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore.
  }
}
