// Demo marketplace seed data.
//
// This is intentionally realistic but local: the current backend exposes
// checkout/ticket endpoints, not event discovery or organizer APIs. The store
// seeds this data on first load so the UI can be evaluated end to end. Replace
// `buildSeedEvents` with an API fetch when those endpoints land.

import { avatars, covers } from "./images";
import { daysFromNow, randomToken } from "./format";
import type { EventItem, Organizer, TicketRecord } from "./types";

export function makeOrganizer(
  id: string,
  name: string,
  handle: string,
  avatarUrl: string,
  verified = true,
): Organizer {
  return { id, name, handle, avatarUrl, verified };
}

export const seedOrganizers: Organizer[] = [
  makeOrganizer("org_lena", "Lena Ortiz", "@lenaortiz", avatars[0]),
  makeOrganizer("org_kai", "Kai Mensah", "@kaimensah", avatars[1]),
  makeOrganizer("org_noor", "Noor Haddad", "@noorhaddad", avatars[2]),
  makeOrganizer("org_ari", "Ari Chen", "@arichen", avatars[3], false),
];

export const DEMO_ATTENDEE = {
  id: "usr_demo_attendee",
  name: "Maya Okafor",
  email: "maya@reune.demo",
  handle: "@maya",
  role: "attendee" as const,
};

export const DEMO_CREATOR = {
  // Matches the organizer id on the seeded events so the dashboard is populated.
  id: "org_lena",
  name: "Lena Ortiz",
  email: "lena@reune.demo",
  handle: "@lenaortiz",
  role: "creator" as const,
};

function ticketType(
  id: string,
  name: string,
  description: string,
  priceCkb: number,
  capacity: number,
  sold: number,
  perks: string[] = [],
) {
  return { id, name, description, priceCkb, capacity, sold, perks };
}

interface SeedEventInput {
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
  coverUrl: string;
  accent: EventItem["accent"];
  organizerId: string;
  status: EventItem["status"];
  ticketTypes: EventItem["ticketTypes"];
}

function event(input: SeedEventInput): EventItem {
  const organizer =
    seedOrganizers.find((item) => item.id === input.organizerId) ??
    seedOrganizers[0];
  return {
    ...input,
    timezone: "local",
    organizer,
    createdAt: new Date().toISOString(),
  };
}

