# Reune MVP Requirements

> Status: approved product direction; detailed requirements proposed for review.
> This document translates `README.md` and the approved product directions into
> testable requirements. It does not add scope.

## 1. Sources of truth

| Concern | Source |
|---|---|
| Product scope and MVP boundary | `README.md` |
| Engineering practice, security, DoD | `AGENTS.md` |
| Approved product directions | Architecture decision record set in `docs/adr/` |
| Technical capabilities | Fiber/CKB documentation and code, cited per claim |

Where documents conflict, `README.md` defines product scope and `AGENTS.md`
defines engineering practice. The initial architecture decisions supplied by the
project owner take precedence for the decisions they cover. Any remaining
conflict is an open question, not an implementation choice.

## 2. Product statement

An attendee discovers a published event, selects a ticket, pays through the
Fiber Network using a browser wallet, and receives a non-transferable ticket
Cell on CKB testnet. An approved organizer can create the event and see basic
inventory, sales, and check-in counts. An approved scanner can redeem a ticket
QR code once.

The MVP is successful only when the complete Fiber payment → verified
settlement → CKB ticket issuance → QR check-in path works on testnet, including
failure and retry behavior. A ticket prototype or a payment demo alone is not
sufficient.

## 3. Actors

| Actor | Identity | Capabilities |
|---|---|---|
| Attendee | CKB wallet address | Browse events, reserve one ticket, pay with Fiber, view owned ticket, present QR |
| Organizer | Approved CKB wallet address | Create/publish events, define ticket types and inventory, view basic reporting |
| Scanner | Approved organizer wallet session | Scan a ticket QR, redeem it once |
| Reune merchant | Reune-operated dedicated Fiber node | Receive Fiber payments, hold channel liquidity, trigger issuance |
| Reune operator | Internal operator only | Register/evict LSP tenants, operate infrastructure |

No email/password accounts. No attendee personal data is written on-chain.

## 4. Functional requirements

### 4.1 Events and discovery

| ID | Requirement | Acceptance criteria |
|---|---|---|
| FR-E1 | An approved organizer can create an event with title, description, venue, start/end time, and status. | Event is persisted and visible to its organizer. Unapproved wallets receive `403`. |
| FR-E2 | An organizer can define one or more ticket types with name, price in shannons, and capacity. | Capacity and price are validated server-side; price is a positive integer. |
| FR-E3 | An organizer can publish an event. | Published events appear in the public listing; draft events do not. |
| FR-E4 | An attendee can list published events and open an event detail page showing ticket types and remaining inventory. | Remaining inventory is derived from reserved + sold counters and never negative. |

### 4.2 Order and reservation

| ID | Requirement | Acceptance criteria |
|---|---|---|
| FR-O1 | An authenticated attendee can create an order for one ticket of one ticket type. | Order is created with a reservation expiry and an atomic inventory reservation. |
| FR-O2 | Inventory cannot be oversold under concurrent requests. | Row-level locking and a database check prevent `reserved + sold > capacity`. |
| FR-O3 | A reservation expires if payment does not settle before the payment deadline. | Expiry worker releases inventory exactly once and records the transition. |
| FR-O4 | One attendee has at most one active order per event. | A partial unique index rejects a second active order. |
| FR-O5 | Order creation is idempotent for a repeated `Idempotency-Key`. | The same key returns the original order; a different payload with the same key is rejected. |
| FR-O6 | The order binds the ticket recipient's wallet address. | The checkout intent is wallet-signed and the stored recipient lock hash matches the authenticated address. |

### 4.3 Fiber payment

| ID | Requirement | Acceptance criteria |
|---|---|---|
| FR-P1 | The attendee can register a hosted LSP tenant through Reune without exposing the LSP operator credential. | Backend registers the tenant; the browser receives only a tenant token and public LSP configuration. |
| FR-P2 | The attendee can open and fund a Fiber channel to the LSP and see readiness. | Payments are disabled until the SDK reports `ready === true`. |
| FR-P3 | Reune creates one merchant invoice per order for the exact order amount in `Fibt`. | Invoice amount, currency, payment hash, and expiry are stored with the order. |
| FR-P4 | The attendee authorizes payment client-side using the wallet/Fiber signer. | Reune never receives or stores attendee signing keys. |
| FR-P5 | Reune independently verifies settlement from the merchant-side invoice state before issuing a ticket. | Ticket issuance requires invoice status `Paid`, not a browser claim, `Received`, or `Inflight`. |
| FR-P6 | Payment and issuance are separate idempotent operations. | A paid order whose issuance fails remains `PAID` and retries without a second charge. |
| FR-P7 | Payment timeout, failure, expiry, and late payment are handled explicitly. | Each case maps to a documented state and does not release inventory while settlement is still possible. |

