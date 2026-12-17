# ARCHITECTURE (draft: facts; rewrite the prose yourself)

CKB testnet only. Versions pinned: fnn v0.10.1 (tag commit `d9b6bbd`), `@nervosnetwork/fiber-js` 0.10.1 (DECISIONS.md, `app/package.json`).

Live deployment: https://clink.45-32-179-191.sslip.io (app) and `hub.45-32-179-191.sslip.io` (hub WSS). Vultr vc2-1c-2gb, London, Ubuntu 24.04 (DECISIONS.md).

## 1. Components

| Component | What it is | Where | Code / config |
|---|---|---|---|
| Player app | Vite + React SPA. Routes `/s/:id` (player), `/host`, `/screen/:id`, `/proof/:id` | Browser; served by nginx from `/opt/gbam/app/dist` | `app/src/main.tsx`, `app/src/player/PlayerApp.tsx` |
| In-browser Fiber node | fiber-js 0.10.1 (WASM + workers in one ~16 MB ESM file). Only bootnode = the hub. Auto-accepts the hub's channel | Player's browser tab. Needs `crossOriginIsolated` (COOP/COEP) | `app/src/lib/fiberNode.ts` (`buildConfig`, `startPlayerNode`) |
| Player keys | `fiberKey` (node identity) + `ckbKey` (on-chain: receives grant, funds reserve, signs close). Unencrypted | IndexedDB `gbam-keys` / store `kv` / key `keys:main` | `app/src/lib/keystore.ts` |
| Show server | Node + TypeScript (Fastify, @fastify/websocket), run with `tsx`. Show engine, grant batcher, channel-open queue, payout engine, event log, HTTP API, WebSocket | VPS, `127.0.0.1:8787`, systemd `gbam-server` | `server/src/main.ts` |
| Hub | fnn v0.10.1. Opens one-way channels to players, pays their invoices | VPS, systemd `gbam-hub`; P2P `0.0.0.0:8228`; RPC `127.0.0.1:8227` | `infra/fnn/hub.prod.yml`, `server/src/hub.ts` |
| Treasury | A plain secp256k1 testnet key (not an fnn node). Signs batched reserve-grant txs; also used to top up the hub in separate cells | Key file `/opt/gbam/.secrets/treasury.key`, read by the server | `server/src/ckb.ts` (`sendGrantTx`), `scripts/lib/grant.ts` |
| Sponsor fnn + escrow | A second fnn v0.10.1 in the sponsor's role (run by us in our shows). Pays one hold invoice per question, each with the answer-key commitment in its description; the hub settles questions that paid out and cancels the rest (refund). Details: docs/PAYMENTS.md "Sponsor escrow" | VPS, systemd `gbam-sponsor`, P2P and RPC on 127.0.0.1 only. Local: RPC 8237, P2P 8238, WS 8239 | `server/src/escrow.ts`, `infra/fnn/sponsor.prod.yml`, `infra/fnn/sponsor.local.yml` |
| nginx | TLS (Let's Encrypt via certbot standalone). App domain: static app + COOP/COEP/CORP headers, proxies `/api/` and `/ws` to 8787. Hub domain: WSS terminated and proxied to fnn `127.0.0.1:8228` | VPS, nginx 1.24.0 (Ubuntu package) | `infra/nginx/gbam.conf` |
| CKB testnet RPC | Public endpoints `https://testnet.ckbapp.dev/`, `https://testnet.ckb.dev/rpc`. Browser nodes get one of them round-robin from `/api/config`; the server uses `testnet.ckbapp.dev`; the hub and sponsor nodes reach it through a small local proxy (`gbam-ckb-proxy`, 127.0.0.1:8115) that keeps the genesis block (SPIKES.md R2) | Public (Cloudflare-fronted, SPIKES.md S4) | `server/src/config.ts` (`ckbRpcUrls`, `ckbRpcServer`), `server/src/ckbProxy.ts`, `infra/systemd/gbam-ckb-proxy.service` |

Supporting scripts: `scripts/keygen.ts`, `scripts/peer-id.ts`, `scripts/split-cells.ts`, `scripts/balance.ts`, `scripts/rpc.ts`, `scripts/bots/bots.ts` (labelled headless-Chrome bots running the real player app), `scripts/e2e-show.ts`, `scripts/spikes/s{2,3,4}.ts`.

## 2. Topology

```mermaid
flowchart LR
  subgraph Browser["Player browser tab (COOP/COEP isolated)"]
    UI[Player app React]
    FN[fiber-js 0.10.1 node]
    IDB[(IndexedDB: keys + fiber-js store)]
    UI --- FN
    FN --- IDB
  end
  subgraph VPS["VPS (Vultr, Ubuntu 24.04)"]
    NG[nginx :443 TLS]
    SV[show server :8787 127.0.0.1]
    DB[(SQLite gbam.sqlite)]
    HUB[hub fnn v0.10.1 P2P :8228 / RPC 127.0.0.1:8227]
    HS[(fnn store /opt/gbam/data/hub)]
    TK[/treasury.key/]
    SV --- DB
    SV -- JSON-RPC --> HUB
    HUB --- HS
    SV -. reads .-> TK
  end
  CKB[(CKB testnet RPC)]
  UI -- "HTTPS /api, WSS /ws (APP_DOMAIN)" --> NG --> SV
  FN -- "WSS p2p (HUB_DOMAIN:443)" --> NG --> HUB
  FN -- "HTTPS JSON-RPC" --> CKB
  HUB --> CKB
  SV -- "grant txs, balances" --> CKB
  SP["sponsor fnn"] -- "hold invoices (prize pool)" --> HUB
```

## 3. Flows

```mermaid
sequenceDiagram
  autonumber
  participant P as Player app + fiber-js node
  participant S as Show server
  participant H as Hub fnn
  participant T as Treasury key
  participant C as CKB testnet

  Note over P: boot node (~4.2-4.4 s, S2), connect_peer hub (WSS)
  P->>S: WS hello {showId, pubkey, address, name}
  S->>C: balanceOf(address)
  alt balance < 162 CKB
    S->>S: stage grant_queued
    S->>T: grant wave every 10 s, up to 60 players
    T->>C: 1 tx, N outputs x 162 CKB
    C-->>S: committed (16-29 s measured)
  end
  S->>S: stage open_queued (waits until hub sees the peer)
  S->>H: open_channel {pubkey, 400 CKB, one_way: true, public: false}
  H->>P: OpenChannel (funding_amount = 300 = 400 - hub reserve)
  P->>H: auto-accept, contributes 100 CKB reserve from the grant
  H->>C: funding tx
  C-->>H: committed
  H-->>P: ChannelReady (80 s single open, 266-298 s for 9 parallel, S3 and S4)
  S-->>P: channel_status ready

  Note over P,S: question open
  P->>P: new_invoice(prize, Fibt, 1 h expiry)
  P->>S: answer {q, choice, invoice}
  S->>H: parse_invoice, then checkInvoice (amount, payee, expiry, hash unused)
  Note over S: reveal: grade, create payouts (UNIQUE show,q,pubkey)
  S->>H: send_payment {invoice} (up to 25 at once)
  H->>P: TLC over the channel
  P-->>H: preimage
  S->>H: get_payment -> Success + preimage
  S-->>P: payout success
  Note over S: proof page /proof/:id: commitment, salt+key after end, payouts with preimages, grant/channel/close txs

  Note over P,H: cash-out (optional, player may keep the channel)
  P->>H: shutdown_channel (cooperative, fee_rate 0x3e8, close_script = player lock)
  H->>C: close tx
  C-->>P: winnings + 100 reserve to player address
```

Code for each step:

| Step | Code |
|---|---|
| Node start, auto-accept config | `app/src/lib/fiberNode.ts` (`buildConfig`, `startPlayerNode`) |
| Threshold passed by the app (channel − 100) | `app/src/player/useWallet.ts` (`useWalletNode`, `minChannelCkb`) |
| Redial the hub when missing from `list_peers`; tell the server whether the node is linked | `app/src/player/node.ts` (`keepHubLink`) |
| Abandon own stale half-open channels (>90 s) on boot | `app/src/player/node.ts` (`abandonStaleOpens`) |
| hello → upsert player → join → onboard | `server/src/main.ts` (`case "hello"` in `/ws`), `server/src/onboarding.ts` (`upsertPlayer`, `onboard`) |
| Grant batcher (only to nodes the hub can see) | `server/src/onboarding.ts` (`grantWave`), `server/src/ckb.ts` (`sendGrantTx`) |
| Open queue (concurrency 8; 3 attempts for failures on the player's side, up to 10 for ours such as an RPC timeout; abandon unanswered opens after 60 s; park funded opens) | `server/src/onboarding.ts` (`openTick`, `abandonAndRetry`, `retryOrFail`) |
| Invoice per answer | `app/src/player/node.ts` (`makeInvoice`), `server/src/invoices.ts` (`checkInvoice`) |
| Reveal → payouts | `server/src/show.ts` (`reveal`), `server/src/payouts.ts` (`createPayouts`) |
| Payout attempts / retries / reconcile | `server/src/payouts.ts` (`canReceive`, `attempt`, `reconcile`, `recover`); rules in `docs/PAYMENTS.md` |
| Commit–reveal | `server/src/commit.ts`, `server/src/show.ts` (`createShow` commits, `end` reveals); browser check `app/src/lib/commit.ts` |
| Cash-out | `app/src/player/node.ts` (`cashOut`); server notices the closed channel in `server/src/onboarding.ts` (`channelGone`) |
| Proof data | `server/src/main.ts` (route `/api/shows/:id/proof`), `server/src/show.ts` (`proofData`), `app/src/proof/ProofApp.tsx` |

Onboarding stages (`players.stage`): `new → grant_queued → granting → open_queued → opening → ready` or `failed` (comment at the top of `server/src/onboarding.ts`). Returning players with a ready channel skip grant and open; players with ≥ 162 CKB on-chain skip the grant (`onboard`). A hello while the player's channel is closing (cash-out) changes nothing until the close is recorded, and a hello to an ended show onboards only a player who still has a prize waiting. If the wait for a grant tx fails after it was sent, the players stay `granting` and the tx is watched for up to 15 min (`confirmGrantLater`); a later wave checks the balance of anyone granted before, so a grant is never sent twice.

## 4. Finding 1: the reserve grant

A new browser wallet holds 0 CKB. The acceptor of a one-way channel still has to put in its own reserve.

- Reserve = occupied capacity of the acceptor's closing cell + `DEFAULT_MIN_SHUTDOWN_FEE`.
  - fnn v0.10.1 `crates/fiber-lib/src/fiber/config.rs:24` `DEFAULT_MIN_SHUTDOWN_FEE = 1 CKB`; `:29` `MIN_OCCUPIED_CAPACITY = 99 CKB`; `:32-33` `DEFAULT_AUTO_ACCEPT_CHANNEL_CKB_FUNDING_AMOUNT = 99 + 1 CKB`.
  - `crates/fiber-lib/src/fiber/channel.rs:6665` `reserved_capacity` = `occupied_capacity` (`:6674`, lock args padded to the commitment-lock args length) + `DEFAULT_MIN_SHUTDOWN_FEE`. `:6627` `get_funding_and_reserved_amount` subtracts it from the funding amount.
  - Occupied: 8 + 32 + 1 + 58 bytes = 99 CKB (SPIKES.md S3).
- The acceptor's funding input must also leave a valid change cell: ≥ 61 CKB for a secp256k1 lock (SPIKES.md S3).
- Measured (SPIKES.md S3, `spikes/results/s3.jsonl`, Dec 13):
  - 101 CKB grant: fails. Browser node log: `Failed to build CKB tx: balance capacity error: capacity not enough: can not create change cell, left capacity=0.99999863`. The hub's channel then disappears from plain `list_channels`.
  - 162 CKB grant: works. Grant tx `0x9d41e350…726c`, committed in 22.9 s.
  - Close: player output 124.99999472 CKB = 25 winnings + 100 reserve − 0.00000528 fee. Close tx `0x52366882…3dad`.
  - Player keeps all of the grant: 100 back at close, ~62 CKB change cell on-chain from the start.
- In the product: `GRANT_CKB=162` (`server/src/config.ts`, `grantShannons`), explained at the top of `server/src/onboarding.ts`; app constant `RESERVE_CKB = 100n` (`app/src/lib/fiberNode.ts`).
- Line numbers above were checked against the v0.10.1 tag on GitHub on 2026-12-13. The develop snapshot `b417b1d` we read first has the same functions at `channel.rs:6305/6361/6369`.

## 5. Finding 2: the auto-accept threshold excludes the opener's reserve

- Symptom (Dec 13, 12:30 UTC, SPIKES.md S3 follow-up): bot wallets never accepted the hub's channel. Hub stuck in `NegotiatingFunding / OUR_INIT_SENT`; the acceptor waits for a manual `accept_channel`, with no error.
- Cause:
  - The opener's `OpenChannel` message carries `funding_amount: channel.to_local_amount`, i.e. its funding **after** its own 100 CKB reserve (300 for a 400 CKB open), plus a separate `reserved_ckb_amount`.
    - fnn v0.10.1: `crates/fiber-lib/src/fiber/channel.rs:5560`.
    - develop `b417b1d` snapshot: `channel.rs:5267`.
  - The acceptor auto-accepts only if `funding_amount >= open_channel_auto_accept_min_ckb_funding_amount` (and `auto_accept_channel_ckb_funding_amount > 0`).
    - fnn v0.10.1: inline in `crates/fiber-lib/src/fiber/network.rs:1776-1778`.
    - develop `b417b1d` snapshot: `will_auto_accept_open_channel`, `network.rs:8976` (check at `:8982`).
  - The app had set the threshold to 400 (channel size); 300 < 400 → no auto-accept.
- Fix: threshold = channel size − 100 (`app/src/player/useWallet.ts`, `useWalletNode`; explained on `minChannelCkb` in `app/src/lib/fiberNode.ts`).
- The `open_channel` RPC's `funding_amount` includes the reserve; the acceptor's threshold is compared without it. Not stated in the docs/config help (SPIKES.md). TODO(owner): decide whether to report this to the Fiber team.

## 6. Other measured constraints that shaped the design

| Fact | Evidence | Design consequence |
|---|---|---|
| fnn won't reuse a cell an in-flight funding tx is spending: 10 parallel opens on 2 cells → 1 ready, 9 dropped (`need more capacity, value=25.00000355`) | SPIKES.md S4 run 1 | Hub wallet pre-split into many cells (`scripts/split-cells.ts`); VPS hub funded with 40 × 450 CKB cells (DECISIONS.md) |
| Failed opens are kept as `Closed` + `FUNDING_ABORTED` with `failure_detail`, hidden from plain `list_channels` | SPIKES.md S4 correction | Open queue reads `only_pending: true` to get the reason, then retries (`failedOpenReason` in `server/src/onboarding.ts`) |
| Hub builds funding txs one at a time in its NetworkActor, ~16–20 s each | SPIKES.md S4 run 2 (`UpdateChannelFunding` 15,547–20,647 ms) | Opens start in the lobby; open p50 281.9 s for 9 parallel |
| Unanswered open stays in `OUR_INIT_SENT` indefinitely | SPIKES.md S4 | Abandon after 60 s and retry (`openTick`, `NO_ANSWER_MS`) |
| Funded open waiting for the player's `channel_ready`: fnn refuses `abandon_channel`; a retry would lock another 400 CKB | commit `4f243b0`, `openTick` (parked opens) | Parked; does not hold an open slot |
| Browser node dials its bootnode once; nothing redials | DECISIONS.md (first VPS run, "Peer not found") | `keepHubLink` every 5 s |
| Receiver can't read keysend `custom_records` | docs/PAYMENTS.md ("Why invoices, not keysend") | One invoice per answer, created on the player's device |
| Reverse payment player → hub fails: `Failed to build route, Insufficient balance: max outbound liquidity 0` | SPIKES.md S3 | Confirms one-way |

## 7. Data stores

| Store | Location | Contents |
|---|---|---|
| Server SQLite (`node:sqlite`, WAL) | `DB_PATH`; default `.local/gbam.sqlite`; on the VPS `/opt/gbam/data/gbam.sqlite` (path suggested by `infra/setup-vps.sh`; TODO(owner): confirm the live `.env` value) | Tables `shows`, `players`, `show_players`, `answers`, `payouts`, `payout_attempts`, `grants`, `events` (`server/src/db.ts`). Amounts in shannons. `events` is append-only and feeds the proof page |
| Hub fnn store | `/opt/gbam/data/hub` (`-d` in `infra/systemd/gbam-hub.service`) | Channel state, payments, invoices. `store_sync_writes: true` (`infra/fnn/hub.prod.yml`) |
| Hub key | `/opt/gbam/data/hub/ckb/key` | Encrypted by fnn on first start with `FIBER_SECRET_KEY_PASSWORD` from `/opt/gbam/.secrets/fnn.env` |
| Treasury key | `/opt/gbam/.secrets/treasury.key` (`TREASURY_KEY_PATH`) | Plain hex secp256k1 key, mode 600 |
| Player keys | Browser IndexedDB `gbam-keys` | `keys:main` = `{fiberKey, ckbKey, createdAt}`, unencrypted (`keystore.ts`) |
| Player fiber-js store | Browser IndexedDB, name argument `gbam-testnet-main` (`startPlayerNode`) | Player's channel state |
| CKB testnet | chain | Grant txs, channel funding outpoints, close txs (linked from the proof page) |

## 8. Ports

| Port | Bind | Who | Exposed |
|---|---|---|---|
| 443 | nginx | App domain (static app, `/api/`, `/ws`) and hub domain (WSS → 8228) | Yes |
| 80 | nginx | ACME challenge + redirect to 443 | Yes |
| 8228 | `0.0.0.0` | Hub fnn P2P (TCP; also accepts WebSocket on the same port, SPIKES.md S1) | Yes (ufw), for native peers |
| 8227 | `127.0.0.1` | Hub fnn JSON-RPC | No |
| 8787 | `127.0.0.1` | Show server | No (via nginx) |
| 22 | sshd | Admin | Yes (ufw OpenSSH) |
| Local dev only | | hub RPC 8227 / P2P 8228 / WS 8229; sponsor RPC 8237 / P2P 8238 / WS 8239; server 8787; Vite 5173; Vite preview 4173 | |

## 9. Trust model (testnet)

What the hub / host operator **can** do:
- Grade answers: the server holds the answer key. The key is committed at show creation (`sha256(canonical_json(questions) || salt)`, `server/src/commit.ts`) and revealed at the end; the proof page recomputes it in the browser. Changing the key after creation is detectable; leaking it to a player is not.
- Decline or delay payouts (payouts are pushes from the hub). Every payout and its status/reason is on the proof page.
- Refuse or stall channel opens.
- See every answer, display name and user agent (stored in SQLite), and connecting IPs (nginx).
- Keep the unspent part of each channel: hub funds 400 CKB per channel, 300 of it spendable as prizes; it gets the rest back at close (S3: hub output 375 = 400 − 25).

What the hub **cannot** do:
- Spend the player's grant change cell or on-chain cash-out: locked to the player's `ckbKey`, which only exists in the player's browser.
- Pull prizes back: the player's node never pays the hub (reverse payment fails, S3). TODO(owner): state the Fiber guarantee (commitment txs signed by both sides) in your own words.
- Reuse an invoice for two answers (payment hash uniqueness, `server/src/invoices.ts`, `server/src/db.ts` unique index `answers_invoice_hash`), or create a second payout for the same answer (`UNIQUE (show_id, q, pubkey)` on `payouts`, `server/src/db.ts`). One rare case after a force close can still pay twice (docs/PAYMENTS.md, "Possible double payment").

Limits on the player side:
- Keys are unencrypted in IndexedDB; clearing site data loses the wallet and anything still in the channel (`app/src/lib/keystore.ts`). Each show ends with a Cash out / Keep prompt.
- The app only implements cooperative close (`cashOut` in `app/src/player/node.ts`). If the hub disappears, a force close is not exposed in the UI. TODO(owner): decide whether to add it or document it as a limit.
- Payouts need the player's page open and in front: a prize for a closed or hidden page waits, without using an attempt, and is paid when the page is back (docs/PAYMENTS.md, rule 7).
- One wallet per browser profile: a Web Lock `gbam-wallet` stops a second tab starting the node (`useWalletLock` in `app/src/player/useWallet.ts`).
- The show server doesn't check that a player owns the node key they say hello with (`hello` in `server/src/main.ts`). Someone who knows a player's pubkey and address, both public, could answer for them in a show they're both in and cost them a prize. Prizes are always sent to that player's node (`checkInvoice` in `server/src/invoices.ts` checks the payee), so nobody else can receive them. Fix: sign a server challenge with the node key on hello.
- Display names are public, and they can be linked to payouts on the proof page (join times, prize totals on the leaderboard).

Operator-side secrets:
- Hosting (`server/src/rooms.ts`): anyone can open a room at `/host`. The server returns a random host key once and stores only its SHA-256; the key runs that room and no other. The browser keeps it in localStorage (`clink-rooms`), and the private host link carries it after `#`, which browsers don't send to servers. Losing both means losing control of the room.
- Public rooms are paid from our testnet wallets, so they are capped (`ROOM_*` in `server/.env.example`): size, prize, players, rooms open at once, rooms per day, rooms per IP per hour. Rooms nobody runs are ended, which refunds their prize pool. `PUBLIC_ROOMS=false` switches self-serve off.
- A host can play in their own room and knows the answers. With testnet prizes nothing is lost; with real money this needs its own control.
- The operator console (`/host?operator`) uses `HOST_TOKEN` (Bearer), which controls every show.
- Hub RPC is never proxied (`infra/nginx/gbam.conf` header comment).

Everything is CKB testnet; prizes have no monetary value.

## 10. Measured numbers (all Dec 13, 2026)

| Metric | Value | Source |
|---|---|---|
| Browser node boot | 4202–4445 ms; page load → node ready 5.9–7.1 s | SPIKES.md S2 |
| Grant tx committed | 24.4 s (101 CKB), 22.9 s (162 CKB), 16.3 s (10 outputs), 29.5 s | SPIKES.md S3/S4, `s3.jsonl`, `s4.jsonl` |
| Open → ChannelReady | 79.9 s (1 open, local); p50 281.9 s / p95 298.0 s (9 parallel, local) | SPIKES.md S3/S4 |
| Time to Ready on the VPS (first-seen → ready, 3 bots) | p50 495,017 ms, p95 497,071 ms | live `/api/shows/0902670f/proof` read 2026-12-13 17:35 UTC |
| Invoice payout latency | 238, 253 ms (1 player); p50 510 / p95 619 ms (10 parallel); p50 472 / p95 633 ms (e2e local, 4 payouts); p50 665 / p95 991 ms (e2e VPS, 7 payouts) | SPIKES.md, docs/PAYMENTS.md, `e2e.jsonl` |
| Keysend latency | 118 ms | SPIKES.md S3 |
| Cooperative close | committed 43.1 s after `shutdown_channel` | SPIKES.md S3 |
| Hub RAM (local) | ~43 MB | DECISIONS.md |