export function buildSeedEvents(): EventItem[] {
  return [
    event({
      id: "evt_ckb_builders",
      slug: "ckb-builders-night",
      title: "CKB Builders Night",
      summary: "An evening of cell scripts, wallets and on-chain demos with the Lagos builder crew.",
      description:
        "CKB Builders Night is the monthly gathering for developers shipping on Nervos CKB. Expect lightning demos, a friendly code review corner and a lot of room to meet other builders.\n\nBring a laptop if you want to demo something. Talks start at 6:45pm sharp, followed by open mic demos and food. All experience levels welcome — if you are CKB-curious, this is the room for you.",
      category: "Blockchain",
      venue: "The Foundry",
      city: "Lagos",
      country: "Nigeria",
      startsAt: daysFromNow(6, 18, 30),
      endsAt: daysFromNow(6, 22, 30),
      coverUrl: covers.blockchain,
      accent: "lime",
      organizerId: "org_kai",
      status: "PUBLISHED",
      ticketTypes: [
        ticketType("tt_ckb_ga", "General admission", "Entry, food and one drink.", 0, 120, 86, [
          "All talks & demos",
          "Food + one drink",
        ]),
        ticketType("tt_ckb_supporter", "Supporter", "Entry plus a limited builders tee.", 12, 30, 11, [
          "Everything in General",
          "Limited edition tee",
          "Priority seating",
        ]),
      ],
    }),
    event({
      id: "evt_design_systems",
      slug: "design-systems-workshop",
      title: "Design Systems Workshop",
      summary: "Build a resilient component library from tokens to documentation in one focused day.",
      description:
        "A hands-on workshop for product designers and front-end engineers. We will take a rough product surface and turn it into a typed, documented component system: design tokens, accessibility rules, composition patterns and a publishing workflow.\n\nYou will leave with a working starter kit and a review checklist you can apply on Monday. Seats are limited to keep the room collaborative.",
      category: "Workshops",
      venue: "Brightside Studio",
      city: "Berlin",
      country: "Germany",
      startsAt: daysFromNow(12, 10, 0),
      endsAt: daysFromNow(12, 17, 0),
      coverUrl: covers.workshop,
      accent: "coral",
      organizerId: "org_lena",
      status: "PUBLISHED",
      ticketTypes: [
        ticketType("tt_ds_seat", "Workshop seat", "One full-day seat, lunch included.", 45, 24, 19, [
          "Full-day workshop",
          "Lunch + coffee",
          "Starter kit",
        ]),
        ticketType("tt_ds_team", "Team pass", "Two seats for the price of 1.7.", 80, 8, 3, [
          "Two seats",
          "Team exercise",
          "Shared starter kit",
        ]),
      ],
    }),
    event({
      id: "evt_open_ledger",
      slug: "open-ledger-summit",
      title: "Open Ledger Summit",
      summary: "Three days of talks, workshops and hallway track for the open ledger community.",
      description:
        "Open Ledger Summit brings protocol engineers, designers and policy people into one room for three days. The programme is built around real deployments: what shipped, what broke, and what we learned.\n\nYour ticket includes all tracks, the workshop floor, and the community dinner on day two. Early bird tickets are sold out — standard and builder passes remain.",
      category: "Conferences",
      venue: "Praça Pavilion",
      city: "Lisbon",
      country: "Portugal",
      startsAt: daysFromNow(34, 9, 0),
      endsAt: daysFromNow(36, 18, 0),
      coverUrl: covers.conference,
      accent: "ink",
      organizerId: "org_noor",
      status: "PUBLISHED",
      ticketTypes: [
        ticketType("tt_ols_early", "Early bird", "Sold out — three-day access.", 95, 150, 150),
        ticketType("tt_ols_standard", "Standard", "Three-day access to every track.", 120, 300, 212, [
          "All tracks",
          "Community dinner",
        ]),
        ticketType("tt_ols_builder", "Builder", "Standard plus workshop floor and recordings.", 180, 60, 34, [
          "Everything in Standard",
          "Workshop floor",
          "Talk recordings",
        ]),
      ],
    }),
    event({
      id: "evt_neon_freq",
      slug: "neon-frequencies",
      title: "Neon Frequencies",
      summary: "A late-night showcase of modular synths, live coding and ambient electronics.",
      description:
        "Neon Frequencies is a one-night exploration of electronic sound. Four live sets, a modular synth petting zoo and a quiet listening room for the ambient crowd.\n\nDoors at 8pm. The venue is fully accessible and there is a cloakroom on site. Come early for the synth workshop — no experience needed.",
      category: "Music",
      venue: "Hangar 7",
      city: "Seoul",
      country: "South Korea",
      startsAt: daysFromNow(19, 20, 0),
      endsAt: daysFromNow(20, 1, 0),
      coverUrl: covers.concert,
      accent: "coral",
      organizerId: "org_kai",
      status: "PUBLISHED",
      ticketTypes: [
        ticketType("tt_nf_ga", "General admission", "Standing entry to all sets.", 65, 500, 418),
        ticketType("tt_nf_front", "Front row", "Early entry and a reserved front section.", 110, 80, 61, [
          "Early entry",
          "Reserved front section",
          "Poster",
        ]),
      ],
    }),
    event({
      id: "evt_analog_futures",
      slug: "analog-futures",
      title: "Analog Futures",
      summary: "A group show of print, film photography and tactile installations.",
      description:
        "Analog Futures gathers twelve artists working with physical media in a digital-first world. Expect large-format prints, a darkroom demo and a small zine library you can read on site.\n\nThe collector preview starts one hour before public entry and includes a guided walkthrough with the curators.",
      category: "Art",
      venue: "Casa Mosaic",
      city: "Mexico City",
      country: "Mexico",
      startsAt: daysFromNow(9, 11, 0),
      endsAt: daysFromNow(9, 20, 0),
      coverUrl: covers.art,
      accent: "lime",
      organizerId: "org_ari",
      status: "PUBLISHED",
      ticketTypes: [
        ticketType("tt_af_entry", "Entry", "General admission to the exhibition.", 30, 200, 143),
        ticketType("tt_af_preview", "Collector preview", "Early entry and curator walkthrough.", 55, 40, 22, [
          "Early entry",
          "Curator walkthrough",
          "Limited print",
        ]),
      ],
    }),
    event({
      id: "evt_founders_breakfast",
      slug: "founders-breakfast",
      title: "Founders Breakfast",
      summary: "A small, no-pitch breakfast for early-stage founders and operators.",
      description:
        "No slides, no pitch deck, no stage. Founders Breakfast is a facilitated table of twelve people talking honestly about what is hard this month.\n\nCoffee and pastries are included. We cap the room to keep the conversation useful, so please only reserve if you can attend.",
      category: "Meetups",
      venue: "Canal Street Loft",
      city: "New York",
      country: "United States",
      startsAt: daysFromNow(4, 8, 30),
      endsAt: daysFromNow(4, 10, 30),
      coverUrl: covers.startup,
      accent: "lime",
      organizerId: "org_lena",
      status: "PUBLISHED",
      ticketTypes: [
        ticketType("tt_fb_seat", "Seat", "Breakfast and a facilitated table.", 25, 40, 33),
      ],
    }),
    event({
      id: "evt_move_breathe",
      slug: "move-and-breathe",
      title: "Move & Breathe",
      summary: "A slow morning of mobility, breathwork and tea in the Ubud gardens.",
      description:
        "A gentle two-hour session for anyone who sits too much. We will move through mobility drills, guided breathwork and a short silent sit, then share tea.\n\nMats are provided. Wear something you can move in and bring a water bottle.",
      category: "Wellness",
      venue: "Ubud Garden",
      city: "Bali",
      country: "Indonesia",
      startsAt: daysFromNow(15, 7, 0),
      endsAt: daysFromNow(15, 9, 0),
      coverUrl: covers.wellness,
      accent: "lime",
      organizerId: "org_ari",
      status: "PUBLISHED",
      ticketTypes: [
        ticketType("tt_mb_mat", "Mat pass", "Session, mat and tea.", 0, 60, 41),
      ],
    }),
    event({
      id: "evt_ai_hack",
      slug: "ai-community-hack",
      title: "AI × Community Hack",
      summary: "One day, one prompt: build tools that make local communities more resilient.",
      description:
        "A single-day hack for people who want to build useful things with AI. You do not need an ML background — bring an idea, a laptop and curiosity. Teams form on the day.\n\nWe provide mentors, an API budget and a very good lunch. Demos are five minutes each, judged by the community, not a panel of VCs.",
      category: "Workshops",
      venue: "iHub Rooftop",
      city: "Nairobi",
      country: "Kenya",
      startsAt: daysFromNow(22, 9, 0),
      endsAt: daysFromNow(22, 21, 0),
      coverUrl: covers.ai,
      accent: "ink",
      organizerId: "org_noor",
      status: "PUBLISHED",
      ticketTypes: [
        ticketType("tt_ai_hacker", "Hacker", "Full-day build + meals.", 15, 80, 57, [
          "Build all day",
          "Lunch + dinner",
          "API credits",
        ]),
        ticketType("tt_ai_mentor", "Mentor", "Come help teams, no build required.", 0, 20, 9),
      ],
    }),
    event({
      id: "evt_rooftop_film",
      slug: "rooftop-film-night",
      title: "Rooftop Film Night",
      summary: "A cult classic under the stars with blankets, snacks and a sea view.",
      description:
        "We are turning the Terrat del Mar rooftop into a tiny cinema. One film, one sunset, a lot of blankets. The screening starts when the light goes down.\n\nBring your own chair for the cheaper ticket, or reserve a deck chair with a snack box. In case of rain we move one floor down — same view, less sky.",
      category: "Community",
      venue: "Terrat del Mar",
      city: "Barcelona",
      country: "Spain",
      startsAt: daysFromNow(27, 19, 30),
      endsAt: daysFromNow(27, 22, 30),
      coverUrl: covers.film,
      accent: "coral",
      organizerId: "org_kai",
      status: "PUBLISHED",
      ticketTypes: [
        ticketType("tt_rf_chair", "Deck chair", "Reserved chair and a snack box.", 18, 90, 62, [
          "Reserved deck chair",
          "Snack box",
          "Blanket",
        ]),
        ticketType("tt_rf_byo", "Bring your own", "Entry, bring a chair or blanket.", 12, 30, 18),
      ],
    }),
    event({
      id: "evt_winter_zine",
      slug: "winter-zine-fair",
      title: "Winter Zine Fair",
      summary: "Forty independent publishers, one very warm room.",
      description:
        "Our winter zine fair brought together independent printers, illustrators and small presses for a day of browsing and trading. Thanks to everyone who came out.",
      category: "Art",
      venue: "Old Truman Brewery",
      city: "London",
      country: "United Kingdom",
      startsAt: daysFromNow(-38, 11, 0),
      endsAt: daysFromNow(-38, 19, 0),
      coverUrl: covers.art,
      accent: "ink",
      organizerId: "org_ari",
      status: "ENDED",
      ticketTypes: [
        ticketType("tt_wz_entry", "Entry", "General admission.", 10, 300, 300),
      ],
    }),
    event({
      id: "evt_creator_lab",
      slug: "reune-creator-lab",
      title: "Reune Creator Lab",
      summary: "A working session for organizers building their first event on Reune.",
      description:
        "A small lab for event creators: pricing, inventory, on-site check-in and the little details that make an event feel considered. Draft — not yet published.",
      category: "Workshops",
      venue: "Brightside Studio",
      city: "Berlin",
      country: "Germany",
      startsAt: daysFromNow(45, 18, 0),
      endsAt: daysFromNow(45, 21, 0),
      coverUrl: covers.design,
      accent: "coral",
      organizerId: "org_lena",
      status: "DRAFT",
      ticketTypes: [
        ticketType("tt_cl_seat", "Lab seat", "One working session seat.", 0, 30, 0),
      ],
    }),
  ];
}

