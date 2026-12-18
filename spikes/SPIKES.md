# Experiments (Dec 13–16, 2026)

Lab notes written while building, kept as they were: each experiment's plan (the unticked boxes are the plan as it stood that morning), then what we measured. The findings that shaped the design are summarised in [docs/ARCHITECTURE.md § 9](../docs/ARCHITECTURE.md#9-what-we-learned-about-fiber); later results are in [docs/PAYMENTS.md](../docs/PAYMENTS.md) and [docs/TESTING.md](../docs/TESTING.md). Only measured numbers are recorded.

Versions: **fnn v0.10.1** and **@nervosnetwork/fiber-js 0.10.1**. Network: CKB testnet. Explorer: https://explorer.nervos.org/aggron

## S1: hub reachable over WSS (08:00–10:00)

Steps:
- [ ] Set up a VPS (2–4 vCPU, 4–8 GB RAM) and a domain or subdomain for the hub.
- [ ] Run fnn v0.10.1 with the testnet config. Keep the RPC on 127.0.0.1 only.
- [ ] Put the fnn websocket listener behind nginx with TLS. See the WSS guide in Fiber's repo (`docs/fiber-node-wss.md`).
- [ ] From a local fnn, `connect_peer` to `/dns4/<hub-domain>/tcp/<port>/wss/p2p/<hub-peer-id>`.
- [ ] Fund the hub's address from https://faucet.nervos.org. Claim on several addresses: an older page says 10,000 CKB per address per 24 h, so check.

Results (Sun Dec 13, 05:40 UTC). **Local only so far**: no VPS or domain yet, so WSS/TLS through nginx is not tested.
- Hub: fnn v0.10.1 (`d9b6bbd 2026-11-14`), Windows build, testnet, run with `scripts/run-node.sh hub`, config `infra/fnn/hub.local.yml`.
- Hub pubkey: `0353c3f8cca3ba2c2050702ea6cb16f51cdcc0a9007b57ab95250d709dde64c00a`, peer id `QmT3GikVDDPy4MuLo6KNGc73xNNK9WFvyg6oNLYZrtcBED`.
- Local WS address used by the browser: `/ip4/127.0.0.1/tcp/8229/ws/p2p/QmT3Gik…BED`.
- Funded from the faucet API (10,000 CKB each, no captcha): hub, treasury (grants) and sponsor addresses. Keys are in `.local/nodes/<name>/ckb/key` (gitignored).
- Notes:
  - fnn also listens for WebSocket on the TCP port itself: the log shows `/ip4/127.0.0.1/tcp/8228/ws` next to the configured `/tcp/8229/ws`. That is why the WSS doc proxies nginx straight to 8228.
  - The peer id is `base58(0x12 0x20 || sha256(compressed pubkey))`; `scripts/peer-id.ts` derives it and matches the log.
  - Still to do on the VPS: nginx stream + TLS per `docs_fiber-node-wss.md`, then dial `/dns4/<hub>/tcp/443/wss/p2p/<peer id>`.

## S2: browser node (10:00–12:00)

