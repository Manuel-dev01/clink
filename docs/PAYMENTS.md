# Payments

How a prize gets from the hub to a player, how retries work, why an answer can't be paid twice, and how the sponsor's prize pool is locked and released. Measurements from testnet runs are at the end.

## Contents

- [What a payout is](#what-a-payout-is)
- [Receipts: an invoice per answer](#receipts-an-invoice-per-answer)
- [States](#states)
- [Rules](#rules)
- [Players who aren't ready / drop](#players-who-arent-ready--drop)
- [Sponsor escrow](#sponsor-escrow)
- [Evidence](#evidence)

Code: `server/src/payouts.ts`. Schema: `server/src/db.ts` (`payouts`, `payout_attempts`).

## What a payout is

One prize record for one correct answer: `(show, question, player)`. `UNIQUE (show_id, q, pubkey)` in `payouts` stops the server from creating a second payout for the same answer, even if `reveal` is called twice. One rare case can still pay twice; see "Possible double payment" below.

## Receipts: an invoice per answer

- When a question opens, the player's node pre-creates an invoice for exactly the prize (`new_invoice`, `Fibt`, 1 h expiry) and sends it with the answer.
- Server checks before accepting (`server/src/invoices.ts`): currency `Fibt`; amount == prize; `payee_public_key` == the player's node; ≥ 5 min left; payment hash never seen before (an invoice can't be reused for another question).
- Why invoices, not keysend: the receiver can't read `custom_records` (fnn v0.10.1: keysend custom records are not exposed to the receiving node's RPC). With an invoice, the player's own `get_invoice` shows `Paid`, and the hub's `get_payment` returns a preimage that only the player's device knew → proof of delivery.

## States

`payouts.status`:

| Status | Meaning |
|---|---|
| waiting | channel not ready, player's node not connected to the hub, or the player's page reported hidden; paid when all three are fine (`canReceive`) |
| queued | ready to send |
| awaiting_invoice | asked the player's node for a fresh invoice (retry 1); 15 s, then keysend |
| inflight | an attempt is Created/Inflight on the hub, or its outcome is being reconciled. After 20 s the player is told (`reason` = "still in flight after 20 s…") |
| success | hub `get_payment` = Success; preimage stored |
| abandoned | 3 attempts failed; reason stored and shown on the proof page |
| unknown | a keysend whose `send_payment` got no answer; never retried automatically |

`payout_attempts.status`: Created, Inflight, Success, Failed (from fnn `PaymentStatus`), plus Unknown (our own: send outcome not known).

## Rules

1. Never start an attempt while an earlier one is Created, Inflight or Unknown (checked in the DB before every send, so it survives restarts).
2. Retry only after a definite Failed (hub returned Failed, or refused the send with an RPC error). At most 2 retries:
   - try 1: the answer's invoice
   - try 2: wait for channel + peer, ask the player's node for a fresh invoice (`request_invoice` → `invoice_for`)
   - try 3: keysend (`custom_records` key `0x4742` = "show:q", for our ledger)
3. Inflight > 20 s → reconcile loop (every 5 s, `get_payment`).
4. `get_payment` "Payment session not found" counts as Failed only 60 s after the attempt started.
5. Restart: attempts without a recorded hash → invoice: hash from the invoice, reconcile; keysend: Unknown.
6. An invoice send that got no answer while the hub was unreachable (so `parse_invoice` failed too) gets its hash filled in by the reconcile loop once the hub answers; before this, that attempt stayed Unknown without a hash and blocked every retry.
7. Never send to a player who can't receive right now: no ready channel, node not in the hub's `list_peers`, page hidden, the page's own node not linked to the hub (`hub_link`; Safari keeps a reloaded page's dead link for ~72 s), or no room left in the channel (`canReceive` in `server/src/payouts.ts`). The payout stays `waiting` (no attempt is used up, the answer's own invoice is kept) and is sent when they're back.
8. `request_invoice` sent while the player was away is re-sent on their next `hello`, with a fresh 15 s window.

## Players who aren't ready / drop

- Not ready at reveal: payout waits; paid as soon as the channel is ready (batched by the 250 ms tick).
- Channel full (a regular winner after about 30 prizes): the payout waits with the reason "prize channel full: cash out, then come back to receive it". After that cash-out, a player still online with a waiting prize gets a new channel straight away (`channelGone` in `server/src/onboarding.ts`). The end screen's Cash out button is disabled while any of the show's prizes are still on their way.
- Offline at the reveal (tab closed, phone asleep, page hidden): the payout waits without an attempt and is paid with the answer's invoice when the node is back. If they never come back it stays `waiting` (shown on the proof page), it is not abandoned. A page that was hidden when its connection dropped still counts as hidden until it says hello again (`server/src/notify.ts`): before Dec 16 the server forgot, and in a local run (show `f09d55e3`) it sent to a sleeping page and used up one attempt. Since the fix, a 20 s spell in the background right after answering: prize held, paid on attempt 1, about 0.5 s after the page came back (local, desktop Chrome told that its page was hidden, show `6daf9aed`).
- **Gone while the payment is in flight: fnn force-closes the channel after 30 s.** fnn's channel actor force-closes a channel whose peer hasn't acked a TLC within `PEER_CHANNEL_RESPONSE_TIMEOUT` = 30 s (`channel.rs`, "is inactive for a time, shutting down it forcefully"). Measured below (runs D and F). Then: the hub's payment stays Inflight until the closing tx confirms (4 min 21 s in run D), then turns Failed (`PermanentChannelFailure`, then "no route"); our retry path waits for a new channel and pays with a fresh invoice. The server re-onboards a player who is still online right away (new grant if needed + new channel); one who is offline re-onboards on their next `hello`.
- What we do about the 30 s: (1) don't send to hidden pages or absent nodes (rule 7); (2) the app redials the hub as soon as the hub stops seeing it. A browser node keeps a dead hub link in its own `list_peers` for ~50 s, longer than the 30 s, so the server tells each player when the hub no longer sees their node (`hub_peer` message) and the app drops and redials the link after 5 s. With that, a 20 s cut of the hub link at the reveal kept both channels and both payments succeeded (run G); a 30 s cut (run F, before the redial fix) lost both channels.
- A payment can also stay Inflight for a long time after a force close: in run F the two payments sent 74 ms before the cut were still Inflight on the hub 34 min later (in run D the same case turned Failed after 4 min 21 s). Rule 1 rightly blocks a retry while an attempt is Inflight, so that player sees "still in flight" until fnn resolves the TLC (probably at its expiry; not measured).
- Possible double payment (not seen, not tested): after a force close with a TLC pending, the hub marks the payment Failed and we pay again over the new channel. If the player's node also claimed the on-chain TLC with its preimage, that prize would be paid twice. Testnet amounts; noted as an open issue.

## Sponsor escrow

Code: `server/src/escrow.ts`. Schema: `escrow_tranches` in `server/src/db.ts`. Spike: `scripts/spikes/escrow.ts` (SPIKES.md S6).

Opt-in: `ESCROW=true` in `server/.env`. The sponsor locks the prize pool before the show, one **tranche** per question:

1. **Create show** → the server writes one row per question with a fresh 32-byte preimage and its `ckb_hash` (blake2b-256, fnn's default `hash_algorithm`), then the hub creates a **hold invoice** per row: `new_invoice {amount, currency: Fibt, payment_hash, hash_algorithm: "ckb_hash", expiry, description}` with no preimage. The description is `Clink! <show> prize escrow Q<n>/<total> H=<answer-key commitment>`. The preimage stays in the server DB.
2. **Sponsor pays** each invoice (`send_payment {invoice}` on the sponsor's node). The hub holds the TLC: `get_invoice` = `Received`, the sponsor's `get_payment` = `Inflight`. That is "held"; when every tranche is held the lobby shows **Prize pool locked** (player app join card and lobby, big screen).
3. **Show ends** → per tranche: **settle** (`settle_invoice {payment_hash, payment_preimage}`) if at least one prize for that question was delivered (payout `success`, or `unknown`, or still pending after 5 min); otherwise **cancel** (`cancel_invoice {payment_hash}`), which fails the held TLC and returns the amount to the sponsor. Tranches never paid are cancelled too. The decision and its reason are stored and logged (`escrow_decided`).
4. **Proof page** section 4: each tranche's payment hash, amount, status (open / paid, held / settled / cancelled), held and settle/cancel times, the reason, and, once settled, the preimage, checked in the browser against the payment hash (`ccc.hashCkb`).

Tranche size: `prize × min(max players, ESCROW_COVER_WINNERS)` (default 10), or a fixed `ESCROW_TRANCHE_CKB`. A hold invoice settles for its full amount only, so a question with one winner still settles the whole tranche (DECISIONS.md).

Statuses (`escrow_tranches.status`, mirrored from the hub's `get_invoice`): `creating` (row written, invoice not confirmed) → `open` (Open) → `held` (Received) → `settled` (Paid) | `cancelled` (Cancelled) | `expired` (Expired).

Restart safety: one loop (every 3 s, and on create / end) drives everything from the DB: `creating` rows are re-created or found by hash; ended shows without a decision are decided; decisions are re-applied until the hub reports the final status. settle and cancel are safe to repeat.

Who pays:
- **Demo (we run the sponsor node):** `SPONSOR_AUTOPAY=true`, `SPONSOR_RPC=http://127.0.0.1:8237`. The server pays open tranches from the sponsor node, retries a refused or unreachable send after 30 s (the hub accepts an invoice once, so a repeat is harmless), and records the sponsor's payment status for the evidence below.
- **Third-party sponsor:** `SPONSOR_AUTOPAY=false`. The sponsor reads `GET /api/shows/<id>/escrow` and pays from their own node with `npx tsx scripts/sponsor-pay.ts <server url> <showId> [--port <their rpc>]`, which checks each invoice with their own `parse_invoice` (Fibt, amount, payment hash, show id and `H=<commitment>` in the description) before paying. The server never needs their RPC.

- **Sponsor without a node (opt-in, `/sponsor/<id>` → "Fund from this browser"):** the page runs fiber-js in the tab, in its own keystore slot `sponsor` (IndexedDB `keys:sponsor`, store `gbam-testnet-sponsor`; never the player's `main`), with inbound auto-accept off (`acceptChannels: false`). Code: `app/src/sponsor/SponsorWallet.tsx`, `funding.ts`, `sponsorNode.ts`, `useSponsorWallet.ts`.
  - Channel to the hub: `open_channel {pubkey: hub, funding_amount, public: false}` from the browser. The hub accepts it with no server step: fnn auto-accepts an inbound open when the opener's funding minus its own reserve is ≥ the hub's `open_channel_auto_accept_min_ckb_funding_amount` (`infra/fnn/hub.*.yml` leave it at fnn's default, 100 CKB; the local and VPS sponsor channels were auto-accepted the same way, SPIKES.md S6, DECISIONS.md). The hub puts in its own `auto_accept_channel_ckb_funding_amount` (100 CKB) as its reserve. The server reads both from the hub's `node_info` at start and publishes them in `/api/config` (`hubAcceptMin`, `hubAcceptFunding`).
  - Funding: `funding_amount = max(pool still to pay, hubAcceptMin) + 100 CKB opener reserve`; the wallet must hold `funding + 61 CKB change cell + 1 CKB fee headroom` first (derivation in `app/src/sponsor/funding.ts`). E.g. 10 × 100 CKB tranches: 1,100 CKB channel, 1,162 CKB on-chain.
  - Paying: one click; each invoice from `GET /api/shows/<id>/escrow` is checked with the browser node's `parse_invoice` exactly like `scripts/sponsor-pay.ts` (Fibt, amount, payment hash, `Clink! <show> ` and `H=<commitment>` in the description) plus payee = hub, then `send_payment {invoice}`. Never resent while our node has it Created/Inflight/Success.
  - The tab must stay open until the pool closes: the held TLCs sit in that channel and fnn force-closes after 30 s without an answer when the hub settles or cancels. The page shows a fixed banner, holds a screen wake lock and asks before unload while anything is held, and polls `GET /api/hub/peer/<pubkey>` (the hub's cached `list_peers`; refused for player pubkeys) to redial a dead link, like players' `hub_peer`. After the pool closes it offers a cooperative close to the wallet's own address.

Where the money goes: settled tranches move to the hub's side of the sponsor ↔ hub channel. They are not used to pay players directly (prizes go out over the hub's player channels as before); the hub gets them on-chain when that channel closes.

## Evidence

| Run | Payouts | Success | p50 | p95 | Notes |
|---|---|---|---|---|---|
| S3 (1 player) | 3 | 3 | 238–253 ms | | invoice + keysend |
| S4 (10 parallel) | 10 | 10 | 510 ms | 619 ms | |
| e2e, 3 bots (Dec 13 12:46 UTC, local) | 4 | 4 | 472 ms | 633 ms | all by invoice, 0 retries; reveal → hub Success. The first bot's cash-out committed (close tx 0x8353fa2b…e336) |
| e2e, 3 bots on the VPS (Dec 13 ~17:10 UTC, show 0902670f) | 7 | 7 | 665 ms | 991 ms | live hub (Vultr London) over WSS via nginx; bots on a PC in Nigeria; all by invoice, 0 retries |
| e2e on the VPS after merging escrow + robustness (Dec 13 ~19:00 UTC, show 086d8cf3) | 8 | 8 | 675 ms | 863 ms | 3 bots, escrow on: 3 × 100 CKB tranches held, all 3 settled (every question paid). The first bot reloaded right after answering Q2: back on the question in 6,467 ms, answer kept. The first bot re-onboarded (had cashed out before): Ready in 83.8 s. Cash-out from /wallet: close tx 0xeb6c11…58861e shown 77.8 s after the tap; on-chain 81.99998928 → 211.999984 CKB (+30 winnings +100 reserve) |
| Self-serve show on the VPS (Dec 15 21:08 UTC, show 979a6c9e) | 8 | 8 | 890 ms | 1,434 ms | room opened at `/host` by a scripted browser with no password; 3 bots; all by invoice, 0 retries; 3 x 100 CKB tranches settled. Cash-out 57 s after the press, 130 CKB to the player, close tx 0x672d6166…7e2fe |

### Escrow evidence (Dec 13, local: hub + sponsor fnn v0.10.1 on this laptop, CKB testnet)

Sponsor → hub channel: 3,000 CKB, private, opened by the sponsor at 17:36:42 UTC and auto-accepted by the hub (it was `ChannelReady` when checked at 17:39:32; open time not measured).

| Run | What | Measured |
|---|---|---|
| Spike S6 (17:39 UTC, 5 CKB invoices, `spikes/results/escrow.jsonl`) | sponsor `send_payment` → hub `Received` | 61 ms (polled every 50 ms) |
| | `settle_invoice` RPC; settle → sponsor `Success` | 5 ms; 67 ms. Sponsor preimage == ours |
| | `cancel_invoice` on a **Received** invoice; cancel → sponsor `Failed` (`InvoiceCancelled`) | 7 ms; 75 ms. Sponsor balance unchanged |
| | invoice with 20 s expiry, held 40 s past expiry | stayed `Received`; settle still worked |
| Server, 11 auto-paid tranches (shows 10ad4ce0, fe25ef18, 492df543, 394d657a) | sponsor send → held (`msFromSponsorSend`) | 125–162 ms (polled every 100 ms) |
| | longest hold | 241 s (show fe25ef18), then cancelled |
| Show 394d657a (2 bots, 3 × 6 CKB tranches, Q1–Q2 played, ended before Q3) | show end → decision | 14 ms |
| | decision → hub `Paid` (settle), 2 tranches | 97 ms, 154 ms |
| | decision → hub `Cancelled`, 1 tranche | 39 ms |
| | sponsor channel `local_balance` | 2,878 → 2,866 CKB: −12 = exactly the 2 settled tranches |
| Show 492df543 (same setup) | sponsor channel `local_balance` | 2,890 → 2,878 CKB: −12 = the 2 settled tranches |
| Shows 10ad4ce0, fe25ef18, f3add38e (all tranches cancelled) | sponsor channel `local_balance` | unchanged (2,890 CKB; 2,878 for f3add38e) |
| Show f3add38e (`SPONSOR_AUTOPAY=false`) | paid by `scripts/sponsor-pay.ts` | both tranches held, then cancelled at end |
| Restart (show 10ad4ce0) | server killed and restarted while 2 tranches held | still held after restart; end → both cancelled |
| VPS (Dec 13 ~18:05 UTC, sponsor fnn next to the live hub, 5,000 CKB sponsor → hub channel, ChannelReady ~60 s after open_channel) | show 2b8d845b, 3 × 100 CKB tranches, ended before any question | all 3 held (`locked: true`) within ~6 s of create; all 3 cancelled (300 CKB refunded) within ~8 s of end |

### Robustness runs (Dec 13, 17:47–18:40 UTC, local stack)

Local hub fnn 0.10.1, show server on :8798 with the browser P2P link and the hub RPC behind `scripts/bots/flaky-hub.ts` (TCP proxies that can be cut), 1–2 bots (`scripts/bots/bots.ts`, tags `rob-0`, `rob-1`), shows of 3–5 warm-up questions at 12 s. Times are from the bots' logs and the proof API (`payouts`, `payout_attempts`). One run each: small samples.

| Run (show) | Scenario | What happened |
|---|---|---|
| A (07c2e8e7) | 2 new bots; the first bot reloads right after answering Q2; a duplicate tab of the first bot | Duplicate tab showed "open in another tab" 2.1 s after load, still 5 s later, first tab unaffected. Reload: back on the Q2 card in **4.2 s**, no Join form, its answer still marked. 6/6 payouts success, p50 229 ms, p95 424 ms, 0 retries. |
| B (3f3f6b5a) | returning bots; the first bot reloads in the lobby; the first bot killed after answering Q2 (before the reveal), back 30 s later | Lobby reload → "You're ready" again in **6.0 s**. Killed bot's Q2 payout: no attempt while it was offline, attempt 1 with the answer's own invoice when its node came back, success **29.65 s** after the reveal (1 attempt). 8/8 success. |
| C (c9bca175) | The first bot killed when the reveal shows on screen, back 30 s later | The payment (232 ms) had already finished when the screen showed the reveal: not mid-payout. Back on the end screen in 7.8 s. 6/6 success. |
| D (398922ea) | The first bot killed the instant the reveal message reaches its tab (payment in flight), back 30 s later | **Hub force-closed the channel 30.0 s after the send** ("inactive for a time"). Hub payment Inflight for 4 min 21 s, then Failed (PermanentChannelFailure / no route). The first bot re-onboarded on return (new 162 CKB grant `0x77b0c4f4…`, new channel). The Q2 prize was paid by attempt 2 (fresh invoice) over the new channel, 462.5 s after the reveal; Q3 (answered after return) 388.5 s. |
| E (a63ae6f5) | same kill, back after 5 s | Back on the Q2 card in 8.4 s. The TLC settled after the reconnect: success **13.7 s** after the reveal, attempt 1, channel kept. |
| F (d342e6b3) | hub P2P link cut for 30 s, 74 ms after Q2's sends; Q4: RPC + P2P cut 30 s | Both channels force-closed 30.04 s after the sends. The players' nodes still listed the hub during the cut, so the app showed no "reconnecting" (that is how the ~50 s detection gap was found). Later prizes waited, because the players were not re-onboarded until a reload (fixed since). The end screen called the force close "Cashed out" (fixed since). |
| hub-link probe (0f2037a3) | P2P cut 20 s in the lobby, node's `list_peers` polled each second | Before the fix: the node listed the hub for **52 s** after the socket died, reconnecting 32 s after the link was back. With `hub_peer` redial: "Reconnecting…" shown 17 s into the cut, reconnected **1.5 s** after the link was back. |
| G (a5346a70) | P2P cut 20 s, 63 ms after Q2's sends, with the `hub_peer` redial | **Both channels kept; both Q2 payouts success at 23.0 s** (attempt 1, 3 s after the link came back). (Bot script crashed at Q3 on a test bug; rest rerun as H.) |
| H (2db5656e) | The first bot's page hidden for 15 s across Q3's reveal; Q4: RPC + P2P cut 20 s, 25 ms after the sends (≈ hub restart); then cash-out from /wallet | Hidden page: Q3 prize held, sent when the page came back, success 6.56 s after the reveal. Hub cut: UI showed "The prize hub is offline" for 20 s, then "Reconnecting…" 1.3–4.4 s; attempt 1 Failed after 22 s (route error), attempt 2 by fresh invoice succeeded, **28.2 s** after the reveal, channels kept. 10/10 paid. /wallet cash-out: close tx `0x4922ee65e424c71a6009e2a88370bf95d486d5c42dfca3d4ee602959405781bd` shown 77.9 s after the tap; on-chain balance 186.0 → 396.0 CKB (110 winnings + 100 reserve). |
| I (a282c02b) | regression after the fixes: duplicate tab, reload after answering Q2 | Duplicate tab "busy" after 1.3 s and still 5 s later. Reload: back on the Q2 card in 4.5 s, answer kept. 8/8 success, 188–436 ms. But both bots showed "Reconnecting to the prize hub…" for 70–106 s while every payment succeeded: the first redial version kept redialling a healthy link (it waited for a "seen again" message that never came when the redial beat the server's 2 s hub refresh). Fixed: act only on fresh "not seen" reports. |
| J (156e6e21) | after that fix: P2P cut 20 s at Q2's reveal (both bots were wrong on Q2, so Q3's reveal fell inside the cut) | Startup clean ("not seen" → "seen" within 1–2 s, no redial loop). During the cut: "Reconnecting…" 5.3 s after the server's first "not seen"; nodes back 0.3–2.3 s after the link returned. Q3 prizes held during the cut, paid 9.6 s and 11.7 s after the reveal (1.9 s and 4 s after the link was back), attempt 1. The first bot's end screen "You won 20 CKB (2 right)" = its 2 payouts on the proof page. |
