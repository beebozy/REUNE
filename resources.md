# Fiber Network Product Hackathon — Dev Resources

> Curated from the official announcement:
> https://talk.nervos.org/t/show-me-the-use-case-fiber-network-product-hackathon-announcement/11371
> Fetched: 2026-12-09

## Hackathon at a glance

| Item | Detail |
| --- | --- |
| Name | Show Me the Use Case: Fiber Network Product Hackathon |
| Dates | 4–18 December (2 weeks, all deadlines UTC) |
| Submissions close | Friday 18 December, 23:59 UTC |
| Platform | CKBoost |
| Prize pool | $20,000 (+ up to $20 AI tooling allowance per successful submission) |
| Goal | Build a user-facing product on Fiber Network that solves a real problem for a clearly defined audience |
| Rules | New projects only; infrastructure-focused projects not eligible; code may stay closed but must be shared privately with judges |
| Focus areas | Regional/cross-border payments, merchant checkout, gaming/digital goods, social payments, metered/pay-as-you-go services |

### Event & registration links

- Announcement thread: https://talk.nervos.org/t/show-me-the-use-case-fiber-network-product-hackathon-announcement/11371
- CKBoost (registration & quests): https://ckboost.netlify.app/
- Hackathon campaign page: https://ckboost.netlify.app/campaign/0x279c0e333974713deec12ddb210bb787ae07ae54b884cbc141d26fe9f03ca450
- Build on CKB Telegram (main support channel): https://t.me/+FpFa74ubID4xNzg0
- Previous Fiber Infrastructure Hackathon: https://talk.nervos.org/t/gone-in-60ms-fiber-network-infrastructure-hackathon-announcement

---

## Core websites

| Resource | Link |
| --- | --- |
| Fiber Network (home / docs / showcase) | https://www.fiber.world/ |
| Fiber docs | https://www.fiber.world/docs |
| Fiber showcase ("Awesome Fiber") | https://www.fiber.world/showcase |
| Nervos CKB | https://www.nervos.org/ |
| CKB docs | https://docs.nervos.org/ |
| BlockDev (business advisory partner) | https://x.com/blockdev_org |

## CKB learning & docs

- Introduction to Nervos CKB: https://docs.nervos.org/docs/ckb-fundamentals/nervos-blockchain
- How CKB Works (incl. Quick Start & dApp tutorials): https://docs.nervos.org/docs/getting-started/how-ckb-works
- AI resources & training tools: https://docs.nervos.org/docs/ai-agents/ai-resource
- Learning CKB — 24 lessons across 5 phases: https://website-sooty-chi-72.vercel.app/lessons
- Learn CKB in 45 minutes: https://github.com/truthixify/learn-ckb-in-45-minutes
- CKB testnet faucet (Nervos Pudge Faucet): https://faucet.nervos.org/

## Fiber documentation (key sections)

Base: https://www.fiber.world/docs

- How it works: https://www.fiber.world/docs/how-it-works
- Quick start — basic transfer: https://www.fiber.world/docs/quick-start/basic-transfer
- Quick start — stablecoin transfer: https://www.fiber.world/docs/quick-start/transfer-stablecoin
- Quick start — multi-hop transfer: https://www.fiber.world/docs/quick-start/multi-hop-transfer
- Quick start — network resources: https://www.fiber.world/docs/quick-start/network-resources
- Build — toolchain overview: https://www.fiber.world/docs/build/toolchain
- Build — interactive tutorials (highly recommended): https://www.fiber.world/docs/build/interactive-tutorials
- Operate — config reference: https://www.fiber.world/docs/operate/config-reference
- Operate — hosted LSP: https://www.fiber.world/docs/operate/hosted-lsp
- Operate — backup: https://www.fiber.world/docs/operate/backup
- Operate — connect nodes: https://www.fiber.world/docs/operate/connect-nodes
- API reference: https://www.fiber.world/docs/api-reference
- FAQ / troubleshooting: https://www.fiber.world/docs/faq/troubleshooting
- Glossary: https://www.fiber.world/docs/res/glossary
- Cheat sheet: https://www.fiber.world/docs/res/cheat-code
- Light paper: https://www.fiber.world/docs/res/light-paper
- High-level overview: https://www.fiber.world/docs/res/high-level
- Payment channel internals: https://www.fiber.world/docs/res/payment-channel
- P2P messaging: https://www.fiber.world/docs/res/p2p-message
- Gossip protocol: https://www.fiber.world/docs/res/gossip-protocol
- Cross-chain HTLC: https://www.fiber.world/docs/res/cross-chain-htlc

## Hosted LSP (Lightning Service Provider)

