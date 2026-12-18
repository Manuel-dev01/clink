# Live vs mocked

What in Clink! is real, what is simulated and what isn't built, with the evidence for each. As of 17 Dec 2026.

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
| Payout retries: fresh invoice, keysend fallback | Built. Fresh-invoice retry paid a prize in two local robustness runs (D, H in docs/PAYMENTS.md). Keysend worked in S3 (118 ms) but no show has needed it | `server/src/payouts.ts`; live shows so far: `retried: 0, keysend: 0` |
| Double-payout guard | Built (DB unique keys) | `UNIQUE (show_id, q, pubkey)` on `payouts` and the `answers_invoice_hash` index in `server/src/db.ts` |
| Send to another wallet (from `/wallet`, signed in the browser) | Live | Testnet tx `0x735e9880…7b31` (17 Dec): solo round, cash-out, then 181.99998827 CKB in one output to the given address |
| Key backup and recovery (`/wallet`: password-protected backup file; recover or restore in any browser) | Live | 17 Dec on testnet: backup after a cash-out, wrong password refused, restored in a fresh browser profile, a second round played with the restored wallet, then everything sent on (see TESTING.md) |
| Cash-out (cooperative close from the browser node) | Live | S3 close tx `0x52366882…3dad`; local e2e bot close `0x8353fa2b…e336`; VPS show `0902670f` `cashedOut: 1`, close tx `0xd9fa0ad6…e2ea` |
| Keep channel for next show | Live | Returning bots played on the live site over channels they already had: show `259a8cd0`, 3 bots, 14 of 14 paid |
| Commit–reveal of the answer key + browser check on the proof page | Live (server-side hashing, no chain anchor) | `server/src/commit.ts`, `app/src/proof/ProofApp.tsx` |
| Proof page | Live | https://playclink.duckdns.org/proof/0902670f |
| Host console, big screen | Live. Anyone can open and run a room at `/host` without a password (ARCHITECTURE.md §4, rooms); tested live by a scripted browser, and run by hand by the developer for the 17 Dec show with real people (`b4e08178`) | `/host`, `/screen/:id`; show `979a6c9e` (docs/PAYMENTS.md) |
| Answer grading | Trusted host (server holds the key); checkable through commit–reveal | ARCHITECTURE.md §7 and §11 |
| Sponsor node | Simulated role: a real fnn v0.10.1 on testnet with a real channel to the hub, but run by us, not by a third party | `infra/fnn/sponsor.prod.yml`, `infra/systemd/gbam-sponsor.service`; docs/PAYMENTS.md |
| Sponsor escrow (one hold invoice per question; settle if the question paid out, cancel the rest) | Live | `server/src/escrow.ts`; VPS shows `2b8d845b`, `086d8cf3` (docs/PAYMENTS.md) |
| Players in every other show | Simulated: labelled bots, simulated phones and our own solo-round checks only (headless Chrome running the real app; ordinary first names on screen, "Bot-N" in shows up to Dec 15; UA `ClinkBot`, counted as `bot` in stats, the proof page says how many players were test bots, show title `[test, bots] …`) | `spikes/results/e2e.jsonl`; VPS show `0902670f` `devices: {bot: 4}` |
| Real players on real devices | Live, small: one show on 17 Dec with 3 real people (the developer and two friends) on 2 Android phones and a laptop; 15 of 15 prizes paid, median 1.3 s; all 3 cashed out. No real iPhone yet | [proof `b4e08178`](https://playclink.duckdns.org/proof/b4e08178) |
| Phones (Android Chrome, iPhone Safari) | Android: real phones and an emulator. iPhone: simulator only. A full show on the live site passed in an Android emulator (Chrome 124, show `04183f73`, 3/3 paid, run 49739079376) and in an iPhone simulator (Safari 26.5, show `ee2d2c92`, 3/3 paid, run 49940289408) after a fix for Safari keeping a reloaded page's old hub connection. Real phones: two Android phones in the 17 Dec show (row above); no real iPhone yet | `.github/workflows/phones.yml`, `scripts/phone-check.ts` |
| Prizes | Testnet CKB, no monetary value. Mainnet / stablecoins: not built | |
| Receive while offline (Hosted LSP) | Not built (roadmap) | docs/PAYMENTS.md |
| Uncooperative (force) close from the app | Not built in the UI | `cashOut` in `app/src/player/node.ts` (cooperative only) |
| Docker compose for local run | Runs: GitHub Actions starts it on an empty machine and plays a 2-bot show (run 49671604188) | `infra/docker/`; docs/RUNBOOK.md §1b |
| Own CKB node | Not built; uses public testnet RPC | `server/.env.example` |

Notes:
- The proof page carries its own short live-vs-mocked list (`app/src/proof/ProofApp.tsx`, "Live vs mocked"); it says we run the sponsor's node ourselves.
- VPS show `0902670f` numbers above were read from the live proof API on 2026-12-13 17:35 UTC: 4 joins, 3 reached Ready, 9 answers, 7 correct, 7/7 payouts by invoice, 0 retries, 1 cash-out.
