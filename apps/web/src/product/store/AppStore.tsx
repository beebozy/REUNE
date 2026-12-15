import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import {
  clamp,
  hashString,
  randomToken,
  slugify,
  uid,
} from "../lib/format";
import { avatars } from "../lib/images";
import {
  buildDemoAttendeeTickets,
  buildDemoCreatorTickets,
  buildSeedEvents,
  DEMO_ATTENDEE,
  DEMO_CREATOR,
} from "../lib/seed";
import { loadPersisted, savePersisted } from "../lib/storage";
import type {
  CheckInResult,
  EventItem,
  EventStatus,
  NewEventInput,
  OrderRecord,
  Role,
  SessionUser,
  TicketRecord,
  TicketType,
} from "../lib/types";

interface AppState {
  user: SessionUser | null;
  events: EventItem[];
  tickets: TicketRecord[];
  orders: OrderRecord[];
}

export interface CreateOrderInput {
  eventId: string;
  ticketTypeId: string;
  quantity: number;
  holderName: string;
  holderEmail: string;
  walletAddress?: string;
  live?: boolean;
}

interface AppStoreValue extends AppState {
  myEvents: EventItem[];
  myTickets: TicketRecord[];
  signUp: (input: { name: string; email: string; role: Role }) => SessionUser;
  loginDemo: (role: Role) => SessionUser;
  login: (email: string, role: Role) => SessionUser;
  logout: () => void;
  connectWallet: () => string;
  createEvent: (input: NewEventInput) => EventItem;
  updateEvent: (id: string, input: NewEventInput) => EventItem | null;
  setEventStatus: (id: string, status: EventStatus) => void;
  createOrder: (input: CreateOrderInput) => OrderRecord;
  settleOrder: (orderId: string) => { order: OrderRecord; tickets: TicketRecord[] };
  setOrderWallet: (orderId: string, address: string) => void;
  setOrderBackend: (
    orderId: string,
    patch: { backendOrderId?: string; invoice?: string; paymentHash?: string },
  ) => void;
  settleLiveOrder: (orderId: string, tickets: TicketRecord[]) => void;
  setTicketStatus: (ticketId: string, status: TicketRecord["status"]) => void;
  checkIn: (code: string) => CheckInResult;
  findEventBySlug: (slug: string) => EventItem | undefined;
  findEventById: (id: string) => EventItem | undefined;
  findTicket: (id: string) => TicketRecord | undefined;
  findOrder: (id: string) => OrderRecord | undefined;
}

const AppContext = createContext<AppStoreValue | null>(null);

function initialState(): AppState {
  const persisted = loadPersisted();
  if (persisted && persisted.events.length > 0) {
    return {
      user: persisted.user,
      events: persisted.events,
      tickets: persisted.tickets,
      orders: persisted.orders,
    };
  }
  return {
    user: null,
    events: buildSeedEvents(),
    tickets: [],
    orders: [],
  };
}

function organizerFor(user: SessionUser) {
  return {
    id: user.id,
    name: user.name,
    handle: user.handle,
    avatarUrl: avatars[hashString(user.id) % avatars.length],
    verified: false,
  };
}

function uniqueSlug(title: string, events: EventItem[]): string {
  const base = slugify(title) || `event-${Date.now().toString(36)}`;
  let candidate = base;
  let index = 2;
  while (events.some((item) => item.slug === candidate)) {
    candidate = `${base}-${index}`;
    index += 1;
  }
  return candidate;
}

function walletAddress(): string {
  return `ckt1qdemo${randomToken(28)}`;
}

