# LIVE vs MOCKED (draft: facts as of 2026-12-13; rewrite the prose yourself)

Status key: **Live** = runs on CKB testnet with real nodes and real transactions. **Simulated** = runs, but with stand-ins (bots, our own node in a role meant for a third party). **Not built** = no code in this branch.

| Part | Status | Evidence |
|---|---|---|
| Hub node (fnn v0.10.1) | Live (testnet, VPS) | `/api/health` `hubOk: true` (2026-12-13 17:35 UTC); `infra/systemd/gbam-hub.service` |
| Player wallet = fiber-js node in the browser | Live | SPIKES.md S2/S3; `app/src/lib/fiberNode.ts` |
| Hub reachable over WSS via nginx | Live | VPS bot run, show `0902670f` (docs/PAYMENTS.md); `/api/config` returns `/dns4/hub.45-32-179-191.sslip.io/tcp/443/wss/p2p/…` |
| Reserve grants (162 CKB, batched on-chain tx from the treasury key) | Live | S3 grant tx `0x9d41e350…726c`; VPS show `0902670f` grant txs e.g. `0x2ec61d61…84cc` |
| One-way channel opens (hub → player, 400 CKB) | Live | S3 channel outpoint `0x550aa869…da7f`; VPS show `0902670f`: 3 of 4 bots reached Ready |
| Invoice per answer, created on the player's device | Live | S3 `get_invoice` → Paid; all e2e payouts by invoice |
| Payouts at reveal (`send_payment` / `get_payment`) | Live | S4 10/10; e2e local 4/4; e2e VPS 7/7, p50 665 ms (docs/PAYMENTS.md) |
| Payout retries: fresh invoice, keysend fallback | Built; keysend path exercised in S3 (118 ms); retry paths not exercised in a show (0 retries so far) | `server/src/payouts.ts`; e2e stats `retried: 0, keysend: 0` |
| Double-payout guard | Built (DB unique keys) | `server/src/db.ts:97`, `answers_invoice_hash` index |
| Cash-out (cooperative close from the browser node) | Live | S3 close tx `0x52366882…3dad`; local e2e bot close `0x8353fa2b…e336`; VPS show `0902670f` `cashedOut: 1`, close tx `0xd9fa0ad6…e2ea` |
| Keep channel for next show | Built (button + returning-player path) | `server/src/onboarding.ts:76-80`; TODO(owner): a returning-player run on the VPS |
| Commit–reveal of the answer key + browser check on the proof page | Live (server-side hashing, no chain anchor) | `server/src/commit.ts`, `app/src/proof/ProofApp.tsx` |
| Proof page | Live | https://clink.45-32-179-191.sslip.io/proof/0902670f |
| Host console, big screen | Live. Anyone can open and run a room at `/host` without a password (ARCHITECTURE.md §9); tested live by a scripted browser, not yet by a person | `/host`, `/screen/:id`; show `979a6c9e` (docs/PAYMENTS.md) |
| Answer grading | Trusted host (server holds the key); checkable through commit–reveal | ARCHITECTURE.md §9 |
| Sponsor node | Simulated role: a real fnn v0.10.1 on testnet with a real channel to the hub, but run by us, not by a third party | `infra/fnn/sponsor.prod.yml`, `infra/systemd/gbam-sponsor.service`; docs/PAYMENTS.md |
| Sponsor escrow (one hold invoice per question; settle if the question paid out, cancel the rest) | Live | `server/src/escrow.ts`; VPS shows `2b8d845b`, `086d8cf3` (docs/PAYMENTS.md) |
| Players in shows so far | Simulated: labelled bots only (headless Chrome running the real app; ordinary first names on screen, "Bot-N" in shows up to Dec 15; UA `ClinkBot`, counted as `bot` in stats, the proof page says how many players were test bots, show title `[test, bots] …`) | `spikes/results/e2e.jsonl`; VPS show `0902670f` `devices: {bot: 4}` |
| Real players on real devices | Not yet. TODO(owner): Show #0 (Dec 15), #1 (Dec 16), #2 (Dec 17) per validation/VALIDATION_KIT.md | |
| Phones (Android Chrome, iPhone Safari) | Not tested (SPIKES.md S5 table empty) | TODO(owner) |
| Prizes | Testnet CKB, no monetary value. Mainnet / stablecoins: not built | |
| Receive while offline (Hosted LSP) | Not built (roadmap) | docs/PAYMENTS.md |
| Uncooperative (force) close from the app | Not built in the UI | `app/src/player/node.ts:72` (cooperative only) |
| Docker compose for local run | No passing run in Docker yet: the first one failed at the sponsor channel; fixed, and its scripts pass outside Docker | `infra/docker/`; docs/RUNBOOK.md §1b |
| Own CKB node | Not built; uses public testnet RPC | `server/.env.example` |

Notes:
- The proof page carries its own short live-vs-mocked list (`app/src/proof/ProofApp.tsx`, "Live vs mocked"); it says we run the sponsor's node ourselves.
- VPS show `0902670f` numbers above were read from the live proof API on 2026-12-13 17:35 UTC: 4 joins, 3 reached Ready, 9 answers, 7 correct, 7/7 payouts by invoice, 0 retries, 1 cash-out.
