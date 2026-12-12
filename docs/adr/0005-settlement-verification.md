# ADR-0005: Settlement Verification and Paid/Issued Separation

- Status: **Approved** (principle); implementation proposed
- Date: 2026-12-09

## Context

A Fiber payment can be pending, held, failed, or settled. The browser can report
success, but the backend must not trust it. Fiber has no guaranteed webhook in
the Hosted LSP implementation.

## Decision

Verify settlement from the **merchant-side invoice state**:

- require invoice status `Paid`;
- verify payment hash, amount, and currency against the order;
- optionally require the merchant SDK's incoming record `complete === true` with
  status `Paid`;
- never treat `Received`, `Inflight`, a browser callback, or a user-supplied
  transaction hash as payment.

Keep payment state and ticket issuance state separate. A paid order whose
issuance fails remains paid and retries without a second charge.

## Alternatives considered

1. **Trust the payer SDK `Success`.** Insufficient; payer-side state is not
   receive-side settlement.
2. **Trust a webhook.** No guaranteed production webhook; do not build on it.
3. **Watch CKB only.** Fiber payment settlement is not a CKB transaction in this
   flow.
4. **Poll only.** Acceptable as a backstop, but event subscription improves
   latency. Use both.

## Consequences

- The merchant worker must be online to settle and to answer status queries.
- The backend needs a reconciliation job for missed events and restarts.
- Every transition must be idempotent: unique payment hash, order row lock, and
  one ticket identity.
- The merchant's invoice/payment record is the accounting source; browser state
  is advisory.
- Invoice expiry and reservation expiry must be coordinated to avoid releasing
  inventory while settlement is still possible.
