# Runbook

How to run Clink! on your own machine, deploy it to a server, and host a show. For the quickest local start (Docker, one command), see the [README](../README.md#run-it-locally).

## Contents

1. [Run it locally](#1-run-it-locally-windows--macos--linux)
2. [Deploy to a VPS](#2-deploy-to-a-vps-as-done-on-dec-13-2026)
3. [Run a show](#3-run-a-show)
4. [Troubleshooting](#4-troubleshooting-real-incidents-dec-13)
5. [Numbers measured so far](#5-numbers-measured-so-far-dec-13)

Testnet only. Never point any of this at mainnet. Never commit keys, `.env` files or `/opt/gbam/.secrets/*`.

Live: https://playclink.duckdns.org (app; https://clink.45-32-179-191.sslip.io serves the same site), `hub.45-32-179-191.sslip.io` (hub WSS).

## 1. Run it locally (Windows / macOS / Linux)

Needs: Node 24+, Chrome or Edge, ~2 GB disk.

| Step | Command | Notes |
|---|---|---|
| Install | `npm install` | one `node_modules` for app, server, scripts (npm workspaces) |
| fnn binary | Download `fnn_v0.10.1-<platform>.tar.gz` from https://github.com/nervosnetwork/fiber/releases/tag/v0.10.1 (or `gh release download v0.10.1 -R nervosnetwork/fiber -p 'fnn_v0.10.1-<platform>*'`, which needs a GitHub CLI login) → unpack `fnn` into `.local/bin/` | pinned v0.10.1. `scripts/run-node.sh` runs `.local/bin/fnn` (or `fnn.exe` on Windows) |
| fnn password | put any password in `.local/fnn-password` | `run-node.sh` exports it as `FIBER_SECRET_KEY_PASSWORD`; fnn encrypts the key file with it on first start |
| Keys | `npx tsx scripts/keygen.ts hub treasury sponsor` | writes `.local/nodes/<name>/ckb/key` (hex, mode 600); prints addresses only |
| Fund | `curl -X POST https://faucet-api.nervos.org/claim_events -H 'Content-Type: application/json' -d '{"claim_event":{"address_hash":"<ckt1…>","amount":"10000"}}'` | 10k CKB per claim, 300k / address / month, no captcha (DECISIONS.md). Claim for the hub, the treasury and the sponsor |
| Hub | `scripts/run-node.sh hub` | config `infra/fnn/hub.local.yml`: RPC 127.0.0.1:8227, P2P 8228, WS 8229. Log: `.local/nodes/hub/fnn.log` |
| Hub info | `npx tsx scripts/rpc.ts node_info`; `npx tsx scripts/peer-id.ts` | peer id derived from the pubkey |
| Split hub cells | `npx tsx scripts/split-cells.ts <hub address> 8 450` | one cell per concurrent channel open (S4). Signed by the treasury key |
| Balances | `npx tsx scripts/balance.ts <ckt1…> [ckt1…]` | CKB and live cell count |
| Server | `cp server/.env.example server/.env` (set `HOST_TOKEN`, uncomment `TREASURY_KEY_PATH=../.local/nodes/treasury/ckb/key`) then `npm -w server run dev`; the example turns escrow on (`ESCROW=true`), which needs the sponsor node below; for the simplest run set `ESCROW=false`: shows then run without a locked prize pool | `tsx watch --env-file-if-exists=.env src/main.ts`; port 8787. Empty `HUB_PUBLIC_ADDR` → browsers get `/ip4/127.0.0.1/tcp/8229/ws/p2p/<peer id>` |
| App | `npm -w app run dev` | http://127.0.0.1:5173, COOP/COEP/CORP set by Vite; proxies `/api` and `/ws` to `GBAM_SERVER` (default http://127.0.0.1:8787) |
| Host a show | http://127.0.0.1:5173/host | no password; the room's key stays in that browser. Operator console for every show: `/host?operator`, token = `HOST_TOKEN` |
| Server tests | `npm -w server test` | commit–reveal, escrow, rooms, onboarding retries, RPC proxy, funds, reports. Also run by GitHub on every push (`.github/workflows/ci.yml`) |
| Bots (labelled) | `npx tsx scripts/bots/bots.ts <showId> 3 --key content/warmup.json --cashout` | one headless Chrome per bot running the real player app; ordinary first names (Ada, Kofi…), UA suffix `ClinkBot`, counted as bots in stats and on the proof page. Env: `CHROME_PATH` (default Windows Chrome path), `GBAM_APP` (default http://127.0.0.1:5173). `--cashout`: Bot-1 presses Cash out at the end. `--accuracy 0.7`, `--tag bots` |
| Full test, like a stranger | `npx tsx scripts/e2e-host.ts 3 e2e` | makes a show at `/host` by clicking, brings in labelled bots, runs it, checks reports, proof page and cash-outs; exits 1 on any failure. `GBAM_APP` = site, `CHROME_PATH` = Chrome |
| Scripted show | `npx tsx scripts/e2e-show.ts create content/warmup.json 3 15` → prints showId; then `npx tsx scripts/e2e-show.ts run <showId> 3` | reads `HOST_TOKEN` from `server/.env`; `GBAM_API` (default http://127.0.0.1:8787). Waits for N ready players, runs every question, prints stats, appends `spikes/results/e2e.jsonl` |
| Sponsor node (escrow) | `scripts/run-node.sh sponsor` | config `infra/fnn/sponsor.local.yml`: RPC 127.0.0.1:8237, P2P 8238 |
| Sponsor → hub channel (once) | `npx tsx scripts/rpc.ts --port 8237 connect_peer '{"address":"/ip4/127.0.0.1/tcp/8228/p2p/<hub peer id>"}'` then `… open_channel '{"pubkey":"<hub pubkey>","funding_amount":"0x45d964b800","public":false}'` (3,000 CKB) | wait for `ChannelReady` in `list_channels`; hub auto-accepts |
| Robustness bots | `bots.ts <showId> 2 … --reload-at 2 \| --kill-at 2:ws-reveal --return-after 5 \| --hide-at 3:15 \| --dup-tab \| --wallet-cashout` | each scenario logs measured times as `[scenario]` lines (PAYMENTS.md "Robustness runs") |
| Cut the hub link | `npx tsx scripts/bots/flaky-hub.ts`, server with `HUB_RPC=http://127.0.0.1:8247` and `HUB_PUBLIC_ADDR=/ip4/127.0.0.1/tcp/8249/ws/p2p/<peer id>`, then `curl -X POST "127.0.0.1:8246/down?what=p2p\|all&secs=20"` | simulates an unreachable / restarting hub without touching it |
| Slow line: CKB RPC proxy | `npx tsx server/src/ckbProxy.ts`, then `CKB_NODE_RPC_URL=http://127.0.0.1:8115 scripts/run-node.sh hub` | needed when opens fail with "error decoding response body" (SPIKES.md R2). `CKB_PROXY_LOG=all` logs every call |
| Second stack | server `PORT=8798 DB_PATH=…`, app `GBAM_SERVER=http://127.0.0.1:8798 npx vite --port 5184`, bots `GBAM_APP=http://127.0.0.1:5184`, e2e `GBAM_API=http://127.0.0.1:8798` | next to a running dev stack (same hub) |

Local limits: phones can't use it (needs HTTPS + WSS). See §2.

### 1b. The same with docker compose

Checked on an empty machine by GitHub Actions "Docker stack" (run 49671604188, Dec 15): new keys, faucet, hub, sponsor channel and app, then a 2-bot show: 6 of 6 payouts (p50 191 ms, hub and bots on one machine), both cash-outs on-chain. The first run (49653938909) had failed at the sponsor channel: the sponsor's node timed out downloading the CKB genesis block, hence the `ckb-proxy` service.

| Step | Command | Notes |
|---|---|---|
| Start | `docker compose -f infra/docker/compose.yml up --build` | x86_64. First run makes its own testnet keys, claims 10,000 testnet CKB each for hub, treasury and sponsor, and opens the sponsor's channel |
| Host | http://127.0.0.1:8787/host | the server also serves the built app |
| 2 bot players | `docker compose -f infra/docker/compose.yml run --rm bots <showId> 2 --key content/warmup.json` | load the "Warm-up round" sample when you create the show |
| Stop | `docker compose -f infra/docker/compose.yml down` | keeps keys and data. `down -v` deletes them, and the testnet CKB with them |

## 2. Deploy to a VPS (as done on Dec 13, 2026)

Box: Vultr vc2-1c-2gb (1 vCPU, 2 GB RAM), London, Ubuntu 24.04, no provider backups (DECISIONS.md); the database and fnn stores are backed up by `infra/backup.sh` on a timer and before every deploy. Domains: free sslip.io names, no DNS setup needed: `clink.45-32-179-191.sslip.io` (app), `hub.45-32-179-191.sslip.io` (hub). The main public address is `playclink.duckdns.org`, a free DuckDNS name pointing at the same IP (17 Dec). It was added by hand after setup: appended to the `server_name` of the port-80 block and the app's 443 block in `/etc/nginx/sites-available/gbam.conf`, and added to the app certificate with `certbot certonly --webroot -w /var/www/certbot --cert-name clink.45-32-179-191.sslip.io -d clink.45-32-179-191.sslip.io -d hub.45-32-179-191.sslip.io -d playclink.duckdns.org --expand`. The certbot timer renews all three names together.

1. Clone the repo to `/opt/gbam`: `git clone https://github.com/Manuel-dev01/clink.git /opt/gbam`. `infra/deploy.sh` later updates it by fast-forwarding from GitHub.
2. As root:
   ```
   cd /opt/gbam
   APP_DOMAIN=clink.45-32-179-191.sslip.io HUB_DOMAIN=hub.45-32-179-191.sslip.io bash infra/setup-vps.sh
   ```
   `EMAIL=…` is optional; without it certbot registers with `--register-unsafely-without-email` (what was done). The script (`infra/setup-vps.sh`):
   - adds 2 GB swap (the app build can exceed RAM on 1–2 GB)
   - installs nginx, certbot, ufw, Node 24 (nodesource)
   - creates system user `gbam`, dirs `/opt/gbam/{bin,data/hub/ckb,.secrets}`
   - downloads fnn v0.10.1 `x86_64-linux-portable` to `/opt/gbam/bin`
   - writes a random `FIBER_SECRET_KEY_PASSWORD` to `/opt/gbam/.secrets/fnn.env` (mode 600)
   - ufw: allow OpenSSH, 80, 443, 8228
   - `npm ci`, `npm -w app run build` (→ `app/dist`)
   - installs `infra/nginx/gbam.conf` with the domains substituted; gets one cert for both names with certbot standalone
   - installs and enables `gbam-hub` and `gbam-server` systemd units
3. New keys, generated on the server (the local keys stay local: one key must not run in two fnn stores, DECISIONS.md):
   ```
   cd /opt/gbam
   npx tsx scripts/keygen.ts hub treasury        # prints the two addresses; writes .local/nodes/<name>/ckb/key
   mv .local/nodes/hub/ckb/key      /opt/gbam/data/hub/ckb/key
   mv .local/nodes/treasury/ckb/key /opt/gbam/.secrets/treasury.key
   chmod 600 /opt/gbam/data/hub/ckb/key /opt/gbam/.secrets/treasury.key
   chown -R gbam:gbam /opt/gbam/data /opt/gbam/.secrets
   ```
   The two keys end up owned by `gbam` with mode 600; every service runs as `gbam`.
4. Fund the new addresses (from the laptop, with the local treasury key via `sendGrants()` in `scripts/lib/grant.ts`). Done Dec 13 as one tx: 40 × 450 CKB cells to the hub + 40,000 CKB to the treasury, tx `0x1cc15cd09657d215b621086a2fe206f94e9db5537ec50615cb2674a343a55157` (DECISIONS.md). That call was a one-off, not a committed script. Equivalent with committed scripts:
   ```
   npx tsx scripts/split-cells.ts <hub address> 40 450
   npx tsx scripts/split-cells.ts <treasury address> 1 40000
   ```
   Check: `npx tsx scripts/balance.ts <hub address> <treasury address>`.
5. Start the hub, then get its peer id (`peer-id.ts` with no argument asks the hub RPC on 127.0.0.1:8227):
   ```
   systemctl start gbam-hub
   npx tsx scripts/peer-id.ts
   ```
6. `/opt/gbam/server/.env` (from `server/.env.example`; the unit loads it with `EnvironmentFile`):
   ```
   HOST_TOKEN=<random>
   HUB_PUBLIC_ADDR=/dns4/hub.45-32-179-191.sslip.io/tcp/443/wss/p2p/<peer id>
   TREASURY_KEY_PATH=/opt/gbam/.secrets/treasury.key
   DB_PATH=/opt/gbam/data/gbam.sqlite
   ```
   Other keys keep their example defaults: `PORT=8787`, `HOST=127.0.0.1`, `HUB_RPC=http://127.0.0.1:8227`, `CKB_RPC_URLS`, `CKB_RPC_SERVER`, `ONE_WAY=true`, `GRANT_CKB=162`, `CHANNEL_CKB=400`, `OPEN_CONCURRENCY=8`, `PAYOUT_CONCURRENCY=25`. Leave `APP_DIST` empty (nginx serves the app). TODO(owner): confirm the live `.env` matches (keys only, not values).
7. `systemctl start gbam-server` (or `systemctl start gbam-hub gbam-server`; the server unit `Requires=gbam-hub`).
8. Checks:
   - `curl https://playclink.duckdns.org/api/health` → `{"hubOk":true,"hubError":"","hubPeers":<n>,"updatedAt":…}` (seen 2026-12-13 17:35 UTC: `hubOk: true`).
   - `curl -I https://playclink.duckdns.org/` shows `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`, `Cross-Origin-Resource-Policy: same-origin` (seen 2026-12-13, `Server: nginx/1.24.0 (Ubuntu)`).
   - `curl https://playclink.duckdns.org/api/config` → `hubAddr` is the `/dns4/…/wss/p2p/…` address, `grant` 16200000000, `channel` 40000000000, `oneWay` true.
   - A plain HTTPS GET to the hub domain returns 502 (fnn isn't an HTTP server); browser nodes connect with a WebSocket upgrade.
   - Hub RPC not reachable from outside: `curl http://<vps-ip>:8227` must fail.
   - Logs: `journalctl -u gbam-hub -f`, `journalctl -u gbam-server -f`.
   - Phone browsers: simulated Android and iPhone passed a full show on the live site (§2a), and two real Android phones played the 17 Dec show. No real iPhone yet.
9. Labelled bot run against the VPS (Dec 13 ~17:10 UTC, show `0902670f`, bots on a PC in Nigeria): 7/7 payouts, p50 665 ms, p95 991 ms (docs/PAYMENTS.md). Bots pointed at the live app with `GBAM_APP=https://clink.45-32-179-191.sslip.io`. `scripts/e2e-show.ts` reads the API address from `GBAM_API` and the host token from `HOST_TOKEN` in `server/.env`, so for a live run both must point at the VPS.

### Updating the live box

From this repo, after pushing to `main`: `bash infra/deploy.sh` (§2a). It refuses while a show is open, backs up first, and restarts a node only if its own files changed. nginx is not updated by it: `infra/nginx/gbam.conf` is a template (`APP_DOMAIN`, `HUB_DOMAIN`), applied by hand.

### 2a. Running it without a laptop

| What | How |
|---|---|
| Deploy | `infra/deploy.sh`: refuses while a show is open, backs up first, restarts a node only if its own files changed |
| Backups | `gbam-backup.timer`, daily 03:20 UTC → `/root/backups` (14 kept): show database and keys. On the same machine: it covers mistakes, not losing the VPS |
| Uptime and funds | GitHub Actions "Uptime", scheduled every 30 min (GitHub starts scheduled runs late or skips them: it ran twice on Dec 16), and by hand: site, hub, TLS certificate, and `capacity` in `/api/health` (new players and paid questions the wallets can still cover). A failed run emails the repo owner |
| Bot show on the live site | GitHub Actions "Live bot show" → Run workflow |
| Phone browsers | GitHub Actions "Phones" → Run workflow: Safari in an iPhone simulator and Chrome in an Android emulator each play a show on the live site (`scripts/phone-check.ts`). Both passed on Dec 16-17 (runs 49739079376 and 49940289408). An Android phone on USB: `scripts/phone-android.sh` |
| Solo round, like a judge | `GBAM_APP=https://<site> npx tsx scripts/solo-check.ts`: landing page → "Play a 3-question round alone" → join → answers → cash-out. Passed on the live site Dec 17 (show `19eaf795`) |
| Local stack | GitHub Actions "Docker stack" runs §1b on an empty machine |

### 2b. Sponsor escrow on the VPS (demo sponsor next to the hub)

1. `mkdir -p /opt/gbam/data/sponsor/ckb`. Make a new testnet key on the VPS (`npx tsx scripts/keygen.ts sponsor`, prints the address only) and move `.local/nodes/sponsor/ckb/key` to `/opt/gbam/data/sponsor/ckb/key` (chmod 600, chown gbam). Fund the address from the faucet API (10k CKB).
2. `cp infra/systemd/gbam-sponsor.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now gbam-sponsor` (config `infra/fnn/sponsor.prod.yml`: P2P and RPC on 127.0.0.1 only; uses the same `/opt/gbam/.secrets/fnn.env` password file).
3. Channel: `npx tsx scripts/rpc.ts --port 8237 connect_peer '{"address":"/ip4/127.0.0.1/tcp/8228/p2p/<hub peer id>"}'`, then `open_channel` with `"public": false` and `funding_amount` ≥ the pools of the shows you plan (e.g. `0x746a528800` = 5,000 CKB). Wait for `ChannelReady`. The hub must have a free cell for its 100 CKB side.
4. `server/.env`: `ESCROW=true`, `SPONSOR_RPC=http://127.0.0.1:8237`, `SPONSOR_AUTOPAY=true` (optional: `ESCROW_COVER_WINNERS`, `ESCROW_TRANCHE_CKB`). `systemctl restart gbam-server`.
5. Check: create a test show in /host → within a second `curl https://APP_DOMAIN/api/shows/<id>` shows `"escrow": {…, "locked": true}`; End it → proof page shows every tranche cancelled; the sponsor's `list_channels` `local_balance` is unchanged.

6. Refill: each question that pays out moves its whole tranche (default 100 CKB) from the sponsor to the hub. When the sponsor runs low, new shows say "Prize pool not funded yet". `npx tsx scripts/refill-sponsor.ts <ckb>` pays it back from the hub over the same channel (tested locally, 10 CKB).

## 3. Run a show

| URL | Who |
|---|---|
| `/host` | Open and run a show, no password. Type the questions, or load a sample, or paste JSON; set prize, seconds per question and player cap; Create, share the player link, Start, Reveal, Next, Finish (or End now). Live metrics, payout feed, CSV and report. Limits: `ROOM_*` in `server/.env` |
| `/host` → private host link | The same controls on another device. Keep it private: whoever has it can run the show |
| `/host?operator` | Operator console. Paste `HOST_TOKEN`. Sees and controls every show, without the room limits |
| `/screen/<id>` | Big screen / projector: join QR, question, reveal, leaderboard |
| `/s/<id>` | Players join here (QR on the screen) |
| `/proof/<id>` | Public proof page: commitment and its check, show numbers, every payout with preimage check, grant/channel/close txs, event log |

| When | Do |
|---|---|
| T−1 day | Top up hub cells (≥ 1.5 × expected players). Treasury ≥ players × 162 CKB. Hub ≥ players × 400 CKB. |
| T−30 min | Create the show in /host (publishes the commitment and the escrow invoices; the sponsor pays them, and the lobby shows "Prize pool locked"). Open /screen/<id> on the projector. Post the join link. |
| T−10 min | Lobby open; watch "Reached Ready" in /host. First-timers need minutes: ~80 s for a single open, 265–298 s for 9 at once (local, S3/S4). Opens are serialized in the hub at ~16–20 s each. (VPS show `0902670f` p50 495 s includes ~5 min the bots spent unconnected before the keepHubLink fix.) |
| Start | /host → Start. Each question: Reveal (pays winners) → Next. |
| End | Finish → salt + key revealed; players see Cash out / Keep. Escrow tranches of questions that paid out are settled, the rest cancelled (refunded). `/wallet` shows balance and cashes out at any time, outside a show too. |
| After | Proof page `/proof/<id>`; stats from /host; survey link. |

Failure handling: see docs/PAYMENTS.md. Hub down → `systemctl restart gbam-hub`; the server resumes question timers and reconciles in-flight payouts on restart (`resumeShows`, `recover`).

## 4. Troubleshooting (real incidents, Dec 13)

| Symptom | Cause | Fix | Source |
|---|---|---|---|
| `nginx -t` fails on `http2 on;` | Ubuntu 24.04 ships nginx 1.24.0; the `http2 on;` directive needs nginx ≥ 1.25.1 | Use `listen 443 ssl http2;` (as in both `listen 443` lines of `infra/nginx/gbam.conf`) | Dec 13 deploy. TODO(owner): add a line to DECISIONS.md |
| Hub's `open_channel` fails with "Peer not found"; player stuck before Ready | Browser node dials its bootnode once; 3 bots loaded the page while nginx restarted, the dial failed and nothing redialled | `keepHubLink` redials every 5 s when the hub is missing from `list_peers` (`keepHubLink` in `app/src/player/node.ts`) | DECISIONS.md |
| Hub sits in `NegotiatingFunding / OUR_INIT_SENT`, player never accepts | Auto-accept threshold set to 400 (channel size); fnn compares it with funding minus the opener's 100 CKB reserve (300) | Threshold = channel − 100 (`useWalletNode` in `app/src/player/useWallet.ts`); server also abandons unanswered opens after 60 s and retries (`openTick` in `server/src/onboarding.ts`) | SPIKES.md S3 follow-up, ARCHITECTURE.md §9.2 |
| Player-side `Failed to fund channel … can not create change cell, left capacity=0.99999863`; hub's channel vanishes | 101 CKB grant: covers the 100 CKB reserve but leaves no room for a ≥ 61 CKB change cell | `GRANT_CKB=162` | SPIKES.md S3 |
| Parallel opens: most dropped, hub log `need more capacity, value=25.00000355` | fnn won't reuse a cell an in-flight funding tx is spending; each concurrent open needs its own hub cell | `npx tsx scripts/split-cells.ts <hub address> <n> 450` with n ≥ `OPEN_CONCURRENCY` (more for headroom) | SPIKES.md S4 |
| Failed open not visible in `list_channels` | fnn keeps it as `Closed` + `FUNDING_ABORTED`, hidden by default | `npx tsx scripts/rpc.ts list_channels '{"only_pending":true}'` (or `include_closed`) to read `failure_detail` | SPIKES.md S4 correction |
| Open stuck in `AwaitingChannelReady` after the player closed the tab; `abandon_channel` refused | Funding already on-chain; only the player's `channel_ready` is missing | Server parks it (no retry, no slot held); it becomes ready when the player's node returns | commit `4f243b0`, `openTick` in `server/src/onboarding.ts` |
| After a server restart, players of an ended show can't get back to their winnings / Cash out | `join` rejected everyone once a show had ended | Existing players may reconnect after the end (`join` in `server/src/show.ts`) | commit `4f243b0` |
| Grant wave fails | Treasury empty or RPC error | Server re-queues the batch; balance check on next hello skips players already funded. Check treasury in /host (`/api/host/treasury`) | `grantWave` in `server/src/onboarding.ts` |
| Opens fail: `Failed to call CKB RPC … error decoding response body` | fnn downloads the 2.3 MB genesis block for every funding and gives up after 10 s | `gbam-ckb-proxy` keeps it in memory; check `systemctl status gbam-ckb-proxy` and that the hub runs with `CKB_NODE_RPC_URL=http://127.0.0.1:8115` | SPIKES.md R2 |
| Opens slow (minutes) | Hub builds funding txs one at a time (`UpdateChannelFunding` 15.5–20.6 s each); public CKB RPC 0.36–1.1 s per call from the laptop | Start the lobby early; returning players keep channels. TODO(owner): re-measure RPC latency from the VPS | SPIKES.md S4 |

## 5. Numbers measured so far (Dec 13)

See `spikes/SPIKES.md`, `docs/PAYMENTS.md`, `docs/ARCHITECTURE.md` §10. Grant 162 CKB; open → ready 80–298 s local, p50 495 s on the VPS (3 bots); payout p50 238–665 ms depending on run.