/** Two sample tickets so the demo attendee wallet is populated on first open. */
export function buildDemoAttendeeTickets(
  events: EventItem[],
  email: string,
): TicketRecord[] {
  const upcoming = events.find((item) => item.id === "evt_ckb_builders");
  const past = events.find((item) => item.id === "evt_winter_zine");
  const tickets: TicketRecord[] = [];

  const upcomingType = upcoming?.ticketTypes[0];
  if (upcoming && upcomingType) {
    tickets.push({
      id: "tkt_demo_upcoming",
      code: `REUNE-${randomToken(10).toUpperCase()}`,
      orderId: "ord_demo_upcoming",
      eventId: upcoming.id,
      ticketTypeId: upcomingType.id,
      holderName: DEMO_ATTENDEE.name,
      holderEmail: email,
      status: "VALID",
      purchasedAt: daysFromNow(-3, 12, 0),
      walletAddress: "ckt1qdemowallet0000000000000000000000000000000000000000000000000000",
      pricePaidCkb: upcomingType.priceCkb,
    });
  }

  const pastType = past?.ticketTypes[0];
  if (past && pastType) {
    tickets.push({
      id: "tkt_demo_past",
      code: `REUNE-${randomToken(10).toUpperCase()}`,
      orderId: "ord_demo_past",
      eventId: past.id,
      ticketTypeId: pastType.id,
      holderName: DEMO_ATTENDEE.name,
      holderEmail: email,
      status: "CHECKED_IN",
      purchasedAt: daysFromNow(-60, 12, 0),
      checkedInAt: past.startsAt,
      walletAddress: "ckt1qdemowallet0000000000000000000000000000000000000000000000000000",
      pricePaidCkb: pastType.priceCkb,
    });
  }

  return tickets;
}

