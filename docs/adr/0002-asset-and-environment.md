# ADR-0002: Payment Asset and Environment

- Status: **Approved**
- Date: 2026-12-09

## Context

The MVP needs a reliable Fiber payment asset and a safe environment for a
hackathon demo. Fiber supports native CKB and UDTs; the Hosted LSP is
devnet/testnet only in `v0.11.0-rc1`.

## Decision

Use **native CKB on testnet** only. Currency code is `Fibt`. All amounts are
integer shannons. No stablecoin, UDT, RGB++, or mainnet deployment in the MVP.

## Alternatives considered

1. **UDT/stablecoin payment.** Adds asset issuance, liquidity, and integration
   complexity; not needed to prove the flow.
2. **RGB++ or cross-chain assets.** Out of scope and unvalidated.
3. **Mainnet.** Hosted LSP is not mainnet-ready; real money adds legal,
   custody, and security obligations.

## Consequences

- Ticket prices are denominated in testnet CKB; there is no fiat value.
- Wallet/channel funding uses testnet CKB; faucets and test keys only.
- Fee budgeting is in shannons; the payer pays routing fees.
- Mainnet migration requires a separate decision, audit, and custody design.
- The data model stores `currency = 'Fibt'` so a future asset change is explicit,
  not implicit.
