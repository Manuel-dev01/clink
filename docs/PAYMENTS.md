# PAYMENTS (draft: facts; rewrite the prose yourself)

Code: `server/src/payouts.ts`. Schema: `server/src/db.ts` (`payouts`, `payout_attempts`).

## What a payout is

One prize for one correct answer: `(show, question, player)`. `UNIQUE (show_id, q, pubkey)` in `payouts` makes a second payout for the same answer impossible, even if `reveal` is called twice.

## Receipts: an invoice per answer

- When a question opens, the player's node pre-creates an invoice for exactly the prize (`new_invoice`, `Fibt`, 1 h expiry) and sends it with the answer.
- Server checks before accepting (`server/src/invoices.ts`): currency `Fibt`; amount == prize; `payee_public_key` == the player's node; ≥ 5 min left; payment hash never seen before (an invoice can't be reused for another question).
- Why invoices, not keysend: the receiver can't read `custom_records` (RESEARCH.md finding 2). With an invoice, the player's own `get_invoice` shows `Paid`, and the hub's `get_payment` returns a preimage that only the player's device knew → proof of delivery.

## States

`payouts.status`:

| Status | Meaning |
|---|---|
| waiting | channel not ready, or player's node not connected; paid when both are true |
| queued | ready to send |
| awaiting_invoice | asked the player's node for a fresh invoice (retry 1); 15 s, then keysend |
| inflight | an attempt is Created/Inflight on the hub, or its outcome is being reconciled |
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

## Players who aren't ready / drop

- Not ready at reveal: payout waits; paid as soon as the channel is ready (batched by the 250 ms tick).
- Tab closed mid-payout: the hub's payment fails (peer offline) → retry path waits for reconnect. If they never come back: abandoned, on the proof page. Roadmap: Hosted LSP receive-while-offline.

## Sponsor escrow

Code: `server/src/escrow.ts`. Schema: `escrow_tranches` in `server/src/db.ts`. Spike: `scripts/spikes/escrow.ts` (SPIKES.md S6).

Opt-in: `ESCROW=true` in `server/.env`. The sponsor locks the prize pool before the show, one **tranche** per question:

1. **Create show** → the server writes one row per question with a fresh 32-byte preimage and its `ckb_hash` (blake2b-256, fnn's default `hash_algorithm`), then the hub creates a **hold invoice** per row: `new_invoice {amount, currency: Fibt, payment_hash, hash_algorithm: "ckb_hash", expiry, description}` with no preimage. The description is `Gbam! <show> prize escrow Q<n>/<total> H=<answer-key commitment>`. The preimage stays in the server DB.
2. **Sponsor pays** each invoice (`send_payment {invoice}` on the sponsor's node). The hub holds the TLC: `get_invoice` = `Received`, the sponsor's `get_payment` = `Inflight`. That is "held"; when every tranche is held the lobby shows **Prize pool locked** (player app join card and lobby, big screen).
3. **Show ends** → per tranche: **settle** (`settle_invoice {payment_hash, payment_preimage}`) if at least one prize for that question was delivered (payout `success`, or `unknown`, or still pending after 5 min); otherwise **cancel** (`cancel_invoice {payment_hash}`), which fails the held TLC and returns the amount to the sponsor. Tranches never paid are cancelled too. The decision and its reason are stored and logged (`escrow_decided`).
4. **Proof page** section 4: each tranche's payment hash, amount, status (open / paid, held / settled / cancelled), held and settle/cancel times, the reason, and, once settled, the preimage, checked in the browser against the payment hash (`ccc.hashCkb`).

Tranche size: `prize × min(max players, ESCROW_COVER_WINNERS)` (default 10), or a fixed `ESCROW_TRANCHE_CKB`. A hold invoice settles for its full amount only, so a question with one winner still settles the whole tranche (DECISIONS.md).

Statuses (`escrow_tranches.status`, mirrored from the hub's `get_invoice`): `creating` (row written, invoice not confirmed) → `open` (Open) → `held` (Received) → `settled` (Paid) | `cancelled` (Cancelled) | `expired` (Expired).

Restart safety: one loop (every 3 s, and on create / end) drives everything from the DB: `creating` rows are re-created or found by hash; ended shows without a decision are decided; decisions are re-applied until the hub reports the final status. settle and cancel are safe to repeat.

Who pays:
- **Demo (we run the sponsor node):** `SPONSOR_AUTOPAY=true`, `SPONSOR_RPC=http://127.0.0.1:8237`. The server pays open tranches from the sponsor node, retries a refused or unreachable send after 30 s (the hub accepts an invoice once, so a repeat is harmless), and records the sponsor's payment status for the evidence below.
- **Third-party sponsor:** `SPONSOR_AUTOPAY=false`. The sponsor reads `GET /api/shows/<id>/escrow` and pays from their own node with `npx tsx scripts/sponsor-pay.ts <server url> <showId> [--port <their rpc>]`, which checks each invoice with their own `parse_invoice` (Fibt, amount, payment hash, show id and `H=<commitment>` in the description) before paying. The server never needs their RPC.

Where the money goes: settled tranches move to the hub's side of the sponsor ↔ hub channel. They are not used to pay players directly (prizes go out over the hub's player channels as before); the hub gets them on-chain when that channel closes.

## Evidence (fill in)

| Run | Payouts | Success | p50 | p95 | Notes |
|---|---|---|---|---|---|
| S3 (1 player) | 3 | 3 | 238–253 ms | | invoice + keysend |
| S4 (10 parallel) | 10 | 10 | 510 ms | 619 ms | |
| e2e, 3 bots (Dec 13 12:46 UTC, local) | 4 | 4 | 472 ms | 633 ms | all by invoice, 0 retries; reveal → hub Success. Bot-1 cash-out committed (close tx 0x8353fa2b…e336) |
| e2e, 3 bots on the VPS (Dec 13 ~17:10 UTC, show 0902670f) | 7 | 7 | 665 ms | 991 ms | live hub (Vultr London) over WSS via nginx; bots on a PC in Nigeria; all by invoice, 0 retries |
| Show #0 | | | | | |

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