Steps:
- [ ] Set up a Vite app served with `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, in dev and production.
- [ ] Check that `crossOriginIsolated === true`.
- [ ] Start fiber-js 0.10.1 with the testnet config. Set `bootnode_addrs` to the hub only and `announce_listening_addr: false`.
- [ ] Pass our own generated `fiberKeyPair` and `ckbSecretKey`, and persist both in IndexedDB.
- [ ] Run `connect_peer` to the hub and `list_peers`.
- [ ] Run `node_info`, and derive the CKB address from `default_funding_lock_script`.

Results (local, headless Chrome 158 on Windows, driven by `scripts/spikes/s2.ts` with puppeteer-core):
- `crossOriginIsolated === true` with the Vite dev headers (COOP same-origin, COEP require-corp, CORP same-origin).
- Boot (`new Fiber()` → `start()` → `node_info`): 4299 ms and 4327 ms for fresh wallets, 4202 ms and 4445 ms for existing ones. Page load to node ready: 5.9–7.1 s.
- Connected to the hub (hub as the only bootnode) within about 1 s of start; `list_peers` shows the hub.
- Player address derived from `node_info.default_funding_lock_script`, e.g. `ckt1qzda0cr08m85hc8jlnfp3zer7xulejywt49kt2rr0vthywaa50xwsq229fx8wq77xqh47kvxx6u74jukd9xc0kq46t8ah`.
- Notes:
  - fiber-js 0.10.1 inlines its workers and WASM into one 16 MB ESM file, so there are no extra assets to serve or MIME types to set. Vite must not pre-bundle it (`optimizeDeps.exclude`).
  - The bundled testnet config already uses the current ckb_auth cell dep (`0x12c569…`); the fix the fiber-pay tutorial applies is not needed with fiber-js directly.
  - RPC scripts come back snake_case (`code_hash`); ccc wants camelCase.
  - Not yet tested at the time: real phones, WSS from an HTTPS origin. (Both covered later: the live site connects over WSS from HTTPS, and two real Android phones played the 17 Dec show.)

## S3: grant → one-way channel → payout → close (12:00–15:00). The critical spike.

Why it matters: Fiber's code makes the accepting side lock its own reserve, about 100 CKB, even in a one-way channel (docs/ARCHITECTURE.md §9.1). This spike confirms that and finds the smallest grant that works.

Steps:
1. [ ] Send the browser node's address a grant of **101 CKB**. Record the tx hash and the time until it's committed.
2. [ ] Set the browser node's auto-accept: `auto_accept_channel_ckb_funding_amount` = reserve, and `open_channel_auto_accept_min_ckb_funding_amount` ≤ 400 CKB. Verify the key names in the v0.10.1 config.
3. [ ] The hub calls `open_channel` with `{pubkey, funding_amount: 400 CKB, one_way: true}`. Watch both sides' `list_channels`.
   - Record the time from open to `ChannelReady`.
   - Check `is_one_way` and `is_acceptor` on each side.
4. [ ] If the accept fails, repeat with a **170 CKB** grant. Record which grant size worked and why the other failed.
5. [ ] The player calls `new_invoice` for 10 CKB. The hub calls `send_payment({invoice})`.
   - Record the latency.
   - Check that the player's `get_invoice` shows Paid.
   - Check that the hub's `get_payment` returns `payment_preimage`.
   - Check that the player's `local_balance` went up.
6. [ ] Send a keysend payment of 5 CKB from hub to player. Record whether the player can see anything beyond the balance change.
7. [ ] Try a payment from player to hub, which should fail with "Failed to build route".
8. [ ] The player calls `shutdown_channel` (cooperative close). On the explorer, check the player's output: it should be winnings + reserve − fee. Record the capacities exactly.

Results:

Raw output: `spikes/results/s3.jsonl`. Script: `scripts/spikes/s3.ts <grantCkb> <slot>`.

| Item | Value |
|---|---|
| Minimum grant that works | **101 CKB fails; 162 CKB works.** The working minimum is about 161 CKB (see below). |
| Grant tx committed (s) | 24.4 (101 CKB), 22.9 (162 CKB) |
| Open → ChannelReady (s) | 79.9 (one-way, 400 CKB, both nodes local, testnet) |
| Invoice payout latency (ms) | 253, 238 (`send_payment` until `get_payment` = Success, polled every 100 ms) |
| Keysend latency (ms) | 118 |
| Close tx hash | `0x523668826585004091cfc75e380341438ed52797d959ec444d82dd31de3f3dad` (closed in 41.5 s, committed 43.1 s after `shutdown_channel`) |
| Player output capacity | 124.99999472 CKB = 25 winnings + 100 reserve − 0.00000528 fee. Hub output 375 = 400 − 25. |
| Matches finding 1? | **Yes.** The acceptor locks 100 CKB of its own, and gets it back at close. |

Details:
- Grant txs: 101 CKB `0x86462e18d2e752ecae8cf4b199a0d25ef33fb2d23119b063086b9f4517f01a79`, 162 CKB `0x9d41e350147e70bab68465307209ede5a9e10a25895d709d7998e66ffc61726c`.
- Channel `0xc5804c03…5a22`, outpoint tx `0x550aa8691450ef386b6346810bbd7dfbd42abb27c00f2476e3947ac8dd0fda7f` index 0.
- **Why 101 fails.** The browser node logged `network.rs:452 Failed to fund channel (attempt 1/5): Failed to build CKB tx: balance capacity error: capacity not enough: can not create change cell, left capacity=0.99999863`. The acceptor's funding input must cover its 100 CKB reserve *and* leave a valid change cell, which needs at least 61 CKB for a secp256k1 lock. So the grant must be at least 100 + 61 + fee. The hub's channel then silently disappears from `list_channels` (no failure state is kept).
- **Reserve = 100 CKB exactly**: 8 + 32 + 1 + 58 bytes (lock args padded to the commitment-lock length) = 99 CKB occupied, + 1 CKB `DEFAULT_MIN_SHUTDOWN_FEE`. Code: `channel.rs` `reserved_capacity` / `occupied_capacity`.
- The player keeps all 162 CKB: 100 comes back at close, and the ~62 CKB change cell is theirs on-chain from the start (player ended with 186.99999226 CKB in 2 cells).
- `list_channels`: hub side `is_one_way: true, is_acceptor: false, local 300 CKB`; player side `is_one_way: true, is_acceptor: true, local 0`.
- Player's `get_invoice` → `Paid`; hub's `get_payment` → `payment_preimage` present. Fee 0 (direct channel).
- Reverse payment (player → hub) fails before sending: `Failed to build route, Insufficient balance: max outbound liquidity 0` (the docs say "Failed to build route").
- `custom_records` keys must be ≤ 65535 (`0x10000` is rejected by `send_payment` validation).
- The closing initiator pays the close fee from its own balance (here the player: 0.00000528 CKB).

### S3 follow-up: the auto-accept threshold is compared with funding minus the opener's reserve

Found Dec 13, 12:30 UTC, when the bot players never accepted the hub's channel while the same wallet did on the spike page.
- The player app set `open_channel_auto_accept_min_ckb_funding_amount` = 400 CKB (the channel size). The spike used 200.
- The hub's `OpenChannel` message carries `funding_amount: channel.to_local_amount` (`channel.rs:5267` in the b417b1d snapshot), which is the opener's funding *after* its 100 CKB reserve (300 CKB here), plus a separate `reserved_ckb_amount`.
- `will_auto_accept_open_channel` (`network.rs:8976`) checks `open_channel.funding_amount >= open_channel_auto_accept_min_ckb_funding_amount`, so 300 < 400: no auto-accept. The acceptor then waits for a manual `accept_channel`, silently, and the hub sits in `NegotiatingFunding / OUR_INIT_SENT`.
- Fix: the threshold must be ≤ (channel size − 100). The player app now passes channel − 100.
- The `open_channel` RPC's `funding_amount` *includes* the reserve, but the threshold the acceptor configures is compared *without* it. The docs and config help don't say which one applies. Worth a docs note to the Fiber team, alongside finding 1.

## S4: concurrency (15:00–17:00)

Steps:
- [ ] Split the hub wallet into about 60 cells of about 450 CKB each (`scripts/split-cells.ts`).
- [ ] Use 10 browser tabs or bot nodes. Batch the grants into one transaction, then run 10 `open_channel` calls in parallel. Record successes, failures and errors.
- [ ] Run 10 payouts in parallel. Record p50/p95 latency and any failures.

Raw output: `spikes/results/s4.jsonl`. Script: `scripts/spikes/s4.ts <N> <tag>` (N tabs in one headless Chrome, each its own wallet and IndexedDB prefix). Everything local: hub fnn on this laptop, 10 browser nodes in one Chrome, public testnet RPC.

**Run 1: hub wallet NOT split (2 cells: ~9,600 and 375 CKB).**
- 10 nodes booted in 24.6 s in parallel (6.0–9.1 s each).
- One grant tx with 10 outputs of 162 CKB: committed in 16.3 s (`0x78cd6ab59aadc13df375c740cbb72f6e61bbecbaf08053ccf71ff2555e3f87be`).
- 10 parallel `open_channel` calls all returned ok, but **only 1 channel became ready (after 185.8 s); 9 were dropped.** Hub log, 9 times: `Failed to fund channel (attempt 1/5): Failed to build CKB tx: balance capacity error: capacity not enough: need more capacity, value=25.00000355`. fnn does not reuse a cell that an in-flight funding tx is spending, so the first open took the big cell and the others only had the 375 CKB cell. Good: no double-spend. But **each concurrent open needs its own hub cell.**
- `open_channel` had already returned ok for all of them, and the failed ones disappear from plain `list_channels`. **Correction (Dec 13, 12:30 UTC):** they are not deleted. The hub keeps them as `Closed` with flag `FUNDING_ABORTED` and a `failure_detail` such as `Funding failed during NegotiatingFunding phase (fund channel): Failed to build CKB tx: … need more capacity, value=25.00000355`. `list_channels` hides them unless you pass `only_pending: true` (or `include_closed: true`). The open queue reads that to record the real reason, then retries.

**Run 2: hub topped up with 20 cells × 450 CKB from the treasury** (`scripts/split-cells.ts`, tx `0xbc11963dea78165b59d4693100a566675450f1dda712d55224fa2b2e0f63525f`, committed in 17.4 s).
- Same 10 wallets. 9 parallel opens (the 10th already had its channel): **9/9 ready, 0 dropped.** Open → ready: p50 281.9 s, p95 298.0 s (min 265.7 s).
- **10 parallel invoice payouts: 10/10 Success. p50 510 ms, p95 619 ms, all 10 done in 620 ms.**
- Why opens were slow: the hub log shows `Actor handle took too long, actor: "NetworkActor", Command.UpdateChannelFunding, elapsed_ms` 15,547–20,647, one after another. **The hub builds funding txs one at a time in its NetworkActor, at about 16–20 s each**, so N opens take about N × 18 s before the last one is even broadcast. `ChannelActor PeerMessage.TxUpdate` also took up to 68 s.
- Public CKB RPC latency from this laptop (both endpoints sit behind Cloudflare): 0.6–1.1 s for a new connection, 0.36 s on a warm one, for both testnet.ckbapp.dev and testnet.ckb.dev. A funding build makes many sequential RPC calls, so RPC latency is the likely cost. **Re-measure from the VPS**, and consider a VPS region near the RPC origin, or our own CKB node.

What this means for the product:
- Pre-split the hub wallet into at least as many cells as the open queue's concurrency (60 cells for a 40-player show, with headroom).
- Open channels as soon as players join the lobby, not at question 1. With about 18 s per open serialized, 40 first-time players need about 12 minutes on this setup. That is why the lobby opens 10 minutes early and returning players keep their channels.
- The open queue must detect a failed open (gone from plain `list_channels`; reason via `only_pending`) and retry.
- An open the player's node never answers stays in `NegotiatingFunding` / `OUR_INIT_SENT` indefinitely on the hub. Seen in the first bot test, when the bots' nodes had been reconnecting during server restarts; a controlled re-run on the same wallet was ready in 86 s. The open queue now abandons (`abandon_channel`) an unanswered open after 60 s and retries.

## S5: phones (17:00–18:00)

| Device / browser | crossOriginIsolated | Boot (s) | Memory | Background → foreground behaviour | Channel survives reload? |
|---|---|---|---|---|---|
| Android Chrome (emulator, Chrome 124, Android 15, Dec 16) | yes | wallet started 36 s after join (page side) | not measured in the emulator | paid 0.3 s after coming back from 20 s in the background | yes, 14 s |
| iPhone Safari (simulator, Safari 26.5, iOS 26.5, Dec 17) | yes | 6.7 s | not measured | the page was only told it was hidden; paid 11.8 s after "coming back" | yes, 5.2 s |

Simulated devices on GitHub runners (`.github/workflows/phones.yml`, runs 49739079376 and 49940289408), playing a full show on the live site. Not real phones: real memory limits, mobile data and battery savers are untested. The first iPhone run failed: Safari kept the reloaded page's old hub connection for about 72 s, the hub refused the new one, and the first prize was sent down the dead one (channel force-closed). Fixed by holding prizes until the page's own node reports a link, and dropping the dead connection (`registry.isUnlinked`, `dropDeadLink`).

## S6: sponsor escrow with hold invoices (Dec 13, 17:36–17:55 UTC)

Setup: sponsor fnn v0.10.1 (`infra/fnn/sponsor.local.yml`, RPC 8237) opened a private 3,000 CKB channel to the local hub (`connect_peer` to `/ip4/127.0.0.1/tcp/8228/p2p/<hub peer id>`, then `open_channel {public: false}`). The hub auto-accepted it: its `open_channel_auto_accept_min_ckb_funding_amount` is 100 CKB and the sponsor's funding minus its 100 CKB reserve is 2,900. Script: `scripts/spikes/escrow.ts`, raw output `spikes/results/escrow.jsonl`. Numbers: PAYMENTS.md "Escrow evidence".

What works as documented:
- `new_invoice` with `payment_hash` and no `payment_preimage` makes a hold invoice; `parse_invoice` shows the `hash_algorithm` attr (`ckb_hash` when passed). Our hash is `ccc.hashCkb(preimage)` (`server/src/escrow.ts` `hashPreimage`), and fnn accepted the matching preimage in `settle_invoice`.
- Paid hold invoice: hub `get_invoice` = `Received`, sponsor `get_payment` = `Inflight`, until `settle_invoice` (→ `Paid` / `Success`, the sponsor learns the preimage) or `cancel_invoice` (→ `Cancelled` / `Failed`, `failed_error: "InvoiceCancelled"`).

Where fnn differs from the docs (Fiber's RPC README at the v0.10.1 tag, `crates/fiber-lib/src/rpc/README.md`):
- **`cancel_invoice` works on a `Received` (held) invoice.** The docs say "only when invoice is in status `Open` can be canceled". In v0.10.1 it cancelled a held invoice and failed the TLC back to the sender, whose balance was unchanged. The refund path in `server/src/escrow.ts` (`apply`, decision `cancel` with status `held`) relies on this.
- **Invoice `expiry` does not end a hold.** A hold invoice with a 20 s expiry, paid at once and held for 40 s more, stayed `Received` and could still be settled. Expiry only limits when it can be paid. The real limit on a hold is the TLC's expiry, not tested here (see open issues).
- While a TLC is held, the sender's `local_balance` still includes it; `offered_tlc_balance` shows the held amount. Only settle moves `local_balance` (`scripts/spikes/escrow.ts` step "whileHeld5s").
- `settle_invoice` returns (5 ms) before the hub's `get_invoice` shows `Paid`; the escrow loop polls briefly after settle and cancel (`server/src/escrow.ts` `apply`).

Open:
- A hold over hours (TLC expiry, `final_expiry_delta` default) was not tested; holds here lasted at most 241 s. Create escrowed shows the same day they run.

## Gate G0 (18:00–19:00)

- [ ] **A:** one-way channel with a grant (default).
- [ ] **A2:** a two-way channel with the same grant; payments still flow host → player.
- [ ] Laptop-only players for the shows (if phones fail).

**Recommendation (Sun Dec 13, ~06:20 UTC): A, one-way channel with a 162 CKB grant.** S3 passed end to end in a browser node, and S4 showed parallel payouts work. A2 isn't needed: the one-way channel behaved exactly as documented, apart from the reserve. S5 (phones) and S1's WSS/TLS leg are still open; both need the VPS and real phones.

The choice between A and A2 is one flag (`one_way`) in the open queue, so Phase 1 work does not depend on it. Building Phase 1 on A while waiting for the owner's decision.

Decision, logged in `../DECISIONS.md`: **A**, chosen by the owner on Dec 13.

## R1: dead links and the 30 s force close (Sun Dec 13, 17:47–18:45 UTC, local)

Phase 2 robustness work. Local hub fnn 0.10.1; the browser P2P link and the hub RPC go through `scripts/bots/flaky-hub.ts` so they can be cut without touching the hub. Full run table in `docs/PAYMENTS.md` ("Robustness runs").

- **fnn force-closes a channel 30 s after an unacked TLC.** A bot killed the instant the reveal reached its tab: hub log `Channel 0x9ae2… from peer 0365… is inactive for a time, shutting down it forcefully` 30.0 s after the send. Same with the hub link cut for 30 s at the reveal: both channels closed 30.04 s after the sends. Source: `PEER_CHANNEL_RESPONSE_TIMEOUT = 30 * 1000` in `channel.rs` (develop snapshot `research/fiber-source-b417b1d`; the 0.10.1 binary logs the same message). Back within 5 s instead: the TLC settled after the reconnect, paid 13.7 s after the reveal, channel kept.
- After that force close, the hub's payment stayed Inflight for 4 min 21 s, then turned Failed (`PermanentChannelFailure`, then "Insufficient balance: max outbound liquidity 0").
- **A browser node keeps a dead hub link in its own `list_peers` for ~52 s** after the socket was destroyed (polled every second during a 20 s cut), and only redials after that, 32 s after the link was back. The hub's `list_peers` drops the player within a refresh. So `keepHubLink` alone can't beat the 30 s: the show server now tells each player when the hub stops seeing their node (`hub_peer`) and the app redials after 5 s. With it: redial 1.5 s after the link came back; a 20 s cut at the reveal kept both channels and both payments (23.0 s).
- A first version of the redial waited for a "seen again" message that never came when the redial was faster than the server's 2 s hub refresh, so it kept redialling a healthy link (run I: "Reconnecting…" shown for 70–106 s while every payment succeeded). Now it only acts while the "not seen" reports are fresh (< 4.5 s old).
- Reload / rejoin times (auto-rejoin, returning wallet with a channel): back on the question card 4.2 s and 4.5 s after a reload; lobby reload to "You're ready" 6.0 s; relaunching a killed tab back on the question card 7.5–8.4 s.

## R2: every channel funding downloads the genesis block (Tue Dec 15, 20:09-20:40 UTC, local)

Found while testing self-serve rooms on a slow line. Local hub fnn 0.10.1; browser node fiber-js 0.10.1.

- Symptom: `Failed to fund channel (attempt n/5): Failed to call CKB RPC: http error: error decoding response body`, each attempt failing about 10 s after it started, five attempts per open. No player channel could open.
- Cause: with the hub's CKB RPC behind a logging proxy (`server/src/ckbProxy.ts`), 4 fresh opens made exactly 4 `get_block_by_number ["0x0"]` calls, one per open. The answer is 2,327,196 bytes.
- Call time for that block, mostly `https://testnet.ckbapp.dev/`: from the laptop 10.1-14.8 s uncompressed (6 of 6 samples over the 10 s limit, two public RPCs) and 5.8-8.2 s compressed (4 samples, about 1,174,000 bytes); from the VPS 11 samples between 0.53 s and 8.05 s, 3 of them over 7.5 s. The live hub's log has no funding failure so far.
- With the block answered from the proxy's memory (6-13 ms): 3 new players opened and were paid 8/8 (show `c92c5ed6`, p50 551 ms, max 736 ms), on the same line.
- The player's browser node does the same: one genesis download per new player, 1,167,873 bytes compressed, 5.8 s on this line (Chrome net log). Not changed: it would need a service worker in front of fiber-js.
- It does not make opens clearly faster here: open to ready took 80-98 s in the three opens we have exact times for; on-chain confirmation dominates.
