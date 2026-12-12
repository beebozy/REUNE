# Reune

**Discover events. Pay with Fiber. Own your ticket on CKB.**

Reune is a web-first event discovery and ticketing platform that connects event organizers and attendees through crypto-native payments and verifiable digital tickets.

Built for the CKB and Fiber Network ecosystem, Reune aims to make event ticket purchases possible through the Fiber payment network, with tickets represented as verifiable assets on the Nervos CKB blockchain.

> **Project status:** Early development — architecture and technical validation phase.

---

## 1. The Problem

Event ticketing platforms often introduce friction for both organizers and attendees.

- Attendees face fragmented event discovery and ticket purchasing experiences.
- Organizers have limited control over ticket distribution and verification.
- Digital tickets can be difficult to independently verify.
- Crypto-native event payments are not always integrated into practical ticketing workflows.
- Ticket issuance, payment confirmation, and check-in are often disconnected processes.

Reune explores how decentralized payment infrastructure and blockchain-based ticket ownership can improve this experience.

## 2. Our Approach

Reune combines three core capabilities:

1. **Event discovery:** Attendees can discover events and browse available tickets through a web application.
2. **Fiber payments:** Attendees pay for tickets through the Fiber Network, with Hosted LSP infrastructure helping reduce the need for attendees to operate their own Fiber nodes.
3. **CKB-backed tickets:** After payment is successfully verified, Reune issues a digital ticket represented by a CKB Cell.

The goal is a straightforward experience: discover an event, purchase a ticket, and receive a verifiable digital ticket.

## 3. Hackathon MVP

The initial version will focus on proving the complete payment-to-ticket lifecycle.

### Essential features

- Event listing and event details.
- Basic organizer event creation.
- Ticket types, prices, and available inventory.
- Ticket reservation with expiration.
- Wallet connection and payment authorization.
- Fiber Network payment integration.
- Hosted LSP integration, subject to technical validation.
- Independent payment settlement verification.
- CKB ticket issuance and ownership verification.
- Attendee ticket display.
- Basic QR-based ticket check-in.

### Explicitly out of scope for the initial MVP

To avoid overshooting, the following are not initial development priorities:

- Native iOS and Android applications.
- Fiat payments and fiat on/off-ramps.
- Complex organizer payout and revenue-sharing systems.
- Secondary ticket marketplaces.
- Ticket auctions and speculative trading.
- Loyalty programs and reward systems.
- Social networking and event communities.
- Advanced analytics and recommendation engines.
- Multi-chain ticket support.
- Complex refund automation.
- Large-scale microservices infrastructure.

These may be considered after the core product has been demonstrated.

## 4. Core Purchase Flow

The intended purchase lifecycle is:

1. An attendee discovers an event.
2. The attendee selects a ticket.
3. Reune creates an order and temporarily reserves ticket inventory.
4. The backend creates or obtains a Fiber payment request.
5. The attendee authorizes the payment using a compatible wallet and signer.
6. Fiber processes and settles the payment.
7. Reune independently verifies the final payment status.
8. Reune issues the corresponding ticket on CKB.
9. The backend verifies ticket issuance.
10. The attendee receives the ticket in the web application.

**Important:** A payment being initiated or marked pending does not mean it has settled. Reune must verify settlement before issuing a ticket.

Payment success and ticket issuance are separate operations. If payment succeeds but CKB issuance fails, the order must remain paid and enter a recoverable issuance state. The attendee must not be charged again simply because ticket issuance needs to be retried.

## 5. Technology Direction

The following is the intended architectural direction, not a final commitment to every library or framework.

| Component | Direction |
|---|---|
| Client | Web application |
| Backend | Modular monolith |
| Database | PostgreSQL |
| Payment network | Fiber Network |
| Payment infrastructure | Hosted LSP |
| Blockchain | Nervos CKB |
| Ticket representation | CKB Cell |
| Wallet integration | Compatible wallet and signer integration |
| Check-in | Web-based QR scanner |

