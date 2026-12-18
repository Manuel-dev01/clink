# Clink!

A live quiz where every right answer is paid to the player's own wallet over the [Fiber Network](https://github.com/nervosnetwork/fiber), in about a second.

Players open a link and play. There is no app to install, no account and no bank details: the page starts a real Fiber node in the browser, and each prize arrives over a payment channel while the next question is still on screen. Everything runs on CKB testnet.

**Live:** https://playclink.duckdns.org · **Pitch deck:** [Clink-pitch.pdf](Clink-pitch.pdf) · **Finished show to inspect:** [proof page](https://playclink.duckdns.org/proof/979a6c9e) · **Built for:** Show Me the Use Case: Fiber Network Product Hackathon (December 2026)

[![CI](https://github.com/Manuel-dev01/clink/actions/workflows/ci.yml/badge.svg)](https://github.com/Manuel-dev01/clink/actions/workflows/ci.yml) [![Docker stack](https://github.com/Manuel-dev01/clink/actions/workflows/docker.yml/badge.svg)](https://github.com/Manuel-dev01/clink/actions/workflows/docker.yml)

| Answer | Paid | Cashed out |
|---|---|---|
| <img src="docs/img/phone-question.jpg" width="230" alt="A question on a phone, answer locked in"> | <img src="docs/img/phone-paid.jpg" width="230" alt="+10 CKB landed 664 ms after the reveal"> | <img src="docs/img/phone-cashed-out.jpg" width="230" alt="The channel closed and the winnings confirmed on-chain"> |

<sub>From an automated test run on the live site, 17 Dec 2026: the prize landed 664 ms after the reveal.</sub>

## Contents

- [Try it](#try-it)
- [How it works](#how-it-works)
- [How it uses Fiber](#how-it-uses-fiber)
- [What is live and what is simulated](#what-is-live-and-what-is-simulated)
- [Run it locally](#run-it-locally)
- [Configuration](#configuration)
- [Repository layout](#repository-layout)
- [Tests and checks](#tests-and-checks)
- [Known limitations](#known-limitations)
- [What's next](#whats-next)
- [Documentation](#documentation)

## Try it

You need Chrome or Edge, on a computer or an Android phone. iPhone Safari has passed a full show in Apple's simulator but not yet on a real iPhone. Prizes are testnet CKB with no cash value.

### 1. Play a round alone (about 4 minutes, one browser)

1. Open https://playclink.duckdns.org and press **Play a 3-question round alone**.
2. Type a name and press **Join the show**.
3. Wait while your wallet is set up. The page shows each step: the wallet starts, a 162 CKB welcome grant arrives on-chain, and a prize channel opens. This takes one to three minutes, the first time only.
4. The round runs by itself: three questions, 20 seconds each, 10 CKB for each right answer. Keep the tab in front while you play. Answer one wrong to see that only right answers are paid.
5. After each reveal the prize lands on your screen with its time in milliseconds.
6. At the end press **Cash out**. The channel closes and your winnings plus the 100 CKB reserve go to your browser's CKB address. Follow it on the explorer link.
7. Optional: open **Your wallet** and use **Send to another wallet** to move everything to a CKB testnet address you control (JoyID, Neuron, …). Your browser signs it with its own key; no server is involved.
8. Optional: on the same page, **Back up your wallet key** shows your key (after a warning) and saves it as a password-protected file. In any other browser, **Recover coins from a backup key** on `/wallet` opens that file (or a pasted key). From there you can send the coins wherever you choose, or, in a browser with no wallet yet, make it that browser's wallet and keep playing.

Our own check of this path on the live site (17 Dec): both right answers paid 0.95 s and 1.25 s after the reveal, the wrong one not paid, cash-out on-chain 239 s after the first click.

### 2. Host a show (two browser windows, or a laptop and a phone)

On one computer, put the host and the player in **separate windows side by side**, not two tabs of one window. A prize goes only to a page that is in front, so a player tab left in the background gets its prize when you switch back to it, and its time then looks slow.

1. Open https://playclink.duckdns.org/host. No password. Load a sample set or type your own questions, then press **Create show**.
2. The prize pool locks: a demo sponsor pays one hold invoice per question to the show's payment hub. **Ready check** shows it.
3. Open **Big screen** in one window (it has a QR code) and the **player link** in another browser or on a phone. Join as in step 1.
4. When the player shows as ready, press **Start show**. Use **Reveal** and **Next** for each question. Prizes go out at each reveal.
5. The wrap-up screen has payout reports (CSV), the proof link and **Run it again**, which opens a new show with the same questions.

### 3. Check a finished show (2 minutes, nothing to install)

Open the [proof page of show 979a6c9e](https://playclink.duckdns.org/proof/979a6c9e), a test show played by 3 labelled bots (8 of 8 prizes paid, median 890 ms).

1. **The fingerprint**: a hash of the answer key and a secret salt, published when the show was created. The page recomputes it in your browser from the revealed key and shows whether it matches.
2. **Where the pool went**: each question's part of the sponsor's prize pool, settled or refunded.
3. **Payouts**: every prize with its time, and the receipt (preimage) your browser checks against the payment hash.
4. **Channels**: the grant, channel and close transactions, each linked to the CKB testnet explorer.

### Limits on the live site

The live site pays prizes from our testnet wallets, so it has limits. You will see a message if you hit one.

| Limit | Value |
|---|---|
| Players per room | 20 |
| Rooms open at once | 8 in total, 2 per network address |
| New wallets | 30 per network address per hour |
| Scheduled start | up to 4 hours ahead |
| Rooms nobody joins, solo rounds that never start | closed after 30 minutes |

## How it works

```mermaid
sequenceDiagram
  participant P as Player's browser (Fiber node)
  participant S as Show server
  participant H as Payment hub (Fiber node)
  participant C as CKB testnet
  P->>S: join the show
  S->>C: 162 CKB welcome grant to the player's address
  S->>H: open a one-way channel to the player (400 CKB)
  H->>P: channel ready
  Note over P,S: question
  P->>P: make an invoice for the prize
  P->>S: answer + invoice
  Note over S: reveal: grade answers
  S->>H: pay each right answer's invoice
  H->>P: prize over the channel (about a second)
  P->>H: cash out: close the channel together
  H->>C: close transaction: winnings + reserve to the player
```

1. **Join.** The page starts a Fiber node in the browser (`@nervosnetwork/fiber-js`). The server sends the new wallet a 162 CKB grant, then the hub opens a one-way channel to it. Returning players with an open channel are ready in seconds.
2. **Answer.** With each answer the player's node creates an invoice for the prize. The server checks it is payable to that node, for the right amount, and never used before.
3. **Reveal.** The server grades the answers and the hub pays each right answer's invoice. One payout per player per question, enforced in the database.
4. **Prize pool.** Before the show the sponsor pays one hold invoice per question to the hub. At the end, the parts for questions that paid someone are settled and the rest are cancelled, which refunds the sponsor.
5. **Proof.** The answer key is committed before the first question and revealed after the last. The proof page lets anyone check the key, the pool and every payment.
6. **Cash out.** The player's node closes the channel cooperatively, and the balance goes to an address only the player's browser holds the key for. From the wallet page the player can then send everything to any CKB address they control, signed in the browser.

Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/PAYMENTS.md](docs/PAYMENTS.md).

## How it uses Fiber

| Fiber feature | What Clink! uses it for |
|---|---|
| fiber-js (Fiber node compiled to WebAssembly) | Every player's wallet is a real Fiber node in a browser tab |
| One-way channels | The hub can pay the player; the player never needs funds to receive |
| Invoices created on the player's device | Proof of delivery for each prize, and protection against paying the same answer twice |
| Hold invoices | The sponsor locks the prize pool before the show; unused parts go back |
| Cooperative close | Cash-out to the player's own on-chain address |

What we learned about Fiber on the way, including why the welcome grant is 162 CKB, is in [docs/ARCHITECTURE.md § 9](docs/ARCHITECTURE.md#9-what-we-learned-about-fiber).

## What is live and what is simulated

| Part | Status |
|---|---|
| Fiber nodes, grants, channels, prizes, prize pool, cash-out | Live on CKB testnet |
| Sponsor | A real Fiber node with a real channel, but run by us |
| Players so far | One show with real people on 17 Dec: the developer and two friends, on 2 Android phones and a laptop; 15 of 15 prizes paid, all 3 cashed out ([proof](https://playclink.duckdns.org/proof/b4e08178)). Everything else: labelled bots, simulated phones and our own checks |
| Phones | Two real Android phones played the 17 Dec show. A full show also passed in an Android emulator and an iPhone simulator; no real iPhone yet |
| Prizes | Testnet CKB, no cash value. Mainnet and stablecoins are not built |

Bot shows are titled `[test, bots]`, and their proof pages say how many players were bots. Full table with evidence: [docs/LIVE-VS-MOCKED.md](docs/LIVE-VS-MOCKED.md).

## Run it locally

The whole stack (two Fiber nodes, the show server and the app) runs with Docker. You need Docker with Compose (x86_64 or ARM, including Apple Silicon Macs) and an internet connection for CKB testnet.

```sh
git clone https://github.com/Manuel-dev01/clink.git
cd clink
docker compose -f infra/docker/compose.yml up --build
```

The first start makes its own testnet keys, claims testnet CKB from the faucet for the hub, the treasury and the sponsor, and opens the sponsor's channel to the hub. That takes a few minutes. When `http://127.0.0.1:8787/api/health` answers, open http://127.0.0.1:8787/host and follow [Try it](#try-it).

To fill a show with two labelled bot players (use the "Warm-up round" sample when you create it):

```sh
docker compose -f infra/docker/compose.yml run --rm bots <showId> 2 --key content/warmup.json
```

Stop with `docker compose -f infra/docker/compose.yml down`. This keeps the keys and data; `down -v` deletes them, and the testnet CKB with them.

GitHub Actions runs exactly these steps on an empty machine and plays a two-bot show ([Docker stack workflow](.github/workflows/docker.yml)).

Running without Docker (Node 24 and the `fnn` binary) and deploying to a server: [docs/RUNBOOK.md](docs/RUNBOOK.md).

## Configuration

The server reads `server/.env`; every key and its default is in [server/.env.example](server/.env.example). The ones you are most likely to change:

| Key | Default | What it does |
|---|---|---|
| `HOST_TOKEN` | none | Operator token for `/host?operator`, which controls every show. Set it before going online |
| `HUB_RPC`, `HUB_PUBLIC_ADDR` | local hub | The hub's JSON-RPC (never exposed) and the address browsers dial |
| `GRANT_CKB`, `CHANNEL_CKB` | 162, 400 | Welcome grant and channel size |
| `ESCROW`, `SPONSOR_RPC` | off | Lock each show's prize pool with hold invoices from a sponsor node |
| `PUBLIC_ROOMS`, `ROOM_*` | on | Self-serve hosting at `/host` and its limits |
| `NEW_WALLETS_PER_IP_HOUR` | 30 | New wallets per network address per hour |

## Repository layout

```
app/        React + Vite web app: landing, player, wallet, host, big screen, proof and sponsor pages
server/     Show server (Fastify, WebSocket, SQLite): shows, onboarding, payouts, escrow, proof data
scripts/    Bots, end-to-end and phone checks, key and funding tools, measurement spikes
infra/      Docker stack, fnn configs, nginx, systemd units, server setup and deploy scripts
content/    Sample question sets
docs/       Architecture, payments, testing, live vs simulated, runbook
spikes/     Lab notes from the first days: measurements that shaped the design
```

## Tests and checks

| Check | What it covers | Where |
|---|---|---|
| Server tests | Payout rules, onboarding, rooms, escrow, commit–reveal, reports (59 tests) | `npm ci && npm -w server test` |
| CI | Typecheck, server tests and app build on every push | [ci.yml](.github/workflows/ci.yml) |
| Docker stack | The local setup on an empty machine, then a full two-bot show | [docker.yml](.github/workflows/docker.yml) |
| Phones | A full show on the live site in an Android emulator and an iPhone simulator | [phones.yml](.github/workflows/phones.yml) |
| Live bot show | Labelled bots play a show on the live site | [live-show.yml](.github/workflows/live-show.yml) |
| Uptime | The live site loads, the hub answers, enough test funds remain, the TLS certificate is valid; twice an hour | [uptime.yml](.github/workflows/uptime.yml) |

Load tests (15 and 30 bots), phone results and the code audit are in [docs/TESTING.md](docs/TESTING.md).

## Known limitations

- Testnet only. Prizes are testnet CKB with no cash value.
- Only one show with real people so far (3 players, 17 Dec). Every other show was played by labelled bots, simulated phones or our own checks, and no real iPhone has been tested.
- Real phones so far: two Android phones in the 17 Dec show. iPhone has only passed in Apple's simulator.
- "About a second" holds for small shows. With 15 bots the median payout was 1.9 s, with 30 bots 8.2 s (all bots on one laptop; the cause is not proven).
- The player's page must be open and in front to receive a prize. A prize for a closed or hidden page waits and is paid when the page is back.
- The show server holds the answer key during the show. The proof page lets anyone check afterwards that it wasn't changed.
- Joining doesn't yet prove that the player owns their wallet key: someone who knows a player's public key could answer for them and cost them a prize, though never receive it.
- A sponsor's part of the pool for a question is used whole if anyone wins it, even if fewer people won than it covers.
- Wallet keys are stored unencrypted in the browser. Clearing the site's data loses the wallet unless you backed up its key first (Back up your wallet key on `/wallet`; the backup file is encrypted with your password). The backup reaches coins on-chain, so prizes still inside an open prize channel need a cash-out first.
- One rare case after a forced channel close could pay a prize twice. It has never been seen ([docs/PAYMENTS.md](docs/PAYMENTS.md#players-who-arent-ready--drop)).

## What's next

- Stablecoin prizes on mainnet, for shows with real money.
- Receiving while the app is closed, through Fiber's hosted LSP (a service that keeps a node online for the player), for a daily quiz played in the player's own time.
- Signed joins, and protection against one person playing with many wallets.
- Testing on real iPhones, and real shows with community managers of small crypto projects, our first hosts.

## Documentation

| Document | What's in it |
|---|---|
| [ARCHITECTURE](docs/ARCHITECTURE.md) | Components, flows, data, deployment, what we learned about Fiber, trust model |
| [PAYMENTS](docs/PAYMENTS.md) | Payout states and retries, how double payments are prevented, sponsor escrow, measurements |
| [TESTING](docs/TESTING.md) | Load tests, phone tests, CI, the code audit |
| [LIVE-VS-MOCKED](docs/LIVE-VS-MOCKED.md) | What is real, what is simulated, with evidence |
| [RUNBOOK](docs/RUNBOOK.md) | Run without Docker, deploy to a server, host a show, troubleshooting |
| [DECISIONS](DECISIONS.md) | Why it's built this way, decision by decision |
| [spikes/SPIKES.md](spikes/SPIKES.md) | Lab notes and measurements from the first days |

Built by Olamiye Emmanuel for the Fiber Network Product Hackathon.