/** Sample attendees so the demo creator dashboard and scanner are populated. */
export function buildDemoCreatorTickets(
  events: EventItem[],
  organizerId: string,
): TicketRecord[] {
  const owned = events.filter(
    (item) => item.organizerId === organizerId && item.status === "PUBLISHED",
  );
  const people = [
    { name: "Tobi Adeyemi", email: "tobi@demo.reune" },
    { name: "Sofia Marín", email: "sofia@demo.reune" },
    { name: "Jonas Weber", email: "jonas@demo.reune" },
    { name: "Priya Nair", email: "priya@demo.reune" },
    { name: "Amara Diallo", email: "amara@demo.reune" },
    { name: "Luca Rossi", email: "luca@demo.reune" },
  ];

  const tickets: TicketRecord[] = [];
  owned.forEach((event, eventIndex) => {
    event.ticketTypes.slice(0, 2).forEach((type) => {
      const sampleSize = Math.min(2, Math.max(0, type.capacity - type.sold + 2));
      for (let index = 0; index < sampleSize; index += 1) {
        const person = people[(eventIndex * 3 + index) % people.length];
        if (!person) continue;
        tickets.push({
          id: `tkt_demo_creator_${event.id}_${type.id}_${index}`,
          code: `REUNE-${randomToken(9).toUpperCase()}`,
          orderId: `ord_demo_creator_${event.id}_${index}`,
          eventId: event.id,
          ticketTypeId: type.id,
          holderName: person.name,
          holderEmail: person.email,
          status: "VALID",
          purchasedAt: daysFromNow(-(4 + index), 10 + index, 15),
          walletAddress: "ckt1qdemowallet0000000000000000000000000000000000000000000000000000",
          pricePaidCkb: type.priceCkb,
        });
      }
    });
  });

  return tickets;
}

export const PAST_EVENT_ID = "evt_winter_zine";
export const DEMO_UPCOMING_EVENT_ID = "evt_ckb_builders";