function normalizeTicketTypes(
  input: NewEventInput["ticketTypes"],
  existing: TicketType[],
): TicketType[] {
  return input
    .filter((type) => type.name.trim().length > 0)
    .map((type) => {
      const match = type.id ? existing.find((item) => item.id === type.id) : undefined;
      const sold = match?.sold ?? 0;
      const capacity = Math.max(Math.round(type.capacity) || 0, sold, 1);
      return {
        id: type.id ?? uid("tt"),
        name: type.name.trim(),
        description: type.description.trim(),
        priceCkb: Math.max(0, Number(type.priceCkb) || 0),
        capacity,
        sold,
        perks: type.perks.map((perk) => perk.trim()).filter(Boolean),
      };
    });
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AppState>(initialState);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    savePersisted({
      user: state.user,
      events: state.events,
      tickets: state.tickets,
      orders: state.orders,
    });
  }, [state]);

  const buildUser = useCallback(
    (name: string, email: string, role: Role, id?: string): SessionUser => ({
      id: id ?? uid("usr"),
      name: name.trim(),
      email: email.trim().toLowerCase(),
      handle: `@${(slugify(name) || "member").replace(/-/g, "")}`,
      role,
      createdAt: new Date().toISOString(),
    }),
    [],
  );

  const signUp = useCallback<AppStoreValue["signUp"]>(
    ({ name, email, role }) => {
      const user = buildUser(name, email, role);
      setState((current) => ({ ...current, user }));
      return user;
    },
    [buildUser],
  );

  const loginDemo = useCallback<AppStoreValue["loginDemo"]>((role) => {
    const current = stateRef.current;
    if (role === "creator") {
      const user: SessionUser = {
        ...DEMO_CREATOR,
        createdAt: new Date().toISOString(),
      };
      const hasDemoTickets = current.tickets.some((ticket) =>
        ticket.id.startsWith("tkt_demo_creator_"),
      );
      setState({
        ...current,
        user,
        tickets: hasDemoTickets
          ? current.tickets
          : [
              ...current.tickets,
              ...buildDemoCreatorTickets(current.events, DEMO_CREATOR.id),
            ],
      });
      return user;
    }

    const user: SessionUser = {
      ...DEMO_ATTENDEE,
      createdAt: new Date().toISOString(),
    };
    const hasDemoTickets = current.tickets.some(
      (ticket) => ticket.holderEmail === user.email,
    );
    setState({
      ...current,
      user,
      tickets: hasDemoTickets
        ? current.tickets
        : [...current.tickets, ...buildDemoAttendeeTickets(current.events, user.email)],
    });
    return user;
  }, []);

  const login = useCallback<AppStoreValue["login"]>(
    (email, role) => {
      const current = stateRef.current;
      const normalized = email.trim().toLowerCase();
      const existing = current.user && current.user.email === normalized ? current.user : null;
      const name = existing?.name ?? normalized.split("@")[0] ?? "Member";
      const user = existing ?? buildUser(name, normalized, role);
      setState({ ...current, user: { ...user, role } });
      return { ...user, role };
    },
    [buildUser],
  );

  const logout = useCallback(() => {
    setState((current) => ({ ...current, user: null }));
  }, []);

  const connectWallet = useCallback(() => {
    const address = walletAddress();
    setState((current) =>
      current.user
        ? { ...current, user: { ...current.user, walletAddress: address } }
        : current,
    );
    return address;
  }, []);

  const createEvent = useCallback<AppStoreValue["createEvent"]>(
    (input) => {
      const current = stateRef.current;
      const user = current.user;
      if (!user) throw new Error("Sign in to create an event.");
      const event: EventItem = {
        id: uid("evt"),
        slug: uniqueSlug(input.title, current.events),
        title: input.title.trim(),
        summary: input.summary.trim(),
        description: input.description.trim(),
        category: input.category,
        venue: input.venue.trim(),
        city: input.city.trim(),
        country: input.country.trim(),
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        timezone: input.timezone,
        coverUrl: input.coverUrl,
        accent: input.accent,
        organizer: organizerFor(user),
        organizerId: user.id,
        status: input.status,
        ticketTypes: normalizeTicketTypes(input.ticketTypes, []),
        createdAt: new Date().toISOString(),
      };
      setState({ ...current, events: [event, ...current.events] });
      return event;
    },
    [],
  );

  const updateEvent = useCallback<AppStoreValue["updateEvent"]>((id, input) => {
    const current = stateRef.current;
    const existing = current.events.find((item) => item.id === id);
    if (!existing) return null;
    if (current.user && existing.organizerId !== current.user.id) return null;
    const updated: EventItem = {
      ...existing,
      title: input.title.trim(),
      summary: input.summary.trim(),
      description: input.description.trim(),
      category: input.category,
      venue: input.venue.trim(),
      city: input.city.trim(),
      country: input.country.trim(),
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      timezone: input.timezone,
      coverUrl: input.coverUrl,
      accent: input.accent,
      status: input.status,
      ticketTypes: normalizeTicketTypes(input.ticketTypes, existing.ticketTypes),
    };
    setState({
      ...current,
      events: current.events.map((item) => (item.id === id ? updated : item)),
    });
    return updated;
  }, []);

  const setEventStatus = useCallback<AppStoreValue["setEventStatus"]>((id, status) => {
    setState((current) => ({
      ...current,
      events: current.events.map((item) =>
        item.id === id ? { ...item, status } : item,
      ),
    }));
  }, []);

  const createOrder = useCallback<AppStoreValue["createOrder"]>((input) => {
    const current = stateRef.current;
    const event = current.events.find((item) => item.id === input.eventId);
    if (!event) throw new Error("Event not found.");
    const type = event.ticketTypes.find((item) => item.id === input.ticketTypeId);
    if (!type) throw new Error("Ticket type not found.");
    const remaining = type.capacity - type.sold;
    if (remaining < 1) throw new Error("This ticket is sold out.");
    const quantity = input.live
      ? 1
      : clamp(Math.round(input.quantity) || 1, 1, Math.min(remaining, 6));
    const serviceFeeCkb = 0;
    const totalCkb = type.priceCkb * quantity + serviceFeeCkb;
    const order: OrderRecord = {
      id: uid("ord"),
      eventId: event.id,
      ticketTypeId: type.id,
      quantity,
      unitPriceCkb: type.priceCkb,
      serviceFeeCkb,
      totalCkb,
      holderName: input.holderName.trim(),
      holderEmail: input.holderEmail.trim().toLowerCase(),
      status: "PENDING",
      createdAt: new Date().toISOString(),
      walletAddress: input.walletAddress,
      ticketIds: [],
      live: input.live,
    };
    setState({
      ...current,
      orders: [order, ...current.orders],
      events: current.events.map((item) =>
        item.id !== event.id
          ? item
          : {
              ...item,
              ticketTypes: item.ticketTypes.map((entry) =>
                entry.id === type.id ? { ...entry, sold: entry.sold + quantity } : entry,
              ),
            },
      ),
    });
    return order;
  }, []);

  const settleOrder = useCallback<AppStoreValue["settleOrder"]>((orderId) => {
    const current = stateRef.current;
    const order = current.orders.find((item) => item.id === orderId);
    if (!order) throw new Error("Order not found.");
    if (order.status === "ISSUED") {
      return {
        order,
        tickets: current.tickets.filter((ticket) => order.ticketIds.includes(ticket.id)),
      };
    }

    const now = new Date().toISOString();
    const issued: TicketRecord[] = Array.from({ length: order.quantity }, () => ({
      id: uid("tkt"),
      code: `REUNE-${randomToken(9).toUpperCase()}`,
      orderId: order.id,
      eventId: order.eventId,
      ticketTypeId: order.ticketTypeId,
      holderName: order.holderName,
      holderEmail: order.holderEmail,
      status: "VALID",
      purchasedAt: now,
      walletAddress:
        order.walletAddress ??
        "ckt1qdemowallet0000000000000000000000000000000000000000000000000000",
      pricePaidCkb: order.unitPriceCkb,
    }));
    const settled: OrderRecord = {
      ...order,
      status: "ISSUED",
      paymentHash: order.paymentHash ?? `0x${randomToken(32)}`,
      ticketIds: issued.map((ticket) => ticket.id),
    };
    setState({
      ...current,
      orders: current.orders.map((item) => (item.id === orderId ? settled : item)),
      tickets: [...issued, ...current.tickets],
    });
    return { order: settled, tickets: issued };
  }, []);

  const setOrderWallet = useCallback<AppStoreValue["setOrderWallet"]>(
    (orderId, address) => {
      setState((current) => ({
        ...current,
        user: current.user ? { ...current.user, walletAddress: address } : current.user,
        orders: current.orders.map((order) =>
          order.id === orderId ? { ...order, walletAddress: address } : order,
        ),
      }));
    },
    [],
  );

  const setOrderBackend = useCallback<AppStoreValue["setOrderBackend"]>(
    (orderId, patch) => {
      setState((current) => ({
        ...current,
        orders: current.orders.map((order) =>
          order.id === orderId
            ? {
                ...order,
                backendOrderId: patch.backendOrderId ?? order.backendOrderId,
                invoice: patch.invoice ?? order.invoice,
                paymentHash: patch.paymentHash ?? order.paymentHash,
              }
            : order,
        ),
      }));
    },
    [],
  );

  const settleLiveOrder = useCallback<AppStoreValue["settleLiveOrder"]>(
    (orderId, issued) => {
      const current = stateRef.current;
      const order = current.orders.find((item) => item.id === orderId);
      if (!order) throw new Error("Order not found.");
      const existingIds = new Set(current.tickets.map((ticket) => ticket.id));
      const fresh = issued.filter((ticket) => !existingIds.has(ticket.id));
      const settled: OrderRecord = {
        ...order,
        status: "ISSUED",
        ticketIds: issued.map((ticket) => ticket.id),
      };
      setState({
        ...current,
        orders: current.orders.map((item) => (item.id === orderId ? settled : item)),
        tickets: [...fresh, ...current.tickets],
      });
    },
    [],
  );

  const setTicketStatus = useCallback<AppStoreValue["setTicketStatus"]>(
    (ticketId, status) => {
      setState((current) => ({
        ...current,
        tickets: current.tickets.map((ticket) =>
          ticket.id === ticketId ? { ...ticket, status } : ticket,
        ),
      }));
    },
    [],
  );

  const checkIn = useCallback<AppStoreValue["checkIn"]>((code) => {
    const current = stateRef.current;
    const normalized = code.trim().toUpperCase();
    const ticket = current.tickets.find(
      (item) =>
        item.code.toUpperCase() === normalized ||
        item.id.toUpperCase() === normalized,
    );
    if (!ticket) return { result: "invalid" };
    const event = current.events.find((item) => item.id === ticket.eventId);
    if (ticket.status === "CHECKED_IN") {
      return { result: "already", ticket, event };
    }
    if (ticket.status === "VOID" || ticket.status === "ISSUING") {
      return { result: "invalid", ticket, event };
    }
    const updated: TicketRecord = {
      ...ticket,
      status: "CHECKED_IN",
      checkedInAt: new Date().toISOString(),
    };
    setState({
      ...current,
      tickets: current.tickets.map((item) =>
        item.id === ticket.id ? updated : item,
      ),
    });
    return { result: "valid", ticket: updated, event };
  }, []);

  const value = useMemo<AppStoreValue>(() => {
    const myEvents = state.user
      ? state.events.filter((event) => event.organizerId === state.user?.id)
      : [];
    const myTickets = state.user
      ? state.tickets.filter(
          (ticket) =>
            ticket.holderEmail === state.user?.email ||
            (state.user?.walletAddress !== undefined &&
              ticket.walletAddress === state.user.walletAddress),
        )
      : [];
    return {
      ...state,
      myEvents,
      myTickets,
      signUp,
      loginDemo,
      login,
      logout,
      connectWallet,
      createEvent,
      updateEvent,
      setEventStatus,
      createOrder,
      settleOrder,
      setOrderWallet,
      setOrderBackend,
      settleLiveOrder,
      setTicketStatus,
      checkIn,
      findEventBySlug: (slug) => state.events.find((event) => event.slug === slug),
      findEventById: (id) => state.events.find((event) => event.id === id),
      findTicket: (id) => state.tickets.find((ticket) => ticket.id === id),
      findOrder: (id) => state.orders.find((order) => order.id === id),
    };
  }, [
    state,
    signUp,
    loginDemo,
    login,
    logout,
    connectWallet,
    createEvent,
    updateEvent,
    setEventStatus,
    createOrder,
    settleOrder,
    setOrderWallet,
    setOrderBackend,
    settleLiveOrder,
    setTicketStatus,
    checkIn,
  ]);

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppStoreValue {
  const value = useContext(AppContext);
  if (!value) throw new Error("useApp must be used inside AppProvider.");
  return value;
}