> Fiber's LSP is a **Lightning Service Provider** (not a Language Server Protocol server). A single `fnn` process runs the LSP: a public trampoline node plus private channels for registered wallets. Wallets keep their signing keys and don't need to run an always-on Fiber node.

**Status:** first shipped in `v0.11.0-rc1` — **devnet/testnet only, not mainnet**. The stable `v0.10.1` release does **not** include Hosted LSP.

### LSP docs

- Hosted LSP concept (wallet flow, offline behavior, limits): https://www.fiber.world/docs/concept/liquidity/hosted-lsp
- Run a Hosted LSP (node setup, config, tenant registration): https://www.fiber.world/docs/operate/hosted-lsp
- Build a wallet with Hosted LSP (Rust signer SDK + JSON-RPC): https://www.fiber.world/docs/build/sdk/hosted-lsp
- Biscuit authentication (RPC tokens/permissions): https://www.fiber.world/docs/concept/security/biscuit-auth
- Watchtower (chain monitoring while offline): https://www.fiber.world/docs/concept/security/watchtower
- Understanding Fiber liquidity: https://www.fiber.world/docs/concept/liquidity/overview
- Liquidity Concept Labs (deterministic simulations): https://www.fiber.world/docs/concept/liquidity/concept-labs
- JavaScript SDK: https://www.fiber.world/docs/build/sdk/js
- WASM node: https://www.fiber.world/docs/build/sdk/wasm-node
- Community SDKs: https://www.fiber.world/docs/build/community-sdk

### LSP source & reference

- Hosted LSP guide (repo): https://github.com/nervosnetwork/fiber/blob/v0.11.0-rc1/docs/lsp.md
- LSP SDK crate README (client verification, security checklist): https://github.com/nervosnetwork/fiber/blob/v0.11.0-rc1/crates/fiber-lsp-sdk/README.md
- LSP RPC reference (`lsp_*` methods): https://github.com/nervosnetwork/fiber/blob/v0.11.0-rc1/crates/fiber-lib/src/rpc/README.md#lsp
- External funding guide: https://github.com/nervosnetwork/fiber/blob/v0.11.0-rc1/docs/external-funding.md
- Trampoline routing spec: https://github.com/nervosnetwork/fiber/blob/v0.11.0-rc1/docs/specs/trampoline-routing.md
- LSP SDK agent tests: https://github.com/nervosnetwork/fiber/tree/v0.11.0-rc1/tests/fiber-lsp-sdk-agent
- Hosted LSP PR (merged into `develop`): https://github.com/nervosnetwork/fiber/pull/1623
- Release `v0.11.0-rc1` (first with LSP): https://github.com/nervosnetwork/fiber/releases/tag/v0.11.0-rc1
- Release `v0.10.1` (stable, no LSP): https://github.com/nervosnetwork/fiber/releases/tag/v0.10.1
- Biscuit auth docs: https://www.biscuitsec.org/ · CLI: https://doc.biscuitsec.org/usage/command-line

SDK dependency (Rust):

```toml
[dependencies]
fiber-lsp-sdk = { git = "https://github.com/nervosnetwork/fiber.git", tag = "v0.11.0-rc1" }
fiber-types = { git = "https://github.com/nervosnetwork/fiber.git", tag = "v0.11.0-rc1" }
fiber-json-types = { git = "https://github.com/nervosnetwork/fiber.git", tag = "v0.11.0-rc1" }
```

### LSP quick facts

- Enable `lsp` in both `services` and `rpc.enabled_modules`; build with `--features lsp` if compiling from source.
- Requires `rpc.biscuit_public_key` + `rpc.biscuit_private_key_path` (generate with `biscuit keypair`). Keep the built-in watchtower enabled.
- Key config limits: `max_active_tenants` (default 64), `max_pending_deliveries` (1024), `max_pending_deliveries_per_tenant` (64), `max_buffer_duration_ms` (default waits up to 24h).
- Tenant registration: `lsp_register_tenant`; status: `lsp_get_status`; list: `lsp_list_tenants`; payment lookup: `lsp_get_payment_delivery`.
- Permissions are Biscuit grants: `read("lsp")` / `write("lsp")`; tenant tokens can't call operator methods.
- **Pitfall:** the wallet must reconnect and sign before the time-lock deadline. "Pending" ≠ paid; reopening a wallet does not restart an already-timed-out payment.

### Community LSP projects

