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
| Sponsor node (escrow) | `scripts/run-node.sh sponsor` | config `infra/fnn/sponsor.local.yml`: RPC 127.0.0.1:8237, P2P 8238 |
| Sponsor → hub channel (once) | `npx tsx scripts/rpc.ts --port 8237 connect_peer '{"address":"/ip4/127.0.0.1/tcp/8228/p2p/<hub peer id>"}'` then `… open_channel '{"pubkey":"<hub pubkey>","funding_amount":"0x45d964b800","public":false}'` (3,000 CKB) | wait for `ChannelReady` in `list_channels`; hub auto-accepts |
| Server | `cp server/.env.example server/.env` then `npm -w server run dev` | port 8787; escrow vars in `.env.example` |
| App | `npm -w app run dev` | http://127.0.0.1:5173, COOP/COEP set by Vite |
| Host console | http://127.0.0.1:5173/host | token = `HOST_TOKEN` in `server/.env` |
| Bots (labelled) | `npx tsx scripts/bots/bots.ts <showId> 3 --key content/warmup.json --cashout` | headless Chrome running the real player app |
| Scripted show | `npx tsx scripts/e2e-show.ts create content/warmup.json 3 15` then `… run <showId> 3` | prints stats, appends `spikes/results/e2e.jsonl` |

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

### 2b. Sponsor escrow on the VPS (demo sponsor next to the hub)

1. `mkdir -p /opt/gbam/data/sponsor/ckb`. Make a new testnet key on the VPS (`npx tsx scripts/keygen.ts sponsor`, prints the address only) and move `.local/nodes/sponsor/ckb/key` to `/opt/gbam/data/sponsor/ckb/key` (chmod 600, chown gbam). Fund the address from the faucet API (10k CKB).
2. `cp infra/systemd/gbam-sponsor.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now gbam-sponsor` (config `infra/fnn/sponsor.prod.yml`: P2P and RPC on 127.0.0.1 only; uses the same `/opt/gbam/.secrets/fnn.env` password file).
3. Channel: `npx tsx scripts/rpc.ts --port 8237 connect_peer '{"address":"/ip4/127.0.0.1/tcp/8228/p2p/<hub peer id>"}'`, then `open_channel` with `"public": false` and `funding_amount` ≥ the pools of the shows you plan (e.g. `0x746a528800` = 5,000 CKB). Wait for `ChannelReady`. The hub must have a free cell for its 100 CKB side.
4. `server/.env`: `ESCROW=true`, `SPONSOR_RPC=http://127.0.0.1:8237`, `SPONSOR_AUTOPAY=true` (optional: `ESCROW_COVER_WINNERS`, `ESCROW_TRANCHE_CKB`). `systemctl restart gbam-server`.
5. Check: create a test show in /host → within a second `curl https://APP_DOMAIN/api/shows/<id>` shows `"escrow": {…, "locked": true}`; End it → proof page shows every tranche cancelled; the sponsor's `list_channels` `local_balance` is unchanged.

## 3. Run a show

| When | Do |
|---|---|
| T−1 day | Top up hub cells (≥ 1.5 × expected players). Treasury ≥ players × 162 CKB. Hub ≥ players × 400 CKB. |
| T−30 min | Create the show in /host (publishes the commitment and the escrow invoices; the sponsor pays them, and the lobby shows "Prize pool locked"). Open /screen/<id> on the projector. Post the join link. |
| T−10 min | Lobby open; watch "Reached Ready" in /host. First-timers need ~1.5–5 min (S3/S4). |
| Start | /host → Start. Each question: Reveal (pays winners) → Next. |
| End | Finish → salt + key revealed; players see Cash out / Keep. Escrow tranches of questions that paid out are settled, the rest cancelled (refunded). |
| After | Proof page `/proof/<id>`; stats from /host; survey link. |

Failure handling: see PAYMENTS.md. Hub down → `systemctl restart gbam-hub`; server resumes timers and reconciles in-flight payouts on restart.

## 4. Numbers measured so far (Dec 13, local)

See `spikes/SPIKES.md`. Grant 162 CKB; open → ready 80–300 s; payout p50 ~250–510 ms.
