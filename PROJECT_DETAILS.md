# Clink!: project details

These are notes for the CKBoost project-details quest and the final submission.

**Rewrite them in your own words before you submit.** The organizers say unedited AI text is easy to spot and won't score well. Check every number against `RESEARCH.md` §6 first.

## One line

Live quiz shows where every correct answer is paid about a second later, over Fiber, into a wallet that runs in the player's browser.

## Summary

Hosts run live quiz shows, Kahoot-style. Each correct answer is paid over a Fiber channel within about a second of the reveal.

- **Players** install nothing, share no bank details and need no funds of their own.
- **The host** pays each new player's channel reserve, which works as a welcome bonus.
- **Sponsors** lock the prize pool in hold invoices before the show. The pool is collected only if the show runs, and unused rounds are refunded.
- **Commit–reveal** on the answer key, plus a public proof page, make every show checkable.

## Target users

- **Buyers: hosts and sponsors.** Crypto community managers, creators, campus clubs and educators first; brands later.
- **Users: players.** Mobile-first young people, starting with Nigeria and Indonesia.

## The problem

Paying small prizes to many people at once doesn't work today.

- Collecting bank details from thousands of anonymous players creates privacy, KYC and fraud problems.
- Transfer fees eat small prizes. Indonesia's BI-FAST fee is capped at Rp 2,500.
- Payouts are batched and delayed.

HQ Trivia showed the demand: 2.38M concurrent players for one $250K game. It also showed the payout problem: PayPal payouts, with a $20 minimum cash-out at launch.

Crypto quest platforms reach many people but suffer from airdrop hunters and users who don't stick around. Galxe, for example, reports about 36M users and 7,700 projects.

## How it uses Fiber

| Fiber piece | What it does in Clink! |
|---|---|
| One-way channels | Carry prizes from the host to each player |
| fiber-js 0.10.1 | A Fiber node in the browser, as the player's wallet |
| Invoices created on the player's device, one per answer | Receipts, proof of delivery and no double payouts |
| `send_payment` / `get_payment` | Bulk payouts, handling pending, failed and unknown states |
| Hold invoices with settle/cancel | Sponsor escrow, one per round |
| Keysend | Fallback payouts and the jackpot split |
| Cooperative close | Cash-out |
| Batched on-chain transfers | Reserve grants |

**What we found in the code:** the accepting side of a one-way channel still has to lock its own reserve, so the host sends each player a grant first. Details in `RESEARCH.md` §3.

## Live vs mocked

| Part | Status |
|---|---|
| Hub node, browser nodes, channels, payouts, closes, grants, escrow | Live on CKB testnet |
| Sponsor | A real Fiber node, run by us in the demo |
| Prizes | Testnet CKB; on mainnet, stablecoins |
| Validation players | Real people |
| Load-test players | Labelled bots |
| Answer grading | A trusted host, checkable through commit–reveal |

## Market

- **HQ Trivia:** 2.38M concurrent players at its peak, about $6M paid out in total.
- **Kahoot:** 1.7B (non-unique) participants a year, and 10M educators.
- **Galxe:** about 36M users and 7,700 projects running quests.
- **Internet users:** Indonesia 229–235M; Nigeria about 143M internet subscriptions.
- **Benchmark:** HQ's top game spent about $0.10 per player in prizes.

## Business model

- Sponsors pay the prize pool plus a 15–20% platform fee.
- Hosts pay subscriptions for branding, analytics and audience tools.
- **Onboarding cost:** one reserve grant per new player, about $0.25 at today's CKB price. The player keeps it, and returning players reuse their channel.

## Go-to-market

1. **CKB ecosystem.** A weekly show sponsored by ecosystem projects, each running a quiz about its own product. The metric is new Fiber channels per week. Apply to the Community Fund DAO for prize pools.
2. **Communities and creators.** Crypto communities and campus clubs in Nigeria and Indonesia, plus creators. On mainnet, prizes move to stablecoins (USDI).
3. **Brands**, after a legal review in each market.

## Roadmap after the hackathon

- Mainnet with stablecoins.
- An async daily quiz using Hosted LSP, which can receive while the player is offline.
- Adaptor-signature reveals, so the answer key needs no trust.
- Native mobile (FFI) or a Telegram Mini App.
- Sybil controls.
- Off-ramp partners.

## Validation

Fill this in from `validation/`.

| Item | Result |
|---|---|
| Interviews (hosts/sponsors, players) | |
| Show #0 / #1 / #2: players, share reaching Ready, payouts, success rate, p50/p95 latency | |
| Survey: ease of joining, play-again score, quotes | |
| Sponsor commitments | |

## Team

Name, members and roles: TBD.
