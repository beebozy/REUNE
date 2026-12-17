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
import { avatars, coverOptions } from "../lib/images";
import {
  createOrganizerEventApi,
  getAuthMe,
  getBackendEvents,
  getOrganizerEvents,
  logoutAuth,
  updateOrganizerEventApi,
  type AuthSession,
  type AuthSessionUser,
  type BackendEvent,
  type BackendOrganizerEvent,
  type OrganizerEventPayload,
} from "../lib/checkoutApi";
import { productIdsFor } from "../lib/liveCatalog";
import type { Accent } from "../lib/types";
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
  organizerToken: string | null;
  loginOrganizer: (session: AuthSession) => Promise<void>;
  createOrganizerEvent: (input: NewEventInput) => Promise<EventItem>;
  updateOrganizerEvent: (
    id: string,
    input: NewEventInput,
  ) => Promise<EventItem | null>;
  setOrganizerEventStatus: (id: string, status: EventStatus) => Promise<void>;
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
const ORGANIZER_TOKEN_KEY = "reune.organizer.token";

function organizerUserFromSession(user: AuthSessionUser): SessionUser {
  const name = user.displayName || user.organizerLabel || "Organizer";
  return {
    id: user.id,
    name,
    email: "",
    handle: `@${user.address.slice(-6).toLowerCase()}`,
    role: "creator",
    walletAddress: user.address,
    createdAt: new Date().toISOString(),
  };
}

function backendEventToItem(
  backend: BackendEvent,
  user: SessionUser,
  existing?: EventItem,
): EventItem {
  const fallbackCover = existing?.coverUrl ?? "";
  const organizer = existing?.organizer ?? {
    id: user.id,
    name: user.name,
    handle: user.handle,
    avatarUrl: avatars[hashString(user.id) % avatars.length],
    verified: true,
  };
  return {
    id: backend.id,
    slug: backend.slug,
    title: backend.title,
    summary: backend.summary || existing?.summary || backend.description.slice(0, 160),
    description: backend.description,
    category: backend.category || existing?.category || "Meetups",
    venue: backend.venue,
    city: backend.city || existing?.city || "",
    country: backend.country || existing?.country || "",
    startsAt: backend.startsAt,
    endsAt: backend.endsAt,
    timezone: backend.timezone,
    coverUrl: backend.coverUrl || fallbackCover,
    accent: (backend.accent as Accent) || existing?.accent || "lime",
    organizer,
    organizerId: user.id,
    status: backend.status as EventStatus,
    ticketTypes: backend.ticketTypes.map((type) => ({
      id: type.id,
      name: type.name,
      description: type.description,
      priceCkb: type.price
        ? Number(type.price.unitAmount) / 10 ** type.price.decimals
        : 0,
      capacity: type.capacity,
      sold: type.sold,
      perks: Array.isArray(type.perks) ? type.perks : [],
    })),
    createdAt: existing?.createdAt ?? new Date().toISOString(),
  };
}

function mergeOrganizerEvents(
  currentEvents: EventItem[],
  user: SessionUser,
  backendEvents: BackendEvent[],
): EventItem[] {
  const existingById = new Map(currentEvents.map((event) => [event.id, event]));
  const mapped = backendEvents.map((backend) =>
    backendEventToItem(backend, user, existingById.get(backend.id)),
  );
  return [
    ...currentEvents.filter((event) => event.organizerId !== user.id),
    ...mapped,
  ];
}

function backendPublicEventToItem(backend: BackendEvent): EventItem {
  const organizerId = backend.organizer.id;
  const name = backend.organizer.name || "Organizer";
  return {
    id: backend.id,
    slug: backend.slug,
    title: backend.title,
    summary: backend.summary || backend.description.slice(0, 160),
    description: backend.description,
    category: backend.category || "Meetups",
    venue: backend.venue,
    city: backend.city || "",
    country: backend.country || "",
    startsAt: backend.startsAt,
    endsAt: backend.endsAt,
    timezone: backend.timezone,
    coverUrl: backend.coverUrl || coverOptions[0]?.url || "",
    accent: (backend.accent as Accent) || "lime",
    organizer: {
      id: organizerId,
      name,
      handle: `@${backend.organizer.address.slice(-6).toLowerCase()}`,
      avatarUrl: avatars[hashString(organizerId) % avatars.length],
      verified: true,
    },
    organizerId,
    status: backend.status as EventStatus,
    ticketTypes: backend.ticketTypes.map((type) => ({
      id: type.id,
      name: type.name,
      description: type.description,
      priceCkb: type.price
        ? Number(type.price.unitAmount) / 10 ** type.price.decimals
        : 0,
      capacity: type.capacity,
      sold: type.sold,
      perks: Array.isArray(type.perks) ? type.perks : [],
    })),
    createdAt: new Date().toISOString(),
  };
}

