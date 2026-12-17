# Payments Security and Operations

> Status: proposed. This document covers the operational and security
> consequences of Reune receiving Fiber payments. It is testnet-only for the MVP.

## 1. What "Reune receives payments" means

Reune operates a Hosted LSP and a dedicated merchant Fiber node. Attendees pay
Fiber invoices; the merchant node receives them and its inbound channel balance
increases. Reune is the merchant, not a custodian of attendee channel keys.

Important distinctions:

- **Merchant revenue** lands in a Fiber channel balance, not automatically in an
  on-chain wallet. Withdrawal requires cooperative close or on-chain settlement.
- **Attendee keys** remain client-side. The LSP holds tenant protocol identity
  keys but cannot sign attendee channel updates.
- **Merchant keys** live on the merchant node, not in the API or browser.
- **Settlement is not a webhook.** Reune verifies the merchant node invoice
  state. Browser success is advisory.
- **Testnet only.** No real money, no fiat, no payouts, no tax handling.

## 2. Threat model

| Threat | Example | Impact | Mitigation |
|---|---|---|---|
| Fake payment claim | Browser says `payInvoice` succeeded | Ticket issued without money | Verify merchant invoice `Paid`, amount, hash, currency; never trust client |
| Replay / duplicate event | Same `Paid` event delivered twice | Double issuance | Unique payment hash, order row lock, idempotent transition |
| Invoice substitution | Client changes amount/payee | Underpayment | Server creates invoice; client verifies terms; backend verifies hash/amount |
| Hold-invoice preimage leak | Preimage exposed in logs/API | Early settlement / privacy loss | Preimage only in merchant node/worker secret store (mode-dependent); never log/return it |
| Tenant token theft | XSS or shared device | Tenant RPC abuse, channel disruption | Encrypted SDK storage, short TTL, revoke on compromise, CSP, no token in URLs |
| Operator token theft | API compromise | Register/evict tenants, read LSP status | Private network, separate process/config, rotate keys, least privilege |
| Merchant signer theft | Merchant node/worker compromise | Merchant channel fund loss (testnet) | Isolated node + single worker, encrypted store, no copies, testnet key |
| Issuer key theft | API/issuer compromise | Attacker mints tickets / drains issuer wallet | Separate issuer process, encrypted secret, balance limits, monitoring |
| Unauthorized mint | Attacker mints a ticket Cell | Fake tickets | Type script requires issuer input; app verifies ledger/outpoint |
| Ticket transfer | Owner signs a transfer tx | Non-transferability broken | Type script rejects any spend of a ticket |
| QR forgery | Attacker crafts a QR | Free admission | Server-signed token, ticket state check, one-time redemption |
| QR replay/screenshot | Two people use one QR | Duplicate admission | Unique check-in constraint; rotating QR hardening |
| Unauthorized organizer | Non-approved wallet creates event/scans | Fraud/abuse | Organizer allowlist + server-side authorization |
| Inventory race | Two buyers reserve the last ticket | Oversell | Row lock + check constraint + idempotency |
| Payment/expiry race | Payment settles as reservation expires | Lost ticket or double release | Check invoice state before release; late-payment policy |
| SQL injection | Malicious event/order fields | Data breach | Parameterized queries/ORM, input validation |
| XSS | Stored event description | Token/key theft | Output encoding, CSP, sanitize rich text |
| CSRF | Cross-site order/check-in | Unauthorized action | SameSite cookies + CSRF token, or bearer tokens |
| DoS | Spam registrations/invoices | LSP exhaustion | Auth, rate limits, caps, queue backpressure |
| Sensitive logging | Tokens/preimages/signatures in logs | Credential leakage | Redaction, structured logging policy |
| RPC lie | Untrusted CKB/LSP endpoint | False verification | Trusted endpoints, cross-checks, confirmation rules |
| Reorg | Ticket Cell disappears | Invalid ticket | Wait for confirmations; reconcile; retry |

## 3. Custody, liquidity, and accounting

### 3.1 Custody

- Reune holds merchant **node** keys and the CKB issuer key. These are operational
  hot keys on testnet.
- Reune does not hold attendee channel signing keys or wallet keys.
- The merchant worker holds the node RPC credential and PostgreSQL-backed SDK
  state, but not the node's private keys.
- The LSP operator can register/evict tenants and control availability. This is
  a service-level trust, not custody of attendee funds.