| Project | Description | Link |
| --- | --- | --- |
| fiber-lsp-sdk (Peersyst) | TypeScript LSP SDK | https://github.com/Peersyst/fiber-lsp-sdk |
| fiber-lsp-sdk-ts (joii2020) | TS SDK + `fiber-lab` experiments | https://github.com/joii2020/fiber-lsp-sdk-ts · https://github.com/joii2020/fiber-lab |
| fiber-lsp-kit (calledAdo) | TypeScript LSP toolkit | https://github.com/calledAdo/fiber-lsp-kit |
| cellula-lsp-gateway (LusoCryptoLabs) | Gateway in front of a Fiber LSP: one hosted balance per wallet, with fees/limits (Python) | https://github.com/LusoCryptoLabs/cellula-lsp-gateway |
| FiberFill (David-Pjs) | On-demand inbound liquidity (LSP) toolkit | https://github.com/David-Pjs/fiberfill |
| studio-lsp (chukwuma619) | Liquidity service that opens a private CKB channel when a Fiber Studio wallet has no inbound channel | https://github.com/chukwuma619/studio-lsp |

> These are community/third-party and not officially vetted — check freshness and security before relying on them.

## Fiber tutorials, demos & learning material

- Fiber Storybook — "Pico's Airport Journey" (explains Fiber conceptually): https://talk.nervos.org/t/fiber-storybook-explaining-fiber-through-pico-s-airport-journey/
- Fiber Hackathon docs (resources, onboarding, tutorials): https://github.com/RetricSu/fiber-hackathon-docs/tree/master
- Fiber docs repo (source + examples): https://github.com/nervosnetwork/fiber-docs
- Demo — Charge as you go (EV charging on Fiber): https://talk.nervos.org/t/charge-as-you-go-running-fiber-network-inside-an-ev-charging-scenario-fiber-network/
- Demo — Fiber Chat (decentralized social): https://talk.nervos.org/t/fiber-chat-a-decentralized-social-demo-based-on-fiber-network/

## Core repos & tooling

- Fiber node (main repo): https://github.com/nervosnetwork/fiber
- Fiber SDK (JS/CCC integration PR): https://github.com/ckb-devrel/ccc/pull/194
- Fiber Pay — AI-friendly payment CLI: https://github.com/RetricSu/fiber-pay · npm: https://www.npmjs.com/package/@fiber-pay/cli
- Fiber Agent (Bun.js server & CLI): https://github.com/Keith-CY/fiber-agent
- Fiber Studio — desktop app to run a node, manage channels, send/receive payments: https://github.com/chukwuma619/fiber-studio · https://getfiberstudio.com
- Fiber Demo Startup — local all-in-one dev environment (Docker): https://github.com/Officeyutong/fiber-demo-startup
- Fiber Quickstart fork/guide: https://github.com/HappySonnyDev/fiber-demo-startup/tree/demo
- Fiber Node Installer: https://github.com/tecmeup123/fiber-node-installer
- SliceStream — desktop non-custodial operator console: https://github.com/qrwd/SliceStream

## Fiber project showcase (open-source demos to learn from)

Source: https://www.fiber.world/showcase

### Apps & Demos

| Project | Description | Links |
| --- | --- | --- |
| Fiber Dashboard | Real-time dashboard for Fiber network structure and activity | https://github.com/nervosnetwork/fiber-dashboard · https://dashboard.fiber.channel/ |
| Fiber Audio Player | Self-hosted podcast/audio app with per-second micropayments | https://github.com/RetricSu/fiber-audio-player · https://fiber-audio-player.vercel.app/ |
| Fiber Link | Community tipping and micropayment layer / plugin | https://github.com/Keith-CY/fiber-link/tree/main · https://fiberlink.me/ |
| Echo | Visual/sonic demo making Fiber network liveness perceptible | https://github.com/yfeng2824/echo · https://echo-web-eight-alpha.vercel.app/ |
| Fiber Checkout | Checkout/payment flow for accepting Fiber payments | https://github.com/salmansarwarr/Fiber-checkout · https://fiber-checkout.vercel.app/ |
| Fiber L402 | Paid-reading blog using Fiber + L402-style access control | https://github.com/RetricSu/fiber-l402 · https://fiber-l402-web.vercel.app/ |
| Fiber Chat | Decentralized chat using Fiber payment records for messaging | https://github.com/chenyukang/fiber-chat |
| FiberQuest | Retro game powered by Fiber micropayments + Node.js client | https://github.com/toastmanAu/fiberquest |
| BlackBox | Merchant POS terminal concept (fiat + CKB L2/Fiber) | https://github.com/toastmanAu/blackboxdata-site |
| EV Charging | Usage-based EV charging simulation using Fiber micropayments | https://github.com/HappySonnyDev/fiber-charge-sim |
| Micro-payment Game | Phaser retro game using micropayments for rewards/continues | https://github.com/nervosnetwork/fiber-docs/tree/master/example/simple-game |
| Fiber Game | Trustless two-player game protocol (adaptor signatures, hold invoices) | https://github.com/quake/fiber-demo/tree/main/fiber-game |
| Fiber Escrow | Escrow trading system using hold invoices | https://github.com/quake/fiber-demo/tree/main/fiber-escrow |