function eventInputToPayload(input: NewEventInput): OrganizerEventPayload {
  return {
    title: input.title,
    description: input.description,
    summary: input.summary,
    category: input.category,
    venue: input.venue,
    city: input.city,
    country: input.country,
    startsAt: input.startsAt,
    endsAt: input.endsAt,
    timezone: input.timezone,
    coverUrl: input.coverUrl || null,
    accent: input.accent,
    status: input.status,
    ticketTypes: input.ticketTypes.map((type) => ({
      id: type.id,
      name: type.name,
      description: type.description,
      priceCkb: type.priceCkb,
      capacity: type.capacity,
      perks: type.perks,
    })),
  };
}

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
  const [organizerToken, setOrganizerToken] = useState<string | null>(() => {
    try {
      return window.localStorage.getItem(ORGANIZER_TOKEN_KEY);
    } catch {
      return null;
    }
  });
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

  // Restore an organizer wallet session across reloads.
  useEffect(() => {
    const token = organizerToken;
    if (!token) return;
    let cancelled = false;
    const restore = async () => {
      try {
        const { user } = await getAuthMe(token);
        if (!user.isOrganizer) {
          if (!cancelled) {
            try {
              window.localStorage.removeItem(ORGANIZER_TOKEN_KEY);
            } catch {
              // ignore storage errors
            }
            setOrganizerToken(null);
          }
          return;
        }
        const mappedUser = organizerUserFromSession(user);
        const { events: backendEvents } = await getOrganizerEvents(token);
        if (cancelled) return;
        setState((current) => ({
          ...current,
          user: mappedUser,
          events: mergeOrganizerEvents(current.events, mappedUser, backendEvents),
        }));
      } catch {
        if (!cancelled) {
          try {
            window.localStorage.removeItem(ORGANIZER_TOKEN_KEY);
          } catch {
            // ignore storage errors
          }
          setOrganizerToken(null);
        }
      }
    };
    void restore();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Merge live backend inventory/prices for the catalog rows wired to the API.
  useEffect(() => {
    let cancelled = false;
    const syncBackendEvents = async () => {
      try {
        const { events: backendEvents } = await getBackendEvents();
        if (cancelled) return;
        type BackendInventory = {
          capacity: number;
          sold: number;
          priceCkb?: number;
        };
        const inventory = new Map<string, BackendInventory>();
        const newBackendEvents: BackendEvent[] = [];
        for (const backendEvent of backendEvents) {
          let mapped = false;
          for (const backendType of backendEvent.ticketTypes) {
            const priceCkb =
              backendType.price && backendType.price.kind === "CKB"
                ? Number(backendType.price.unitAmount) /
                  10 ** backendType.price.decimals
                : undefined;
            const entry = {
              capacity: backendType.capacity,
              sold: backendType.sold,
              priceCkb,
            };
            const mapping = productIdsFor(backendEvent.id, backendType.id);
            if (mapping) {
              mapped = true;
              inventory.set(`${mapping.eventId}:${mapping.ticketTypeId}`, entry);
            }
            // Backend-native organizer events use their backend UUIDs directly.
            inventory.set(`${backendEvent.id}:${backendType.id}`, entry);
          }
          if (!mapped) newBackendEvents.push(backendEvent);
        }
        if (inventory.size === 0 && newBackendEvents.length === 0) return;
        setState((current) => {
          let changed = false;
          const existingIds = new Set(current.events.map((event) => event.id));
          const nextEvents = current.events.map((event) => {
            let eventChanged = false;
            const ticketTypes = event.ticketTypes.map((type) => {
              const live = inventory.get(`${event.id}:${type.id}`);
              if (!live) return type;
              const next = {
                ...type,
                capacity: live.capacity,
                sold: live.sold,
                priceCkb: live.priceCkb ?? type.priceCkb,
              };
              if (
                next.capacity !== type.capacity ||
                next.sold !== type.sold ||
                next.priceCkb !== type.priceCkb
              ) {
                eventChanged = true;
                return next;
              }
              return type;
            });
            if (!eventChanged) return event;
            changed = true;
            return { ...event, ticketTypes };
          });
          for (const backendEvent of newBackendEvents) {
            if (existingIds.has(backendEvent.id)) continue;
            nextEvents.push(backendPublicEventToItem(backendEvent));
            changed = true;
          }
          return changed ? { ...current, events: nextEvents } : current;
        });
      } catch {
        // Backend unavailable: keep the local catalog state.
      }
    };
    void syncBackendEvents();
    const timer = window.setInterval(() => void syncBackendEvents(), 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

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
    if (organizerToken) {
      void logoutAuth(organizerToken).catch(() => undefined);
      try {
        window.localStorage.removeItem(ORGANIZER_TOKEN_KEY);
      } catch {
        // ignore storage errors
      }
      setOrganizerToken(null);
    }
    setState((current) => ({ ...current, user: null }));
  }, [organizerToken]);

  const loginOrganizer = useCallback<AppStoreValue["loginOrganizer"]>(
    async (session) => {
      if (!session.user.isOrganizer) {
        throw new Error(
          "This wallet is not on the organizer allowlist yet.",
        );
      }
      const mappedUser = organizerUserFromSession(session.user);
      try {
        window.localStorage.setItem(ORGANIZER_TOKEN_KEY, session.token);
      } catch {
        // ignore storage errors
      }
      setOrganizerToken(session.token);
      const { events: backendEvents } = await getOrganizerEvents(session.token);
      setState((current) => ({
        ...current,
        user: mappedUser,
        events: mergeOrganizerEvents(current.events, mappedUser, backendEvents),
      }));
    },
    [],
  );

  const createOrganizerEvent = useCallback<AppStoreValue["createOrganizerEvent"]>(
    async (input) => {
      const token = organizerToken;
      const user = stateRef.current.user;
      if (!token || !user) throw new Error("Organizer session is required.");
      const { event } = await createOrganizerEventApi(
        token,
        eventInputToPayload(input),
      );
      const mapped = backendEventToItem(event, user);
      setState((current) => ({
        ...current,
        events: [mapped, ...current.events.filter((item) => item.id !== mapped.id)],
      }));
      return mapped;
    },
    [organizerToken],
  );

  const updateOrganizerEvent = useCallback<AppStoreValue["updateOrganizerEvent"]>(
    async (id, input) => {
      const token = organizerToken;
      const user = stateRef.current.user;
      if (!token || !user) throw new Error("Organizer session is required.");
      const existing = stateRef.current.events.find((event) => event.id === id);
      const { event } = await updateOrganizerEventApi(
        token,
        id,
        eventInputToPayload(input),
      );
      const mapped = backendEventToItem(event, user, existing);
      setState((current) => ({
        ...current,
        events: current.events.map((item) =>
          item.id === mapped.id ? mapped : item,
        ),
      }));
      return mapped;
    },
    [organizerToken],
  );

  const setOrganizerEventStatus = useCallback<
    AppStoreValue["setOrganizerEventStatus"]
  >(
    async (id, status) => {
      const token = organizerToken;
      const user = stateRef.current.user;
      if (!token || !user) throw new Error("Organizer session is required.");
      if (status !== "DRAFT" && status !== "PUBLISHED" && status !== "CANCELLED") {
        throw new Error(`Status ${status} is not supported by the organizer API.`);
      }
      const existing = stateRef.current.events.find((event) => event.id === id);
      const { event } = await updateOrganizerEventApi(token, id, { status });
      const mapped = backendEventToItem(event, user, existing);
      setState((current) => ({
        ...current,
        events: current.events.map((item) =>
          item.id === mapped.id ? mapped : item,
        ),
      }));
    },
    [organizerToken],
  );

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
      organizerToken,
      loginOrganizer,
      createOrganizerEvent,
      updateOrganizerEvent,
      setOrganizerEventStatus,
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
    organizerToken,
    loginOrganizer,
    createOrganizerEvent,
    updateOrganizerEvent,
    setOrganizerEventStatus,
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
