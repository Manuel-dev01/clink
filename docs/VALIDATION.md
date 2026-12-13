# VALIDATION (skeleton: the owner supplies every fact and writes the prose)

Sources to fill from: `validation/VALIDATION_KIT.md` (interview log, survey, show log), host stats (`/host`), proof pages (`/proof/<id>`). Never round up or invent numbers; display names only; quotes only with recorded consent.

## 1. Interviews

- TODO(owner): number of host/sponsor interviews, dates, groups (no names).
- TODO(owner): number of player interviews, dates, groups.
- TODO(owner): key points per question (how they pay winners today, cost, what would stop them).
- TODO(owner): quotes with consent.
- TODO(owner): commitments (e.g. "will sponsor a testnet show": yes/no).

## 2. Shows with real players

Show log columns from VALIDATION_KIT.md. Fill one row per show from `/host` stats and `/proof/<id>`.

| Show | Date/time (UTC) | Audience | Joined | Ready | Time to Ready p50/p95 | Payouts tried/succeeded | Latency p50/p95 | Cash-outs | Device mix | Proof link |
|---|---|---|---|---|---|---|---|---|---|---|
| #0 | TODO(owner) (planned Dec 15 18:00) | | | | | | | | | |
| #1 | TODO(owner) (planned Dec 16 12:00) | | | | | | | | | |
| #2 | TODO(owner) (planned Dec 17 18:00) | | | | | | | | | |

- TODO(owner): failures seen in each show and what was changed.

## 3. Load tests with labelled bots (already measured)

| Run | Players | Payouts | p50 / p95 | Source |
|---|---|---|---|---|
| e2e local, Dec 13 12:46 UTC, show `63906eb1` | 3 bots | 4/4 | 472 / 633 ms | `spikes/results/e2e.jsonl` |
| e2e VPS, Dec 13 ~17:10 UTC, show `0902670f` | 4 bots joined, 3 Ready | 7/7 | 665 / 991 ms | docs/PAYMENTS.md; live proof API |

- TODO(owner): any larger bot run (e.g. 40 players) before Show #1.

## 4. Survey

- TODO(owner): responses (n) per show.
- TODO(owner): ease of joining (avg 1–5).
- TODO(owner): payment felt (instant / few seconds / slow / never) counts.
- TODO(owner): play again (avg 0–10).
- TODO(owner): "what almost made you quit" themes.
- TODO(owner): would invite a friend (yes/no counts).

## 5. Phones

- TODO(owner): S5 results (Android Chrome, iPhone Safari): crossOriginIsolated, boot time, memory, background/foreground, channel survives reload.

## 6. What we changed because of feedback

- TODO(owner)