- The merchant node's signing state must exist in exactly one place. Running two
  nodes against the same keys, or restoring an older state, can cause MuSig2
  nonce reuse and expose channel keys. The worker must be a single writer.

### 3.2 Liquidity

- Inbound liquidity is a finite resource. Track `remoteBalance` per merchant
  channel; stop invoice creation before it is exhausted.
- Outbound liquidity is needed for refunds/manual sends; keep a small buffer.
- On-chain balance is not Fiber liquidity until funded and confirmed.
- Replenishment is manual in the MVP. Document the operator action and expected
  downtime.

### 3.3 Accounting

Record per payment:

- order id, payment hash, invoice, amount shannons, currency `Fibt`;
- merchant invoice status transitions with timestamps;
- fee (if reported), settled time, raw status;
- ticket issuance tx hash and outpoint;
- refund/incident notes if any.

Reconcile the order ledger against merchant invoice records. Do not use the
browser's payment record as the accounting source. For testnet, no fiat value is
recognized.

> **Approved multi-asset extension, activation gated (ADR-0011, 2026-12-17).**
> Record `asset_id`, `amount_units`, network currency, and the canonical UDT type
> script instead of a single shannon amount. Reconcile and refund per asset;
> never convert silently between assets. Testnet allow-listed UDTs require no new
> ticket contract deployment/change; keep native CKB as default and UDTs disabled
> (`UDT_ENABLED=false`) until V13 passes and an asset is registered/enabled. See
> `docs/architecture/multi-asset-payments.md` §9–§10.

### 3.4 Finality and refunds

- Fiber payment success is only final at the merchant-side `Paid` state.
- A settled payment is not automatically reversible. Refunds are manual and out
  of scope.
- If issuance fails after payment, the obligation remains; retry and alert. Do
  not charge again.

## 4. Key management

| Key | Location | Access | Rotation | Compromise response |
|---|---|---|---|---|
| LSP Biscuit operator private key | API secret store | API only | Generate new keypair; revoke old tokens | Rotate, revoke tenant tokens, audit tenants |
| LSP tenant tokens | Client SDK store | Attendee tenant only | 30-day TTL; re-register | Revoke tokens; re-register |
| Merchant node root/channel keys | Merchant node data dir / encrypted secret store | Merchant node only | New node/channel if compromised | Stop node, force-close/recover, rotate, investigate |
| Merchant node RPC credential | Merchant worker secret store | Worker only | Rotate with node config | Rotate; restart worker |
| Merchant SDK root key | Secret manager (external) | Merchant worker only | Rotate with record re-encryption | Re-encrypt records; investigate |
| CKB issuer key | Issuer process secret | Issuer only | New key + type script issuer hash | Stop issuance, rotate, migrate/mark affected tickets |
| Session secret | API secret store | API only | Rotate; invalidate sessions | Rotate, force re-login |
| QR signing secret | API secret store | API only | Version tokens; rotate | Rotate; old tokens invalid |
| Database credentials | Secret store | Per-process role | Rotate | Rotate; audit access |

Rules:

- No key in the repository, client bundle, logs, or error messages.
- Use distinct secrets per process and per environment.
- Encrypt merchant signing state at rest; test restore in a safe environment.
- Testnet keys only. Do not reuse them on mainnet.

## 5. Authorization boundaries

- Wallet session authenticates the attendee. The checkout intent binds the
  recipient address and amount.
- Organizer routes require an active `organizer_wallets` entry and a wallet
  session; do not rely on UI hiding.
- Scanner routes require an organizer session; the QR token is not sufficient by
  itself.
- Tenant registration requires a wallet session; the API verifies the session
  before calling the operator RPC.
- Internal merchant/issuer APIs require a shared secret or mTLS and bind to
  loopback/private interfaces.
- The LSP operator RPC is never exposed to the internet.

## 6. Rate limits and abuse controls

| Surface | Limit | Purpose |
|---|---|---|
| `POST /auth/challenge` | per IP + address | Prevent nonce spam |
| `POST /fiber/tenant` | per user + IP | Prevent tenant exhaustion (`max_active_tenants`) |
| `POST /orders` | per user + event | Prevent inventory hoarding |
| `POST /orders/:id/invoice` | per order | Prevent invoice spam |
| `POST /check-in` | per scanner + event | Prevent brute force |
| `GET /events` | per IP | Basic DoS protection |
| Internal APIs | per caller | Prevent runaway retries |

