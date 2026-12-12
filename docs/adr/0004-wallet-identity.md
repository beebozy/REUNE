# ADR-0004: Wallet-Based Identity and Organizer Allowlist

- Status: **Approved** (JoyID via CCC is the approved wallet path, pending a
  redirect-signing stability spike)
- Date: 2026-12-09
- Updated: 2026-12-09 (JoyID/CCC approval; CKB vs Fiber key separation)

## Context

Reune needs attendee and organizer identity without collecting passwords or
email. Ticket ownership is a CKB address, and organizer actions are sensitive.

## Decision

Use wallet-based identity for all actors:

- The client requests a nonce; the wallet signs a domain-separated message; the
  backend verifies the signature against the claimed address and issues a
  session.
- A user record is keyed by the CKB lock hash, with the encoded address stored
  for display.
- Organizer event creation and scanning require an active entry in an
  `organizer_wallets` allowlist, checked server-side.
- Checkout requires a second wallet signature over a canonical intent that
  includes the recipient address, amount, and a nonce.
- No email/password, OAuth, or custodial account in the MVP.

**CKB vs. Fiber keys are separate domains.** The CKB wallet (JoyID via CCC) signs
login, checkout intent, and channel-funding inputs. The Fiber root signer and
channel keys are generated and stored by the browser Fiber SDK. Reune must never
conflate the two or treat a CKB wallet signature as authorization to move Fiber
channel funds (and vice versa).

## Alternatives considered

1. **Email/password.** Adds PII, reset flows, and credential risk; not needed.
2. **OAuth/social login.** Adds identity-provider dependency and does not bind
   the CKB owner.
3. **Backend-generated wallets.** Violates the user-controlled key principle.
4. **No organizer allowlist.** Any wallet could create events/scan; rejected.
5. **Embedded CKB wallet.** Rejected as a silent fallback; if JoyID is unstable,
   investigate another CCC-compatible signer first and get approval.

## Consequences

- Wallet UX is a first-class dependency. JoyID redirect signing is supported
  prior art (`fiber-wallet` + CCC) but the community-SDK resume flow needs a
  spike (validation V3/V5).
- Losing the wallet means losing access to the account and ticket; the ticket is
  non-transferable.
- Re-login with a different wallet creates a different user in the MVP; do not
  merge silently.
- Organizer onboarding is an operator action (seed/approve a wallet).
- Sessions need CSRF protection if cookie-based; use HttpOnly, SameSite, and a
  CSRF token.
