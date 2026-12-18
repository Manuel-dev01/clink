# Clink! architecture

How Clink! is built: the parts, how a show runs from join to cash-out, where data lives, and what we learned about Fiber along the way. Everything runs on CKB testnet.

Versions are pinned: fnn v0.10.1 (tag commit `d9b6bbd`) and `@nervosnetwork/fiber-js` 0.10.1. Live deployment: https://playclink.duckdns.org (app; the older https://clink.45-32-179-191.sslip.io serves the same site) and `hub.45-32-179-191.sslip.io` (the hub's WebSocket address).

## Contents

1. [Overview](#1-overview)
2. [Components](#2-components)
3. [Deployment](#3-deployment)
4. [A show from start to end](#4-a-show-from-start-to-end)
5. [Player onboarding](#5-player-onboarding)
6. [Answers and payouts](#6-answers-and-payouts)
7. [Prize pool, proof and cash-out](#7-prize-pool-proof-and-cash-out)
8. [Real-time messages and HTTP API](#8-real-time-messages-and-http-api)
9. [What we learned about Fiber](#9-what-we-learned-about-fiber)
10. [Data](#10-data)
11. [Trust model and security](#11-trust-model-and-security)
12. [Performance](#12-performance)
13. [Code map](#13-code-map)

## 1. Overview

A show has a host, players, an optional sponsor and a payment hub.

- **Players** each run a Fiber node in their browser tab. The node has no funds at first, so the show server sends it a small on-chain grant, and the hub opens a **one-way channel** to it. From then on the player can only receive.
- With every answer, the player's node creates an **invoice** for the prize. At the reveal, the hub pays the invoices of the right answers over the channels. A prize takes about a second.
- A **sponsor** can lock the prize pool before the show: one **hold invoice** per question, paid by the sponsor's node to the hub and held until the show ends.
- The **answer key** is committed before the first question and revealed after the last, so anyone can check on the proof page that it didn't change.
- At the end the player **cashes out**: their node closes the channel cooperatively and the balance goes to an address whose key only their browser holds.

Main design choices, each explained below:

| Choice | Why |
|---|---|
| A real Fiber node in the browser, no custodial balance | The prize is the player's the moment it lands; nothing to withdraw from us |
| One-way channels from the hub | Players never need funds to receive; the hub's channel funds can't be spent by the player against it |
| A 162 CKB grant before the channel | The receiving side of a one-way channel still has to put in a reserve ([§ 9.1](#91-the-reserve-grant)) |
| One invoice per answer, made on the player's device | Proof of delivery (the preimage) and a database key against paying twice |
| Hold invoices for the prize pool | The sponsor's money is locked but not spent until the show decides |
| Commit–reveal of the answer key | The host holds the key; anyone can check it wasn't changed |

## 2. Components

| Component | What it is | Where it runs | Code |
|---|---|---|---|
| Web app | Vite + React single-page app: landing, player, wallet, host, big screen, proof and sponsor pages | Browser; built files served by nginx | `app/src/main.tsx` |
| Browser Fiber node | fiber-js 0.10.1, WebAssembly and workers in one ~16 MB module, loaded only when a wallet starts. Its only peer is the hub. Auto-accepts the hub's channel | Player's tab. Needs cross-origin isolation (COOP/COEP headers) | `app/src/lib/fiberNode.ts`, `app/src/player/node.ts` |
| Player keys | `fiberKey` (node identity) and `ckbKey` (on-chain: receives the grant, funds the reserve, receives the cash-out) | Browser IndexedDB | `app/src/lib/keystore.ts` |
| Show server | Node + TypeScript (Fastify, WebSocket, SQLite). Shows, rooms, onboarding, payouts, escrow, event log, HTTP API | VPS, `127.0.0.1:8787` | `server/src/main.ts` |
| Hub | fnn v0.10.1. Opens channels to players, pays prizes, holds the sponsor's invoices | VPS; P2P on 8228 (also behind nginx as WSS), RPC on `127.0.0.1:8227` only | `infra/fnn/hub.prod.yml`, `server/src/hub.ts` |
| Treasury | A plain testnet key (not a Fiber node) that signs batched grant transactions | Key file on the VPS, read by the server | `server/src/ckb.ts` |
| Sponsor node | A second fnn v0.10.1 in the sponsor's role, with a channel to the hub. Run by us for the demo | VPS, `127.0.0.1` only | `infra/fnn/sponsor.prod.yml`, `server/src/escrow.ts` |
| CKB RPC | Public testnet endpoints. The hub and sponsor reach them through a small local relay that serves the genesis block from memory | Public; relay on `127.0.0.1:8115` | `server/src/ckbProxy.ts`, `server/src/config.ts` |
| nginx | TLS, the built app with COOP/COEP headers, `/api` and `/ws` to the server, and the hub's WebSocket address | VPS | `infra/nginx/gbam.conf` |

## 3. Deployment

```mermaid
flowchart LR
  subgraph Browser["Player's browser tab (cross-origin isolated)"]
    UI[Web app]
    FN[fiber-js node]
    IDB[(IndexedDB: keys, channel state)]
    UI --- FN --- IDB
  end
  subgraph VPS["VPS (1 vCPU, 2 GB, Ubuntu 24.04)"]
    NG[nginx :443]
    SV[show server 127.0.0.1:8787]
    DB[(SQLite)]
    HUB[hub fnn: P2P 8228, RPC 127.0.0.1:8227]
    SP[sponsor fnn, 127.0.0.1]
    PX[CKB RPC relay 127.0.0.1:8115]
    SV --- DB
    SV -- JSON-RPC --> HUB
    SV -- JSON-RPC --> SP
    SP -- channel --> HUB
    HUB --> PX
    SP --> PX
  end
  CKB[(CKB testnet RPC)]
  UI -- "HTTPS /api, WSS /ws" --> NG --> SV
  FN -- "WSS P2P (hub address :443)" --> NG --> HUB
  FN -- "HTTPS JSON-RPC" --> CKB
  PX --> CKB
  SV -- "grants, balances" --> CKB
```

| Port | Bound to | Used by | Public |
|---|---|---|---|
| 443 | nginx | App, `/api`, `/ws`, and the hub's WSS address | Yes |
| 80 | nginx | Certificate renewal, redirect to 443 | Yes |
| 8228 | `0.0.0.0` | Hub P2P (TCP and WebSocket) | Yes, for native Fiber peers |
| 8227 | `127.0.0.1` | Hub JSON-RPC | No, never proxied |
| 8787 | `127.0.0.1` | Show server | Through nginx only |
| 8115 | `127.0.0.1` | CKB RPC relay | No |

The services run under systemd as user `gbam`: `gbam-ckb-proxy`, `gbam-hub`, `gbam-sponsor`, `gbam-server`, plus a backup timer. `infra/deploy.sh` refuses to deploy while a show is open, backs up the database and fnn stores first, and only fast-forwards from GitHub. Setup and operations: [RUNBOOK.md](RUNBOOK.md).

## 4. A show from start to end

A show's status goes `lobby → running → ended`. While running, each question goes `question → locked → reveal`.

| Step | What happens | Code |
|---|---|---|
| Create | Host submits questions at `/host`. The server validates them, commits to the answer key, creates the escrow invoices if enabled, and returns a host key once (only its hash is stored) | `createRoom` in `server/src/rooms.ts`, `createShow` in `server/src/show.ts` |
| Lobby | Players join and get onboarded ([§ 5](#5-player-onboarding)). The big screen shows a QR code. An optional scheduled start shows a countdown; the host still presses Start | `join`, `schedule` |
| Question | The server sends the question with a deadline. Players answer with an invoice ([§ 6](#6-answers-and-payouts)) | `start`, `next`, `answer` |
| Locked | At the deadline, or when the host reveals, no more answers are accepted. The reveal waits for answers still being checked | `lock`, `reveal` |
| Reveal | Answers are graded, payouts are created and sent. Only one reveal can run at a time | `reveal`, `createPayouts` in `server/src/payouts.ts` |
| End | Ending during a question reveals it first. The answer key and salt are published; escrow parts are settled or refunded | `finish`, `end` |

**Rooms.** Anyone can open a room at `/host` without an account. Public rooms are paid from our testnet wallets, so they are limited (`ROOM_*` in `server/.env.example`): 20 players, 8 rooms open at once and 2 per network address, starts at most 4 hours ahead, and rooms nobody joins close after 30 minutes. The operator console (`/host?operator`, Bearer `HOST_TOKEN`) controls every show.

**Solo round.** "Play a 3-question round alone" on the landing page opens a one-seat room through the same public API and keeps its host key in the browser. The player page then drives the room itself with the same host calls (start, reveal, next) once the player's channel is ready and linked to the hub (`app/src/player/solo.ts`). Payouts, onboarding and escrow are the ordinary ones.

## 5. Player onboarding

```mermaid
sequenceDiagram
  autonumber
  participant P as Player's browser node
  participant S as Show server
  participant H as Hub
  participant T as Treasury
  participant C as CKB testnet
  P->>H: connect over WSS
  P->>S: hello {showId, pubkey, address, name}
  S->>C: balance of the player's address
  alt less than 162 CKB
    S->>T: grant wave (every 10 s, up to 60 players, only nodes the hub can see)
    T->>C: one transaction, one 162 CKB output per player
    C-->>S: committed (16–29 s measured)
  end
  S->>H: open_channel {pubkey, 400 CKB, one_way}
  H->>P: OpenChannel (funding 300 = 400 minus the hub's reserve)
  P->>H: auto-accept, adds a 100 CKB reserve from the grant
  H->>C: funding transaction
  H-->>P: ChannelReady
  S-->>P: channel_status: ready
```

Stages in `players.stage`: `new → grant_queued → granting → open_queued → opening → ready`, or `failed`.

- **Returning players** with a ready channel skip straight to ready; a wallet already holding 162 CKB skips the grant.
- **Grants** go in batches to wallets the hub can already see, so a script that only sends hellos gets nothing. At most 30 new wallets per network address per hour.
- **No double grant.** If the wait for a grant transaction fails after it was sent, the players stay `granting` and the transaction is watched for up to 15 minutes; a later wave checks the balance of anyone granted before.
- **Opens** run 8 at a time. A failure on the player's side gets 3 attempts, one on ours (such as an RPC timeout) up to 10. An open nobody answers is abandoned after 60 s; a funded open waiting for an absent player is parked and doesn't hold a slot.
- **During and after cash-out.** A hello while the channel is closing changes nothing until the close is recorded. A hello to an ended show onboards the player again only if a prize of theirs is still waiting.
- **Staying linked.** The browser node redials the hub if the link drops, and tells the server whether it is linked; the server also tells each player when the hub can't see their node. A Safari page that was reloaded keeps its old connection for about 72 s, so the server drops a dead link that is in the way.

## 6. Answers and payouts

1. When a question opens, the player's node prepares an invoice for the prize (`makeInvoice` in `app/src/player/node.ts`). The tap sends the choice and the invoice together.
2. The server checks the invoice with the hub's `parse_invoice`: testnet currency, the exact prize amount, payable to this player's node, not expiring within 5 minutes, and a payment hash never used before (`checkInvoice` in `server/src/invoices.ts`).
3. At the reveal, one payout row is created per right answer. `UNIQUE (show_id, q, pubkey)` makes a second one impossible.
4. The payout engine sends up to 25 payments at once, and only to players who can receive right now: a ready channel with room for the prize, the node visible to the hub, the page in front and linked (`canReceive` in `server/src/payouts.ts`). Anyone else's prize waits, without using an attempt, and goes out when they're back.
5. Each attempt is recorded before it is sent. A retry happens only after a definite failure, at most twice: first with a fresh invoice from the player's node, then by keysend. While an attempt is in flight or unknown, nothing else is sent for that payout; a reconcile loop asks the hub every 5 s.
6. The player sees the prize land with its time; the big screen and host see the payout feed.

The full rules, every state, the measurements and the one known double-payment case are in [PAYMENTS.md](PAYMENTS.md).

## 7. Prize pool, proof and cash-out

**Prize pool (escrow).** When a show is created, the server makes one preimage per question and the hub creates a hold invoice for each (`new_invoice` with a payment hash and no preimage). Each invoice's description carries the show's answer-key commitment. The sponsor's node pays them; the hub holds the payments without being able to settle them. At the end, a question's part is settled if at least one prize for it was delivered, and cancelled otherwise, which returns it to the sponsor. Part size is `prize × min(max players, 10)`. A held payment can lapse after about 4 hours (fnn v0.10.1's default final expiry of 160 minutes plus the payer's random extra), which is why rooms can be scheduled at most 4 hours ahead. Code: `server/src/escrow.ts`; details in [PAYMENTS.md](PAYMENTS.md#sponsor-escrow).

**Commit–reveal.** At creation the server stores `sha256(canonical_json(questions) || salt)` and logs it as the show's first event (`server/src/commit.ts`). At the end it publishes the questions with their answers and the salt. The proof page recomputes the hash in the browser (`app/src/lib/commit.ts`). Changing the key after creation would be detected; leaking it to a player would not.

**Proof page.** `/proof/<id>` reads `/api/shows/<id>/proof`: the commitment and its check, each payout with its time and receipt (the browser checks each preimage against its payment hash), the prize pool's parts and what happened to each, and the grant, channel and close transactions linked to the explorer. Bot shows say how many players were bots.

**Cash-out.** The player's node calls `shutdown_channel` with its own address as the close script (`cashOut` in `app/src/player/node.ts`). The hub co-signs and the close transaction pays the winnings plus the 100 CKB reserve to the player. The server notices the closed channel and records the close transaction (`channelGone` in `server/src/onboarding.ts`). Players can instead keep the channel for the next show and be ready in seconds. Cash out is disabled while a prize of the show is still on its way.

**Send to another wallet.** With no channel open (and only once a cash-out's closing transaction is confirmed, so the payout isn't left behind), the wallet page (`/wallet`) can move everything at the browser's address to any CKB testnet address (`app/src/player/SendOut.tsx`). The browser builds and signs the transaction with its own `ckbKey` through `@ckb-ccc/core`: it collects only plain cells (no type script, no data), puts everything in one output to the given address minus the fee, and refuses if the key's address doesn't match the node's funding address or if the address is a mainnet (`ckb1`) one. No server call is involved. Checked on testnet on 17 Dec: send `0x735e9880…7b31`, one output of 181.99998827 CKB, committed.

**Key backup and recovery.** The wallet page also offers **Back up your wallet key** (`app/src/player/BackupKey.tsx`): after a warning it shows the `ckbKey` as 0x hex (with copy) and saves it as a password-protected JSON file (`app/src/lib/backup.ts`): AES-GCM-256 under a key derived from the password with PBKDF2-SHA-256 (600,000 rounds), with the address bound in as associated data so an edited file won't open. **Recover coins from a backup key** (`app/src/player/RecoverKey.tsx`) works in any browser: it opens a backup file with its password, or takes a pasted key, then reads the address and balance from the chain. From there the player can send everything to an address they choose with the same send panel. In a browser that has no wallet yet, they can instead make it that browser's wallet (`restoreCkbKey` in `app/src/lib/keystore.ts`): the node gets a fresh identity (`fiberKey`) and keeps the address and coins of the restored `ckbKey`. Onboarding sees the funded address and skips the grant (`onboard` in `server/src/onboarding.ts`). The key never goes to our server, and restoring never overwrites an existing wallet, so an open channel is never affected. The backup covers on-chain coins; prizes in an open channel reach that address only when the channel closes. Checked on testnet on 17 Dec, see TESTING.md.

## 8. Real-time messages and HTTP API

One WebSocket per page (`/ws`, client in `app/src/lib/ws.ts`). It reconnects with backoff, re-sends its greeting, and pings every 20 s; a socket that hasn't answered since the last ping is dropped and reopened. The server closes a socket that sends more than 30 messages in a second.

| Direction | Messages |
|---|---|
| Page → server | `hello` (join as a player), `watch` (big screen, host, proof), `answer`, `invoice_for` (fresh invoice for a retry), `visibility`, `hub_link`, `cashout_started`, `cheer`, `ping` |
| Server → page | `state`, `me`, `my_answers`, `grant_sent`, `channel_status`, `question`, `reveal`, `payout`, `request_invoice`, `show_end`, `answer_ok`, `hub_peer`, `hub_ok`, `leaderboard`, `my_rank`, `cheer`, `cheer_ok`, `error`, `pong` |

| HTTP route | Use |
|---|---|
| `GET /api/config` | Hub address, CKB RPC for the browser node, grant and channel sizes |
| `GET /api/health` | Hub status and how many new players and paid questions the wallets can still fund |
| `GET /api/shows/:id`, `/proof`, `/escrow`, `/leaderboard` | Public show state, proof data, prize pool, standings |
| `POST /api/rooms`, `GET /api/rooms/limits` | Open a public room; its limits |
| `POST /api/host/shows/:id/{start,reveal,next,end,schedule}` | Run a show (room host key or operator token) |
| `GET /api/host/shows/:id/stats`, `/report` | Live metrics and reports for the host |
| `GET`/`POST /api/host/shows`, `GET /api/host/treasury` | Operator only |

## 9. What we learned about Fiber

These shaped the design. Each was measured on testnet; the lab notes are in [spikes/SPIKES.md](../spikes/SPIKES.md).

### 9.1 The reserve grant

A new browser wallet holds 0 CKB, but the side that accepts a one-way channel still has to put in its own reserve: the occupied capacity of its closing cell plus a 1 CKB shutdown fee, 99 + 1 = 100 CKB (fnn v0.10.1, `crates/fiber-lib/src/fiber/config.rs`: `DEFAULT_MIN_SHUTDOWN_FEE`, `MIN_OCCUPIED_CAPACITY`; `channel.rs`: `reserved_capacity`). The funding input must also leave a valid change cell of at least 61 CKB.

- A 101 CKB grant failed: `can not create change cell, left capacity=0.99999863`, and the hub's channel vanished from `list_channels`.
- A 162 CKB grant worked (committed in 22.9 s). At close the player got 125 CKB: 25 in prizes plus the 100 reserve, minus a 0.00000528 CKB fee.
- The player keeps the whole grant: 100 back at close, about 62 CKB as change from the start.

So `GRANT_CKB=162` and the app's `RESERVE_CKB = 100`.

### 9.2 The auto-accept threshold excludes the opener's reserve

Bot wallets at first never accepted the hub's channel: the hub sat in `NegotiatingFunding` with no error. The opener's `OpenChannel` message carries its funding after its own 100 CKB reserve (300 for a 400 CKB channel), and the acceptor auto-accepts only if that is at least its threshold. We had set the threshold to the channel size, 400. The fix: threshold = channel size − 100 (`minChannelCkb` in `app/src/lib/fiberNode.ts`). The `open_channel` RPC's `funding_amount` includes the reserve, while the threshold is compared without it; the fnn docs don't say so.

### 9.3 Other constraints

| What we measured | Design consequence |
|---|---|
| fnn won't reuse a cell that an in-flight funding transaction is spending: 10 parallel opens on 2 cells gave 1 ready, 9 dropped | The hub's wallet is split into many cells (`scripts/split-cells.ts`); the live hub was funded with 40 × 450 CKB cells |
| Failed opens are kept as `Closed` with `FUNDING_ABORTED` and a `failure_detail`, hidden from plain `list_channels` | The open queue reads them to decide whether to retry |
| The hub builds funding transactions one at a time, about 16–20 s each | Opens start in the lobby; 9 parallel opens took 282 s at the median |
| An open the other side never answers stays in `OUR_INIT_SENT` | Abandoned after 60 s and retried |
| A browser node dials its bootnode once and never redials | The app redials the hub itself |
| fnn force-closes a channel whose peer hasn't acknowledged a payment within 30 s | Prizes go only to pages that are open, in front and linked ([PAYMENTS.md](PAYMENTS.md#players-who-arent-ready--drop)) |
| A receiver can't read keysend `custom_records` | One invoice per answer, made on the player's device |
| A payment from player to hub fails: outbound liquidity 0 | Confirms the channel is one-way |
| Safari keeps a reloaded page's old WebSocket for about 72 s, and the hub refuses the new one as a duplicate | The page reports whether it's linked; prizes wait, and the server drops the dead link |

## 10. Data

| Store | Where | Contents |
|---|---|---|
| Server database | SQLite (`node:sqlite`, WAL); `/opt/gbam/data/gbam.sqlite` on the VPS | `shows`, `players`, `show_players`, `answers`, `payouts`, `payout_attempts`, `grants`, `escrow_tranches`, `events` (`server/src/db.ts`). Amounts in shannons. `events` is append-only and feeds the proof page |
| Hub store | `/opt/gbam/data/hub` | Channels, payments, invoices; synchronous writes |
| Hub key | `/opt/gbam/data/hub/ckb/key` | Encrypted by fnn with a password kept in `/opt/gbam/.secrets` |
| Treasury key | `/opt/gbam/.secrets/treasury.key` | Plain key, mode 600, owned by `gbam` |
| Player keys | Browser IndexedDB `gbam-keys` | `fiberKey`, `ckbKey`; unencrypted |
| Player channel state | Browser IndexedDB `gbam-testnet-main` | The fiber-js node's store |
| CKB testnet | Chain | Grants, channel funding, close transactions |

Backups of the database and the fnn stores run on a systemd timer and before every deploy (`infra/backup.sh`).

## 11. Trust model and security

**What the operator (hub and show server) can do**
- Grade answers: the server holds the answer key. Commit–reveal makes a change detectable, not a leak.
- Delay or refuse a payout or a channel open. Every payout and its reason is on the proof page.
- See answers, display names and browser details in its database, and connecting addresses in nginx logs.
- Get back the unspent part of each channel at close (the hub funds 400 CKB, up to 300 of it as prizes).

**What it cannot do**
- Spend the player's change cell or cash-out: both are locked to the player's `ckbKey`, which exists only in the browser.
- Take back a prize: once paid, it is part of the channel state both nodes have signed, and the player's node never pays the hub.
- Pay one answer twice or reuse an invoice: unique keys in the database. One rare case after a forced close could still pay twice ([PAYMENTS.md](PAYMENTS.md#players-who-arent-ready--drop)).

**On the player's side**
- Keys are unencrypted in IndexedDB. Clearing the site's data loses the wallet unless its key was backed up (Back up your wallet key on `/wallet`, a password-protected file); a backup reaches coins on-chain, so anything still in an open channel is lost. Every show ends with a Cash out or Keep choice.
- Only cooperative close is in the app. If the hub disappeared, the player's channel would need a force close, which the app doesn't offer.
- A prize needs the page open and in front; it waits otherwise.
- One wallet per browser profile: a Web Lock stops a second tab starting the node.
- The server doesn't yet check that a player owns the node key they join with. Someone who knows a player's public key and address could answer for them and cost them a prize. Prizes are always sent to that player's node (`checkInvoice` checks the payee), so nobody else can receive them. Fix: sign a server challenge with the node key on join.
- Display names are public and can be linked to payouts on the proof page.

**Hosting and the server**
- A room's host key is returned once and stored only as a hash. The browser keeps it, and the private host link carries it after `#`, which browsers don't send to servers.
- A host can play in their own room and knows the answers. With testnet prizes nothing is lost; with real money this needs its own control.
- The hub's RPC is never exposed. The server rejects malformed messages, limits messages per connection, and logs errors in its background loops instead of stopping.

## 12. Performance

| Measure | Value | Where |
|---|---|---|
| Browser node start | 4.2–4.4 s; page load to node ready 5.9–7.1 s | laptop, Dec 13 |
| Grant committed | 16–29 s | testnet, Dec 13 |
| Channel ready after open | 80 s for one; 282 s median for 9 at once | local hub, Dec 13 |
| Join to ready, live site | 115 s for one new player (17 Dec); 136 s median with 15 bots, 324 s with 30 | VPS |
| Prize latency, reveal to paid | 0.6–2.5 s for one player (live checks, 16–17 Dec); 665 ms median with 3 bots, 1.9 s with 15, 8.2 s with 30 (all bots on one laptop) | VPS |
| Cooperative close | committed 43 s after the request | testnet, Dec 13 |

Load-test details: [TESTING.md](TESTING.md).

## 13. Code map

| Area | Files |
|---|---|
| Show engine: create, join, answer, reveal, end | `server/src/show.ts`, `server/src/commit.ts` |
| Rooms and limits | `server/src/rooms.ts`, `server/src/config.ts` |
| Onboarding: grants, channel opens | `server/src/onboarding.ts`, `server/src/ckb.ts`, `server/src/hubState.ts` |
| Payouts | `server/src/payouts.ts`, `server/src/invoices.ts` |
| Escrow | `server/src/escrow.ts` |
| HTTP and WebSocket | `server/src/main.ts`, `server/src/notify.ts` |
| Proof data, stats, reports | `server/src/show.ts` (`proofData`), `server/src/stats.ts`, `server/src/reports.ts` |
| Browser node and wallet | `app/src/lib/fiberNode.ts`, `app/src/player/node.ts`, `app/src/player/useWallet.ts`, `app/src/lib/keystore.ts` |
| Pages | `app/src/landing`, `app/src/player`, `app/src/host`, `app/src/screen`, `app/src/proof`, `app/src/sponsor` |
| Solo round | `app/src/player/solo.ts` |
| Deployment | `infra/` |