Add a per-user active-order cap and reservation expiry. Consider a small proof of
work or captcha only if abuse is observed; not required for the demo.

## 7. Incident runbooks

### 7.1 Payment paid, ticket issuance failed

1. Confirm order `PAID` and payment `PAID`; do not collect again.
2. Inspect the issuance attempt and issuer balance/RPC.
3. Requeue `ISSUE_TICKET` with the stored signed tx if still valid; otherwise
   rebuild only after proving the old tx invalid.
4. If exhausted, mark `ISSUANCE_FAILED`, alert, and resolve manually. For
   testnet, a manual refund may be appropriate; record it.

### 7.2 Merchant worker or node offline

1. Restart the worker with the same PostgreSQL storage; do not start a second
   worker. The merchant node restarts from its persistent data directory.
2. Query non-terminal invoices through the node; if `Paid`, proceed with verified
   issuance; if `Received` on a hold invoice, verify channel/chain state and
   settle; if terminal, map it.
3. If the deadline passed and the invoice is still `Open`, cancel it and release
   the reservation; do not issue.
4. Check whether the payment was buffered, failed, or refunded at the Fiber
   layer, and reconcile the order ledger.

### 7.3 Channel force-close

1. Stop accepting new invoices on that channel.
2. Reconcile in-flight payments and tickets.
3. Open a new channel; update merchant channel selection.
4. Verify the on-chain refund/settlement and update accounting.

### 7.4 Issuer balance low

1. Pause new ticket issuance; keep payment verification running.
2. Fund the issuer wallet on testnet.
3. Resume jobs; confirm no duplicate issuance.

### 7.5 Tenant token or operator key compromised

1. Revoke tenant tokens (`lsp_revoke_tenant_tokens`) or rotate the Biscuit key.
2. Re-register affected tenants with fresh proofs.
3. Audit registrations, invoices, and payments for anomalies.
4. Rotate related secrets and notify the operator.

### 7.6 QR fraud or duplicate check-in

1. Reject the second scan; preserve the check-in record.
2. Escalate to the organizer; do not override without a documented procedure.
3. If systematic, rotate the QR signing secret and shorten token TTL.

### 7.7 Database failure

1. Stop accepting writes; surface `INTERNAL`/retry.
2. Restore from backup if necessary; reconcile orders/payments/tickets against
   merchant and CKB records.
3. Never re-issue a ticket solely because the DB lost its state; verify chain and
   merchant records first.

## 8. Monitoring and alerts

Minimum dashboards:

- Orders by state; payments by state; tickets by state; check-ins.
- Merchant worker heartbeat, merchant node RPC health, signer lock, channel
  readiness, local/remote balance.
- LSP tenant count, pending deliveries, auth failures.
- Issuer balance, pending confirmations, failed attempts.
- Job queue depth and dead jobs.

Alert conditions:

- `PAID` order with no ticket after 60 seconds.
- Merchant worker heartbeat missing > 30 seconds or merchant node RPC down.
- Remote balance below the highest ticket price.
- Issuer balance below the cost of remaining inventory.
- Any `DEAD` job.
- Repeated invoice creation failures or LSP auth errors.
- Unexpected ticket spend attempt (if observable) or duplicate outpoint.

## 9. Privacy and logging

- Do not log wallet signatures, preimages, private keys, tenant tokens, operator
  tokens, or full invoice strings if they contain sensitive hints.
- Hash or truncate addresses in logs where full values are unnecessary.
- On-chain data contains no PII. Off-chain data is limited to wallet address,
  order/payment/ticket records, and check-in time.
- Define a retention policy; purge auth challenges and idempotency keys. Keep the
  financial ledger for the judging period and any required audit window.

## 10. Mainnet readiness gap

Do not treat this architecture as mainnet-ready. Before real money:

- Replace testnet hot keys with a custody/KMS/HSM design and separation of duties.
- Add production signer event delivery, fenced signer sessions, and durable
  watchtower operations.
- Implement automated reconciliations, refunds, dispute handling, and accounting.
- Perform a security audit of the LSP deployment, merchant storage, ticket
  script, and web wallet integration.
- Review legal/regulatory, tax, and terms-of-service obligations for receiving
  payments and issuing transferable-value assets.
- Load-test concurrency, liquidity exhaustion, and failure recovery.
- Decide whether a hosted LSP is the right long-term trust model for attendee
  channel keys and tenant registration, and whether an audited dual-authority
  ticket lock is needed for on-chain lifecycle.
