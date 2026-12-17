# Testing

How Clink! has been tested, and what the tests measured. All shows below ran on CKB testnet and were played by labelled bots, simulated phones or our own scripted checks, except one show with real people on 17 Dec (section 2, show `b4e08178`).

## Contents

1. [Automated checks](#1-automated-checks)
2. [End-to-end shows](#2-end-to-end-shows)
3. [Load tests](#3-load-tests)
4. [Phones](#4-phones)
5. [Failure tests](#5-failure-tests)
6. [Code audit and browser sweep](#6-code-audit-and-browser-sweep)
7. [How to rerun them](#7-how-to-rerun-them)

## 1. Automated checks

| Check | What it does | When it runs |
|---|---|---|
| Server tests (59) | Payout rules (when a prize is sent or held, retries, channel full), onboarding (open retries, new-wallet limits, grants only to visible nodes, no re-onboarding during a cash-out), rooms and their limits, escrow, commit–reveal, leaderboard, reports, input checks | Every push ([CI](../.github/workflows/ci.yml)) |
| Typecheck and build | Server and app | Every push |
| Docker stack | The README's local setup on empty x86_64 and ARM machines: new keys, faucet, hub, sponsor channel, then a show with two bots, payouts and cash-outs | Every change to `infra/docker` ([docker.yml](../.github/workflows/docker.yml)), or by hand |
| Phones | A full show on the live site in an Android emulator and an iPhone simulator | By hand ([phones.yml](../.github/workflows/phones.yml)) |
| Live bot show | Labelled bots play a show on the live site | By hand ([live-show.yml](../.github/workflows/live-show.yml)) |
| Uptime | The live site loads, the hub answers, enough test funds remain, the TLS certificate is valid | Scheduled twice an hour ([uptime.yml](../.github/workflows/uptime.yml)); GitHub runs scheduled jobs less often than asked |

The latest Docker stack run on the current code (17 Dec) passed every step: 2 players ready in 142 s, every question's winners paid, the host reloaded mid-show and stayed in control, every report downloaded, the proof page's answer key matched, both players cashed out on-chain.

## 2. End-to-end shows

| Run | Players | Prizes paid | Median / slowest 5% | Notes |
|---|---|---|---|---|
| Local, Dec 13, show `63906eb1` | 3 bots | 4 of 4 | 472 / 633 ms | All by invoice, no retries; cash-out committed |
| Live site, Dec 13, show `0902670f` | 4 bots joined, 3 ready | 7 of 7 | 665 / 991 ms | Bots on a laptop in Nigeria, hub in London |
| Live site, Dec 15, show `979a6c9e` | 3 bots | 8 of 8 | 890 / 1,434 ms | Room opened at `/host` by a scripted browser, no password; prize pool settled |
| **Live site, Dec 17, show `b4e08178`** | **3 real people** (the developer and two friends): 2 Android phones, 1 laptop | 15 of 15 | 1.3 s / 4.5 s | First show with real people, 10 questions. Ready in a median of 109 s (slowest 146 s); 25 answers, 15 right; 7 of 10 questions had a winner, so 700 CKB of the 1,000 CKB pool went to prizes and 300 CKB back to the sponsor; all 3 players cashed out on-chain. [Proof](https://playclink.duckdns.org/proof/b4e08178). The players found three interface problems (host number boxes, cash-out button layout, wallet headline after cash-out), fixed the same day in `068d437` |
| Live solo round, Dec 17, show `485d0cc5` | 1 scripted browser | 2 of 2 (wrong answer not paid) | 0.95 s and 1.25 s | Landing page to cash-out on-chain in 239 s |
| Live sweep, Dec 17, show `d0d097c3` | 1 scripted phone-sized browser | 1 of 1 | 664 ms | Ready 115 s after joining; reports, cash-out, proof check, "Run it again". The script used an Android browser identity, so this show's proof page counts it as an Android player, not a bot |

## 3. Load tests

Both runs on the live site, 5 questions of 15 s, bots in one headless Chrome on the development laptop, each running the real player app and its own fiber-js node.

| Run | Players | Prizes paid | Median / slowest 5% | Time to ready (median) |
|---|---|---|---|---|
| Dec 14, show `7cd19a05` | 15 bots, all ready | 56 of 56, no retries | 1,867 / 2,648 ms | 136 s |
| Dec 14, show `edcf8f49` | 30 bots, all ready | 123 of 123, no retries | 8,151 / 39,798 ms | 324 s |

**30 bots.** The server sent every payment within 210 ms of the reveal (one exception at 7.3 s); the delay was after the send. Question 1's 24 payments all settled within the same 0.3 s, 39.5 s after they were sent. The hub's server was 97–99% idle when sampled; the laptop running all 30 browser nodes had 0.4–1 GB of RAM free. After the show the hub closed all 30 channels cooperatively within 30 s.

| Question | Winners | Reveal → send (median) | Send → settled (min / median / slowest 5% / max) |
|---|---|---|---|
| 1 | 24 | 139 ms | 39,483 / 39,585 / 39,671 / 39,675 ms |
| 2 | 24 | 158 ms | 4,999 / 5,793 / 9,123 / 9,798 ms |
| 3 | 25 | 143 ms | 7,243 / 8,288 / 12,715 / 13,402 ms |
| 4 | 22 | 110 ms | 4,543 / 5,638 / 6,851 / 9,646 ms |
| 5 | 28 | 184 ms | 3,924 / 7,915 / 8,068 / 8,198 ms |

**15 bots.** Same setup; the laptop had 610 MB free at the lowest.

| Question | Winners | Reveal → send (median) | Send → settled (min / median / slowest 5% / max) |
|---|---|---|---|
| 1 | 11 | 57 ms | 2,150 / 2,473 / 2,620 / 2,620 ms |
| 2 | 10 | 53 ms | 1,502 / 1,878 / 2,043 / 2,043 ms |
| 3 | 10 | 38 ms | 889 / 1,137 / 1,885 / 1,885 ms |
| 4 | 14 | 55 ms | 1,334 / 1,822 / 2,606 / 2,606 ms |
| 5 | 11 | 50 ms | 1,186 / 1,470 / 1,499 / 1,499 ms |

**What this shows and doesn't.** Median payout time rose from 665 ms with 3 bots to 1.9 s with 15 and 8.2 s with 30. The hub was idle in every sample, which points at the one overloaded laptop running every bot; it doesn't prove it. A run with bots spread over several machines would settle it.

## 4. Phones

Run on GitHub Actions against the live site, each playing a full show: join, answer, 20 s in the background, prize, cash-out ([phones.yml](../.github/workflows/phones.yml), `scripts/phone-check.ts`).

| Device | Result | Wallet start | Back from background | Survives a reload |
|---|---|---|---|---|
| Android emulator, Chrome 124, Android 15 (Dec 16, show `04183f73`) | 3 of 3 prizes paid, cash-out on-chain | 36 s after joining | Paid 0.3 s after coming back | Yes, 14 s |
| iPhone simulator, Safari 26.5, iOS 26.5 (Dec 17, show `ee2d2c92`) | 3 of 3 prizes paid, cash-out on-chain in 100 s | 6.7 s | Paid 11.8 s after coming back (the simulator can only tell the page it is hidden) | Yes, 5.2 s |

The first iPhone run found a real bug: Safari keeps a reloaded page's old connection to the hub for about 72 s, and the prize went down the dead one. Prizes now wait until the page's own node is linked, and the server drops the dead connection.

Real phones haven't been tested yet: the emulators can't show real memory limits or mobile data.

## 5. Failure tests

Run locally against the real hub with a proxy that can cut or hold connections (`scripts/bots/flaky-hub.ts`). Each is described with its numbers in [PAYMENTS.md](PAYMENTS.md#players-who-arent-ready--drop).

- A player killed mid-payment and back after 5 s: the prize settled after the reconnect, channel kept.
- Killed and back after 30 s: fnn force-closed the channel 30.0 s after the send. This is why prizes go only to pages that are open, in front and linked.
- The hub's P2P link cut for 20–30 s around a reveal; its RPC and P2P cut together, as in a hub restart; a page hidden across a reveal; a reloaded page that keeps its old connection (Safari).
- A lost tap during a reconnect is sent again; a malformed WebSocket message is rejected and the server stays up.

## 6. Code audit and browser sweep

On 17 Dec, six reviewers read the code, each for one area: correctness, screen states, the app–server contract, error handling, misleading wording, and phone layout. They reported 64 issues. Two more reviewers, working separately, each tried to disprove every issue against the code; neither disproved any. The 30 both confirmed were fixed, one only in part (display names can still be linked to payouts; documented in [ARCHITECTURE.md § 11](ARCHITECTURE.md#11-trust-model-and-security)), along with the most useful of the rest. Among them:

- No second grant or channel for a player who reconnects during a cash-out or reopens an ended show.
- A grant whose confirmation wait fails is watched, not sent again.
- Each prize plays once (it played twice), a dead WebSocket is noticed within 20–40 s, and a refused join shows its reason with Try again.
- The public proof log keeps only the device kind, not the full browser details.
- Phone layout: long text wraps, inputs don't zoom on iPhone, and small links got larger tap areas.

A browser sweep with Playwright then loaded every page (landing, host, player, wallet, big screen, proof, sponsor, and ended, unknown and missing pages) at 1440 px and 390 px wide, clicked every safe control, checked every link, and played a full show. It looks for console errors, failed requests, sideways scrolling, elements off screen, cut-off text, tap targets under 32 px and screens stuck loading. Final run on the live site: 0 issues.

## 7. How to rerun them

| Test | Command |
|---|---|
| Server tests | `npm ci && npm -w server test` |
| Local stack + 2-bot show | see [README: Run it locally](../README.md#run-it-locally) |
| Bots against any show | `npx tsx scripts/bots/bots.ts <showId> <n> --key content/warmup.json` |
| Host flow by a scripted browser | `GBAM_APP=<url> npx tsx scripts/e2e-host.ts 2` |
| Solo round, like a judge | `GBAM_APP=<url> npx tsx scripts/solo-check.ts` |
| Solo round, then "Send to another wallet" | `GBAM_APP=<url> SEND_TO=<ckt1 address> npx tsx scripts/solo-check.ts` (17 Dec: all passed, send `0x735e9880…7b31` committed with one output; rerun after the settle fix: `0xd27036f2…008d`, 181.99998827 CKB) |
| Solo round, key backup, restore in a fresh browser, second round | `GBAM_APP=<url> SEND_TO=<ckt1 address> RECOVER=1 npx tsx scripts/solo-check.ts`: 17 Dec: all 22 checks passed. A short password, a wrong password and a malformed key were each refused, and the file holds no plain key. The restored wallet kept its address and played a second round: 2 of 2 prizes paid (641 ms and 1,864 ms), then a cash-out and a send (`0x11686404…6ff0`, committed). That run sent before the cash-out had settled (82 CKB sent, about 120 CKB arrived afterwards), so the send panel now waits until the close is confirmed. A rerun then sent the full 181.99998827 CKB (`0xd27036f2…008d`), and the late 120 CKB was recovered from the encrypted file in another browser (`0xea6d6d38…b476`, committed) |
| Phones | GitHub Actions → Phones → Run workflow |
