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
| 30-bot load test on the VPS, Dec 14 07:06–07:21 UTC, show `edcf8f49` (5 questions, 15 s) | 30 bots joined, 30 Ready | 123/123, 0 retries | 8,151 / 39,798 ms | host stats API; `payouts` / `payout_attempts` tables |
| 15-bot load test on the VPS, Dec 14 08:23–08:31 UTC, show `7cd19a05` (5 questions, 15 s) | 15 bots joined, 15 Ready | 56/56, 0 retries | 1,867 / 2,648 ms (max 2,678) | host stats API; `payouts` / `payout_attempts` tables |

30-bot run details (Dec 14):
- Bots: one headless Chrome on the dev laptop, 30 browser contexts (`bots.ts --shared`), each running the real player app and its own fiber-js node. The laptop had about 0.4–1 GB RAM free for the whole run, with around 5,000 page faults/s measured with the bots idle.
- Channel opens: 30 grants and 30 hub channels (400 CKB each), 8 at a time (`OPEN_CONCURRENCY=8`). The first bot was Ready about 3 min after joining and the last 11.3 min after the first join; time to Ready p50 324 s, p95 375 s.
- Payout latency split (reveal → hub `send_payment` | send → settled):

| Q | Winners | reveal → send (p50) | send → settled (min / p50 / p95 / max) |
|---|---|---|---|
| 1 | 24 | 139 ms | 39,483 / 39,585 / 39,671 / 39,675 ms |
| 2 | 24 | 158 ms | 4,999 / 5,793 / 9,123 / 9,798 ms |
| 3 | 25 | 143 ms | 7,243 / 8,288 / 12,715 / 13,402 ms |
| 4 | 22 | 110 ms | 4,543 / 5,638 / 6,851 / 9,646 ms |
| 5 | 28 | 184 ms | 3,924 / 7,915 / 8,068 / 8,198 ms |

- The server sent every payment within 210 ms of the reveal, except one Q5 send at 7.3 s. The delay was after the send.
- Q1's 24 payments all settled within the same 0.3 s (07:18:46.4–46.7 UTC), 39.5 s after they were sent.
- The hub VPS (1 vCPU) was 97–99% idle when sampled right after the run, including during fnn's once-a-minute watchtower check (17–19 s each). Cause of the slow settles not yet isolated: the bots' overloaded laptop is the main suspect; to confirm, rerun with the bots on a machine with spare RAM.
- After the show the hub closed all 30 channels cooperatively (30/30 `Closed: COOPERATIVE` within 30 s). Hub on-chain balance went from 15,649.9999538 to 14,419.99964892 CKB: the 123 × 10 CKB prizes plus 0.00030488 CKB in fees.

15-bot run details (Dec 14), same setup and same laptop:
- Laptop during the run: 610 MB free RAM at the lowest; average CPU load 74% over 16 samples.
- A first attempt at 08:12 crashed before any bot joined the server: one bot's page took more than puppeteer's 30 s navigation limit to load. `bots.ts` now allows 120 s. No grants or channels were spent.
- Channel opens: time to Ready p50 136 s, p95 176 s. All 15 were Ready about 6 min after the first join.
- Payout latency split (reveal → hub `send_payment` | send → settled):

| Q | Winners | reveal → send (p50) | send → settled (min / p50 / p95 / max) |
|---|---|---|---|
| 1 | 11 | 57 ms | 2,150 / 2,473 / 2,620 / 2,620 ms |
| 2 | 10 | 53 ms | 1,502 / 1,878 / 2,043 / 2,043 ms |
| 3 | 10 | 38 ms | 889 / 1,137 / 1,885 / 1,885 ms |
| 4 | 14 | 55 ms | 1,334 / 1,822 / 2,606 / 2,606 ms |
| 5 | 11 | 50 ms | 1,186 / 1,470 / 1,499 / 1,499 ms |

- Q1 and Q4 overlapped fnn's watchtower check, which now took about 11 s (17–19 s in the 30-bot run, when the hub had 30 more channels). Neither question was much slower than the others.
- All 15 channels closed cooperatively within 45 s. Hub on-chain balance went from 14,419.99964892 to 13,859.99948816 CKB: the 56 × 10 CKB prizes plus 0.00016076 CKB in fees.
- Bot count against payout p50, all bots on this one laptop: 3 bots 665 ms, 15 bots 1,867 ms, 30 bots 8,151 ms. The hub VPS was idle in every sample taken, which points at the shared laptop; it does not prove it. A run with bots spread over several machines would settle it.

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