Specific frameworks, SDKs, libraries, and infrastructure choices must be validated before implementation.

## 6. Architectural Principles

Development should follow these principles:

- **Blockchain where it adds value:** Use CKB for verifiable ticket identity and ownership, not for every application operation.
- **Payment correctness:** Never issue tickets based solely on an unverified payment notification.
- **User-controlled authorization:** Do not collect or store attendee private keys on the backend.
- **Reliable state transitions:** Orders, payments, reservations, and tickets must have explicit lifecycle states.
- **Idempotency:** Retried requests and blockchain operations must not create duplicate orders, charges, or tickets.
- **Recoverability:** Handle network failures, payment delays, transaction failures, and interrupted ticket issuance.
- **Minimal complexity:** Prefer a modular monolith over premature microservices.
- **Future compatibility:** Keep backend APIs reusable by future mobile applications.
- **Privacy:** Do not put attendee personal information on-chain.

## 7. Product Scope and Development Priorities

Implementation should follow this order:

| Phase | Focus | Expected outcome |
|---|---|---|
| 1 | CKB ticket prototype | Demonstrate ticket issuance and ownership verification. |
| 2 | Fiber + Hosted LSP prototype | Demonstrate a successful testnet payment. |
| 3 | Payment-to-ticket orchestration | Connect verified payment settlement to CKB ticket issuance. |
| 4 | Web checkout | Allow an attendee to purchase a ticket through the web application. |
| 5 | Event management and discovery | Allow organizers to create events and attendees to discover them. |
| 6 | Ticket display and check-in | Display issued tickets and verify entry through QR scanning. |

The first priority is to prove that Fiber payment and CKB ticket issuance work together. Building extensive event-management features before validating this integration is discouraged.

## 8. What Reune Is Not

Reune is not intended to become a general-purpose social network, a full event operations suite, or a multi-chain NFT marketplace during the hackathon.

The MVP should demonstrate one complete and reliable experience:

**An attendee pays for an event ticket through Fiber and receives a verifiable ticket on CKB.**

Features that do not directly support this experience should be postponed.

## 9. Development Guidelines

Before implementing a significant feature:

1. Read `AGENTS.md`.
2. Review the relevant architecture documentation.
3. Identify dependencies and technical assumptions.
4. Confirm that the feature belongs within the MVP scope.
5. Propose an implementation plan before making significant changes.
6. Implement and test the smallest complete increment.

Do not introduce new frameworks, services, dependencies, or major architectural patterns without explaining why they are necessary.

Do not invent Fiber SDK methods, Hosted LSP capabilities, or CKB script behavior. Verify integrations against their actual documentation and implementation.

## 10. Repository Structure

The repository will evolve toward the following structure:

```text
reune/
├── AGENTS.md
├── README.md
├── docs/
│   ├── product/
│   │   └── requirements.md
│   ├── architecture/
│   │   ├── system-overview.md
│   │   ├── component-architecture.md
│   │   ├── ckb-ticket-design.md
│   │   ├── fiber-payment-design.md
│   │   ├── ticket-purchase-flow.md
│   │   └── database-design.md
│   ├── adr/
│   └── implementation/
│       └── roadmap.md
└── src/
    └── ...
```

This is a proposed structure. Do not create application directories or install dependencies until the architecture has been reviewed and approved.

## 11. Current Status

Reune is currently in the planning and technical validation phase.

The immediate goals are:

- Validate CKB ticket representation and lifecycle.
- Validate Fiber payment integration through Hosted LSP.
- Establish the payment-to-ticket architecture.
- Agree on the minimum viable web application.
- Begin implementation only after the architecture is reviewed.

---

## Vision

Reune aims to make discovering events, paying for tickets, and proving ticket ownership feel like one connected experience — powered by Fiber and Nervos CKB.# REUNE
