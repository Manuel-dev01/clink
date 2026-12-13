# RUNBOOK (draft: facts and commands; rewrite the prose yourself)

Testnet only. Never point any of this at mainnet.

## 1. Run it locally (Windows / macOS / Linux)

Needs: Node 24+, Chrome or Edge, ~2 GB disk.

| Step | Command | Notes |
|---|---|---|
| Install | `npm install` | one `node_modules` for app, server, scripts (npm workspaces) |
| fnn binary | `gh release download v0.10.1 -R nervosnetwork/fiber -p 'fnn_v0.10.1-<platform>*'` → `.local/bin/` | pinned v0.10.1 |
| Keys | `npx tsx scripts/keygen.ts hub treasury sponsor` | writes `.local/nodes/<name>/ckb/key`; prints addresses only |
| Fund | faucet API, 10k CKB per claim: `curl -X POST https://faucet-api.nervos.org/claim_events -H 'Content-Type: application/json' -d '{"claim_event":{"address_hash":"<ckt1…>","amount":"10000"}}'` | 300k CKB / address / month |
| Hub | `scripts/run-node.sh hub` | config `infra/fnn/hub.local.yml`: RPC 127.0.0.1:8227, P2P 8228, WS 8229 |
| Split hub cells | `npx tsx scripts/split-cells.ts <hub address> 40 450` | one cell per concurrent channel open (S4) |
| Server | `cp server/.env.example server/.env` then `npm -w server run dev` | port 8787 |
| App | `npm -w app run dev` | http://127.0.0.1:5173, COOP/COEP set by Vite |
| Host console | http://127.0.0.1:5173/host | token = `HOST_TOKEN` in `server/.env` |
| Bots (labelled) | `npx tsx scripts/bots/bots.ts <showId> 3 --key content/warmup.json --cashout` | headless Chrome running the real player app |
| Scripted show | `npx tsx scripts/e2e-show.ts create content/warmup.json 3 15` then `… run <showId> 3` | prints stats, appends `spikes/results/e2e.jsonl` |
| Robustness bots | `bots.ts <showId> 2 … --reload-at 2 \| --kill-at 2:ws-reveal --return-after 5 \| --hide-at 3:15 \| --dup-tab \| --wallet-cashout` | each scenario logs measured times as `[scenario]` lines (PAYMENTS.md "Robustness runs") |
| Cut the hub link | `npx tsx scripts/bots/flaky-hub.ts`, server with `HUB_RPC=http://127.0.0.1:8247` and `HUB_PUBLIC_ADDR=/ip4/127.0.0.1/tcp/8249/ws/p2p/<peer id>`, then `curl -X POST "127.0.0.1:8246/down?what=p2p\|all&secs=20"` | simulates an unreachable / restarting hub without touching it |
| Second stack | server `PORT=8798 DB_PATH=…`, app `GBAM_SERVER=http://127.0.0.1:8798 npx vite --port 5184`, bots `GBAM_APP=http://127.0.0.1:5184`, e2e `GBAM_API=http://127.0.0.1:8798` | next to a running dev stack (same hub) |

Local limits: phones can't use it (needs HTTPS + WSS). See §2.

TODO: docker compose (hub, sponsor, 2 bots, server, app), per MASTER_PROMPT §5.

## 2. Deploy (VPS)

1. Ubuntu 24.04, 2–4 vCPU, 4–8 GB. DNS A records: `APP_DOMAIN`, `HUB_DOMAIN` → VPS IP.
2. Copy the repo to `/opt/gbam`.
3. `APP_DOMAIN=… HUB_DOMAIN=… EMAIL=… bash infra/setup-vps.sh` (nginx + TLS, Node, fnn v0.10.1, ufw, systemd units).
4. Copy keys (scp, chmod 600): hub key → `/opt/gbam/data/hub/ckb/key`, treasury → `/opt/gbam/.secrets/treasury.key`.
5. `server/.env`: `HUB_PUBLIC_ADDR=/dns4/HUB_DOMAIN/tcp/443/wss/p2p/<peer id>` (`npx tsx scripts/peer-id.ts`), `TREASURY_KEY_PATH`, `DB_PATH`, `HOST_TOKEN`.
6. `systemctl start gbam-hub gbam-server`.
7. Checks:
   - `curl https://APP_DOMAIN/api/health` → `hubOk: true`
   - `curl -I https://APP_DOMAIN/` shows COOP/COEP headers
   - Phone on mobile data: open `https://APP_DOMAIN/s/<id>`, wallet reaches Ready.
   - Hub RPC not reachable from outside: `curl http://<vps-ip>:8227` must fail.

## 3. Run a show

| When | Do |
|---|---|
| T−1 day | Top up hub cells (≥ 1.5 × expected players). Treasury ≥ players × 162 CKB. Hub ≥ players × 400 CKB. |
| T−30 min | Create the show in /host (publishes the commitment). Open /screen/<id> on the projector. Post the join link. |
| T−10 min | Lobby open; watch "Reached Ready" in /host. First-timers need ~1.5–5 min (S3/S4). |
| Start | /host → Start. Each question: Reveal (pays winners) → Next. |
| End | Finish → salt + key revealed; players see Cash out / Keep. `/wallet` shows balance and cashes out at any time, outside a show too. |
| After | Proof page `/proof/<id>`; stats from /host; survey link. |

Failure handling: see PAYMENTS.md. Hub down → `systemctl restart gbam-hub`; server resumes timers and reconciles in-flight payouts on restart.

## 4. Numbers measured so far (Dec 13, local)

See `spikes/SPIKES.md`. Grant 162 CKB; open → ready 80–300 s; payout p50 ~250–510 ms.
