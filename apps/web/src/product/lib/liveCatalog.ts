// Mapping between the local marketplace demo ids and the UUIDs used by the
// backend order/ticket tables. Seeded by `pnpm --filter @reune/api db:seed-demo`.
//
// Only paid ticket types listed here are wired to the live API/Fiber flow.
// Free ticket types and unlisted demo rows keep the local simulated claim path.

export interface LiveEventMapping {
  eventId: string;
  ticketTypes: Record<string, string>;
}

export const LIVE_CATALOG: Record<string, LiveEventMapping> = {
  evt_ckb_builders: {
    eventId: "55739352-4e58-50ed-8213-65971d8f69fe",
    ticketTypes: {
      tt_ckb_supporter: "15be14ce-db10-5566-85b3-2db5c6458542",
    },
  },
  evt_design_systems: {
    eventId: "54a8e42e-f88c-5872-910b-2bceae6a2fb8",
    ticketTypes: {
      tt_ds_seat: "8a2ef1e7-1651-52dd-91b0-efaaebca0fe3",
      tt_ds_team: "259724f8-06b1-5751-993e-ebcee2ac460a",
    },
  },
  evt_open_ledger: {
    eventId: "3de7c730-ea47-5e61-a680-fdd22acf4c4d",
    ticketTypes: {
      tt_ols_early: "67de6a58-8de9-5443-bc58-3fffcce41c0f",
      tt_ols_standard: "3d318e1e-0862-5a6d-95b3-5285be01c2d3",
      tt_ols_builder: "4bb64b21-47b2-5fa3-9c15-e7590e5e92c2",
    },
  },
  evt_neon_freq: {
    eventId: "724d4ec3-d9e3-5b60-8927-05db0715c3a1",
    ticketTypes: {
      tt_nf_ga: "d6e0abba-e306-583f-8f07-d02b7f57d0ae",
      tt_nf_front: "050bafe9-1aa5-5f3e-b85c-8b25a32fa5e2",
    },
  },
  evt_analog_futures: {
    eventId: "f46ec638-8d5e-59ae-ae1b-558e1edd0363",
    ticketTypes: {
      tt_af_entry: "124254bd-a555-5b1a-9904-a7fdd7caf7dc",
      tt_af_preview: "50121f1c-6776-5161-bba6-c693286c2ab5",
    },
  },
  evt_founders_breakfast: {
    eventId: "6cdc52fb-bf95-5a1d-9ec6-648bdee02289",
    ticketTypes: {
      tt_fb_seat: "9d06e533-d92a-5bba-a6ad-911abdea6d7a",
    },
  },
  evt_ai_hack: {
    eventId: "99266bb5-ea8f-591f-8e2e-f3370a034c83",
    ticketTypes: {
      tt_ai_hacker: "6d1113cc-1b95-5e53-9b3d-292c3f925e05",
    },
  },
  evt_rooftop_film: {
    eventId: "27db274e-7951-5855-ac69-caa9988e8582",
    ticketTypes: {
      tt_rf_chair: "fbb6fcc6-f31a-5d37-b157-52721a9ecdb6",
      tt_rf_byo: "3986fac9-37af-5308-8009-5e780e2fd3ba",
    },
  },
  evt_winter_zine: {
    eventId: "b4829d97-a40b-570b-ad30-e952ec34b3aa",
    ticketTypes: {
      tt_wz_entry: "8fca321e-b6d2-503e-a2d1-7cb1f5cebf24",
    },
  },
};

export interface LiveIds {
  eventId: string;
  ticketTypeId: string;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function liveIdsFor(
  eventId: string,
  ticketTypeId: string,
): LiveIds | null {
  const event = LIVE_CATALOG[eventId];
  const mappedType = event?.ticketTypes[ticketTypeId];
  if (event && mappedType) return { eventId: event.eventId, ticketTypeId: mappedType };
  // Organizer-created backend events use the backend UUIDs directly.
  if (UUID_PATTERN.test(eventId) && UUID_PATTERN.test(ticketTypeId)) {
    return { eventId, ticketTypeId };
  }
  return null;
}

export function productIdsFor(
  backendEventId: string,
  backendTicketTypeId: string,
): LiveIds | null {
  for (const [productEventId, event] of Object.entries(LIVE_CATALOG)) {
    if (event.eventId !== backendEventId) continue;
    for (const [productTypeId, typeId] of Object.entries(event.ticketTypes)) {
      if (typeId === backendTicketTypeId) {
        return { eventId: productEventId, ticketTypeId: productTypeId };
      }
    }
  }
  return null;
}
