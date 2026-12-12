# ADR-0009: Reporting Boundary and Web-Only MVP

- Status: **Approved**
- Date: 2026-12-09

## Context

Organizers need basic visibility. The hackathon scope excludes payouts, revenue
sharing, and advanced analytics. Mobile is a future phase.

## Decision

Provide only:

- event creation and publishing;
- ticket types, price, and inventory;
- sales count;
- check-in count.

No payout dashboard, revenue sharing, advanced analytics, recommendation engine,
or mobile app in the MVP. Keep the API web-first and reusable by a future mobile
client, but do not build a mobile abstraction now.

## Alternatives considered

1. **Full organizer suite.** Out of scope and a distraction from the payment →
   ticket path.
2. **Revenue/payout dashboard.** Implies custody and settlement operations that
   are explicitly excluded.
3. **Mobile app now.** Out of scope; hosted LSP reduces the need for a native
   node, but the product is web-only for the hackathon.

## Consequences

- Reporting is a few read queries over orders/tickets/check-ins; no analytics
  pipeline.
- "Sales" must be defined in the UI (paid orders vs. issued tickets) to avoid
  ambiguity.
- No payout or revenue-share schema in the MVP.
- The API remains stateless/session-based so a future mobile client can reuse it,
  but no mobile-specific code is written now.