> **Approved multi-asset extension, activation gated (ADR-0011, 2026-12-17).**
> An operator-controlled testnet UDT allow-list is approved alongside native CKB
> with **no new ticket contract deployment or change** (ticket script, args, and
> 121-byte payload stay unchanged). FR-P3 is extended so an order selects an
> asset and verification checks the invoice's `udt_type_script` against the order
> asset, not only `Fibt`. Native CKB remains the default and the only enabled
> asset until an asset is registered and V13 channel/invoice/settlement validation
> passes; `UDT_ENABLED` stays `false` until then.

### 4.4 CKB ticket

| ID | Requirement | Acceptance criteria |
|---|---|---|
| FR-T1 | After verified payment, Reune issues one CKB Cell to the attendee's connected lock script. | The output lock hash equals the stored recipient lock hash and the type script args match the stored ticket identity. |
| FR-T2 | The ticket is non-transferable by script rule, not merely by lock ownership. | A transaction spending a ticket Cell is rejected by the type script. |
| FR-T3 | Only Reune's issuer lock can mint a valid ticket. | Minting requires an input locked to the issuer lock; a third party cannot mint a valid-looking ticket. |
| FR-T4 | Ticket existence and ownership are independently verifiable from CKB. | The app verifies the Cell's live outpoint, type code hash/args, data commitment, and recipient lock hash. |
| FR-T5 | Reune waits for commitment, not submission, before marking a ticket issued. | `TICKET_ISSUED` requires `committed` transaction status and a live matching Cell. |
| FR-T6 | Issuance is retryable without double issuance. | A stored signed transaction is rebroadcast; one ticket identity is issued at most once. |
| FR-T7 | No attendee personal data is stored on-chain. | On-chain data contains event/ticket identifiers, timestamps, and hashes only. |
| FR-T8 | A ticket has a defined cancellation/revocation and consumption lifecycle that does not permanently lock inventory. | `ISSUED -> CANCELLED` releases the inventory slot exactly once; `ISSUED -> CHECKED_IN` is one-time; a cancelled ticket is rejected. On-chain lifecycle follows ADR-0010. |

### 4.5 Ticket display and check-in

| ID | Requirement | Acceptance criteria |
|---|---|---|
| FR-C1 | An attendee can view owned tickets and the on-chain outpoint. | Ticket display verifies ownership against the authenticated address. |
| FR-C2 | Reune can produce a signed QR payload for an issued ticket. | Payload includes ticket identity, event identity, expiry, and a nonce; it is signed server-side. |
| FR-C3 | An approved scanner can redeem a valid QR exactly once. | A unique check-in constraint prevents double redemption; the second scan is rejected. |
| FR-C4 | Check-in does not require an on-chain transaction per scan. | Redemption updates off-chain admission state and verifies the ticket record; optional on-chain liveness check is read-only. |
| FR-C5 | A forged or replayed QR cannot create a check-in. | Invalid signature, wrong event, expired token, wrong ticket state, cancelled ticket, and duplicate redemption all fail. |

### 4.6 Organizer reporting

| ID | Requirement | Acceptance criteria |
|---|---|---|
| FR-R1 | An organizer can see each event's ticket inventory. | Capacity, reserved, sold, and remaining are shown per ticket type. |
| FR-R2 | An organizer can see a sales count. | Count of paid orders and issued tickets is shown; definitions are documented. |
| FR-R3 | An organizer can see a check-in count. | Count of unique check-ins for the event is shown. |
| FR-R4 | No payout, revenue-sharing, or advanced analytics is included. | No such UI or endpoint exists in the MVP. |

## 5. Non-functional requirements

| ID | Requirement |
|---|---|
| NFR-1 | Testnet only. Currency is native CKB on testnet (`Fibt`); no mainnet or real money. |
| NFR-2 | Web-only. Mobile clients are future work. |
| NFR-3 | No attendee private key or channel signing key leaves the browser. The merchant's own Fiber and CKB keys are server-side secrets. |
| NFR-4 | All monetary amounts are integer shannons; no floating-point arithmetic. |
| NFR-5 | Payment settlement is verified server-side from a trusted receive-side source; browser callbacks are advisory only. |
| NFR-6 | Order, payment, ticket, and check-in transitions are explicit and idempotent. |
| NFR-7 | Inventory is protected by database transactions and constraints. |
| NFR-8 | Secrets are supplied by environment/secret storage and never committed. |
| NFR-9 | The API validates all untrusted input and applies authorization at the server boundary. |
| NFR-10 | Critical failures are observable via structured logs and actionable job/alert states. |

