# ROADMAP (skeleton: the owner supplies every fact and writes the prose)

Context: `PROJECT_DETAILS.md` ("Roadmap after the hackathon"), docs/LIVE-VS-MOCKED.md (what is not built yet).

## 1. Before submission (Dec 18, 2026 23:59 UTC)

- Done: sponsor escrow (one hold invoice per question), live on testnet (docs/LIVE-VS-MOCKED.md).
- TODO(owner): real-player shows #0–#2.
- TODO(owner): phone tests (SPIKES.md S5).
- Done: docker compose for a local run (RUNBOOK §1b). Done: self-serve hosting at `/host`.
- Planned but not built: jackpot round, RUSD prizes. TODO(owner): anything cut, and why.

## 2. After the hackathon

For each item: TODO(owner) — why, what it depends on, rough order.

- TODO(owner): mainnet with stablecoins.
- TODO(owner): async daily quiz with Hosted LSP (receive while the player is offline; today a prize for a closed page waits until the page is back, docs/PAYMENTS.md).
- TODO(owner): adaptor-signature reveals (remove trust in the host's grading).
- TODO(owner): native mobile (FFI) or Telegram Mini App.
- TODO(owner): sybil controls.
- TODO(owner): off-ramp partners.
- TODO(owner): force close from the app if the hub disappears (not in the UI today; `cashOut` in `app/src/player/node.ts` is cooperative only).
- TODO(owner): own CKB node or a closer RPC (opens are slow partly because funding builds make many RPC calls, SPIKES.md S4).
- TODO(owner): encrypted key storage / backup for the browser wallet (keys are unencrypted in IndexedDB today, `app/src/lib/keystore.ts`).

## 3. Asks to the Fiber team

- TODO(owner): decide whether to send these, from SPIKES.md:
  - Document that a one-way channel acceptor must fund its own reserve (~100 CKB) and a ≥ 61 CKB change cell.
  - Document that `open_channel_auto_accept_min_ckb_funding_amount` is compared with funding minus the opener's reserve.
  - Funding txs are built one at a time in the NetworkActor (~16–20 s each).