### AI & Autonomous Payments

| Project | Description | Links |
| --- | --- | --- |
| Agent Pay | BTC-native payment protocol for AI agent economies | https://github.com/alefnt/AgentPay |
| FiberAgentPay | DCA, streaming payments, agent-to-agent commerce | https://github.com/Jeremicarose/FiberAgentPay |
| Fiber Pilot | MCP-connected agent for liquidity, routing, channel optimization | https://github.com/RaheemJnr/fiber-pilot |
| Fiber402 | Autonomous wallet agent paying for on-chain data via x402 | https://github.com/David-Pjs/fiber402 |
| Omniflow | Agentic workflow app with Fiber channel + invoice support | https://github.com/FadhilMulinya/Omniflow |
| PactAgent | Agent-based payment agreements with escrow/routing | https://github.com/Ajayfrizzy/pactagent · https://www.pactagent.online |
| CKB Alpha Agent | Token-analysis AI agent accepting Fiber micropayments | https://github.com/JouahriAli/Ckb-alpha-agent |

### Dev Tools & Tutorials

| Project | Description | Links |
| --- | --- | --- |
| Fiber Simulator | Educational visual network simulator | https://github.com/chenyukang/fiber-world/blob/main/simulate.html · https://fiber-world.vercel.app/simulate.html |
| Fiber WASM Demo | Browser demo of Fiber via WASM | https://github.com/officeyutong/fiber-wasm-demo · https://fiber-wasm-demo.vercel.app/ |
| Python Testnet Demo | Step-by-step Python tutorial against Fiber Testnet | https://github.com/gpBlockchain/ckb-fiber-testnet-demo |
| Python Integration Tests | Python integration suite for Fiber Devnet | https://github.com/cryptape/ckb-py-integration-test/tree/fiber/test_cases/fiber/devnet |

### Testing & QA

| Project | Description | Links |
| --- | --- | --- |
| E2E Tests with Bruno | Bruno E2E request examples from the main Fiber repo | https://github.com/nervosnetwork/fiber/tree/v0.9.1/tests/bruno/e2e |
| Performance Testing | JMeter load/performance samples | https://github.com/gpBlockchain/fiber-jmeter-sample.git |
| Stability Testing | Scripts for stability/endurance checks | https://github.com/sunchengzhu/fiber-stability-test-nodes |

## Registration-week talks (video)

| Talk | Speaker | Link |
| --- | --- | --- |
| Building a Successful Blockchain Startup | Markus Liman Rahardja (CEO, BRI Venture) | https://youtu.be/-06aWaIQ04c |
| Introduction to CKB Development | RetricSu (CKB DevRel) | https://youtu.be/qteVuDGQbTc |
| Introduction to Fiber Network and Hosted LSP | jjy (CKB Dev) | https://youtu.be/e_rr0K62XxY |
| What Makes a Startup Investable? | Alvin Evander (MDI Ventures) | https://youtu.be/UeVrk3Q4Zg0 |

---

## Practical build notes

- **LSP:** Fiber LSP infrastructure is available to use, but there is **no shared public LSP service** for this hackathon. Run the LSP locally or on your own public server (see the [Hosted LSP section](#hosted-lsp-lightning-service-provider)).
- **Submission format:** hosted product interface + video demo showing Fiber-connected functionality. Functional demos are required; written proposals alone do not qualify.
- **Deliverables:** project summary; target audience, market research, PMF, acquisition strategy; team; hosted interface; video; technical breakdown of Fiber usage; roadmap + GTM; AI allowance claim if used.
- **Judging:** functional completeness, UX/user flow, relevance to Fiber/CKB, technical soundness, user friendliness, market viability, documentation, practical usefulness, potential for further development.
- **AI usage:** allowed, but review/test everything; unedited AI-generated submissions score poorly.
- **Mobile wallets:** hosted LSPs help with connectivity/background limits; the wallet keeps signing keys and must reconnect before the time-lock deadline to sign.

## Business / go-to-market references

- BlockDev advisory partner: https://x.com/blockdev_org
- BRI Venture / MDI Ventures context is covered in the registration-week talks above.
- Key investor lens: team, market, solution, monetisation, traction, defensibility.