> **Approved multi-asset extension, activation gated (ADR-0011, 2026-12-17).**
> NFR-4 is extended to "integer base units" (shannons for CKB, the asset's
> smallest unit for a UDT) and NFR-1 covers allow-listed UDTs on testnet once a
> UDT asset is registered and V13 passes. Native CKB remains the default and
> only enabled asset until then; no ticket contract deployment is needed.
| NFR-11 | The demo can run on a single long-lived server with PostgreSQL and a publicly reachable Hosted LSP. |
| NFR-12 | Privacy: on-chain data and logs contain no attendee names, emails, or other PII. |

## 6. MVP constraints and explicit exclusions

Included constraints:

- One ticket per order.
- A single Reune merchant and a single demo event for the judged demo; the data
  model supports multiple events and ticket types.
- Native CKB remains the default and only enabled payment asset in the MVP; no
  RGB++, fiat, or mainnet. **Approved but activation-gated:** ADR-0011
  (2026-12-17) permits an operator-controlled testnet UDT allow-list alongside
  CKB with no new ticket contract deployment or change. `UDT_ENABLED` stays
  `false` and no UDT may be enabled until the asset is selected/registered and
  V13 validation passes. See `docs/architecture/multi-asset-payments.md`.
- One Hosted LSP instance operated by Reune.
- Manual refunds only; no refund automation.
- Static QR token for check-in in the first increment; rotating QR is a proposed
  hardening step, not assumed.

Excluded (from `README.md` and approved directions):

- Mobile apps, fiat payments, payouts/revenue sharing, secondary market,
  auctions, loyalty, social features, advanced analytics/recommendations,
  multi-chain tickets, refund automation, microservices.

## 7. Assumptions

| ID | Assumption | Validation |
|---|---|---|
| A-1 | Fiber `v0.11.0-rc1` Hosted LSP is available on testnet. | Verified in `docs/lsp.md`; re-check at build time. |
| A-2 | A dedicated Reune merchant Fiber node can receive payments through ordinary Fiber routing. | A non-hosted payee follows ordinary routing (verified); end-to-end routability must be proven in Phase 0 (V4b). |
| A-3 | The merchant node can source enough inbound liquidity for the demo. | Inbound (`remoteBalance`) must come from a channel peer; source and amount must be validated (V4b). Do not assume LSP `remoteFundingAmount` applies to a standalone node. |
| A-4 | A browser wallet can sign the channel funding transaction and checkout intent. | JoyID via CCC can sign the frozen funding tx (verified in `fiber-wallet`); integration with the chosen SDK needs a spike (V3/V5). |
| A-5 | A custom non-transferable ticket type script can be built and deployed to testnet. | Standard CKB script tooling; must be built and tested. |
| A-6 | The attendee's wallet address is stable enough to receive a permanently bound ticket. | Product UX must confirm the address before issuance. |

## 8. Definition of done for the MVP

- A fresh attendee wallet can register, open a funded channel, and reach ready.
- A published event and ticket type are visible.
- An order reserves inventory and obtains a merchant invoice for the exact amount.
- The attendee pays; Reune verifies `Paid` from the merchant side.
- A non-transferable ticket Cell is committed to the attendee's lock.
- The ticket is displayed from chain-derived data and can be checked in once.
- A ticket can be cancelled/revoked with its inventory slot released, and a
  cancelled ticket is rejected at check-in.
- Payment failure, reservation expiry, duplicate requests, issuance failure, and
  scanner replay are handled and tested.
- Type checks, lint, build, and relevant automated tests pass.
- The demo can be reproduced from a documented runbook on testnet.

## 9. Open product decisions

1. Browser wallet and signing flow: JoyID via CCC is approved; the redirect/SDK
   resume spike must pass.
2. Static QR is approved for the MVP; rotating QR is future hardening.
3. Whether one ticket per order is acceptable for the demo (proposed: yes).
4. Late-payment policy is approved: keep the paid order, issue if inventory
   exists, otherwise `PAID_UNFULFILLED` and manual resolution.
5. Merchant receiver is a dedicated merchant Fiber node; the hosted-tenant
   fallback needs validation and approval (ADR-0001).
6. Hosting: single VPS with Docker Compose and TLS is preferred, subject to
   networking validation.
