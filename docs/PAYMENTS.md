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

## Evidence (fill in)

| Run | Payouts | Success | p50 | p95 | Notes |
|---|---|---|---|---|---|
| S3 (1 player) | 3 | 3 | 238–253 ms | | invoice + keysend |
| S4 (10 parallel) | 10 | 10 | 510 ms | 619 ms | |
| e2e, 3 bots (Dec 13 12:46 UTC, local) | 4 | 4 | 472 ms | 633 ms | all by invoice, 0 retries; reveal → hub Success. Bot-1 cash-out committed (close tx 0x8353fa2b…e336) |
| e2e, 3 bots on the VPS (Dec 13 ~17:10 UTC, show 0902670f) | 7 | 7 | 665 ms | 991 ms | live hub (Vultr London) over WSS via nginx; bots on a PC in Nigeria; all by invoice, 0 retries |
| Show #0 | | | | | |
