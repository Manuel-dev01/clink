# Decisions

| Date (UTC) | Decision | Why |
|---|---|---|
| 2026-12-13 | Build Gbam! (live quiz, instant Fiber payouts) as the entry | Scored 4.42/5 against 4 other ideas (PLAN.md §11). Players only receive money, so there's no cold start for them. No quiz or game-show entry in the field. Can be validated with real shows this week. |
| 2026-12-13 | Follow the original timeline; submit by Dec 18, 18:00 UTC (hard deadline 23:59) | The organizers allow no extensions |
| 2026-12-13 | Pin fnn 0.10.1 and fiber-js 0.10.1; no v0.11 release candidates; don't depend on @fiber-pay 0.3.3 | @fiber-pay 0.3.3 pins fiber-js ~0.9.1, and the v0.11 interfaces may change (RESEARCH.md §3) |
| 2026-12-13 | The host sends each new player a reserve grant before opening their channel | The accepting side of a one-way channel funds its own reserve (RESEARCH.md §3, finding 1). To be confirmed by spike S3. |
| 2026-12-13 | One invoice per answer, created on the player's device; keysend only as a fallback | The receiver can't read custom records. Invoices give proof of delivery and prevent double payouts (finding 2). |
| 2026-12-13 | Run the Day 0 spikes locally (hub fnn on the laptop, browser nodes in headless Chrome via puppeteer-core) | No VPS or domain yet, and the Chrome extension wasn't connected. Local runs still prove the Fiber flow; WSS/TLS and phones wait for the VPS. |
| 2026-12-13 | Reserve grant = **162 CKB** | S3: 101 CKB fails with "can not create change cell". The acceptor needs 100 CKB reserve + a ≥61 CKB change cell + fee. 162 worked. The player keeps all of it (100 back at close, ~62 as a change cell). |
| 2026-12-13 | Treasury key funds grants and tops up the hub in separate cells | fnn encrypts its own key file on first start, so scripts can't sign with the hub key. S4: each concurrent open needs its own hub cell. |
| 2026-12-13 | Open channels from the lobby, through a queue that detects dropped opens | S4: funding builds are serialized in the hub's NetworkActor at ~16–20 s each; a failed funding attempt makes the channel vanish without an error state. |
| 2026-12-13 | Faucet via its HTTP API (`POST faucet-api.nervos.org/claim_events`) | No captcha; 300,000 CKB per address per month. Claimed 10k for hub, sponsor; 20k + a pending 100k for treasury. |
| 2026-12-13 | Use npm workspaces (app, server, scripts) with one node_modules | Only ~1–2 GB free on C:. Cleared the npm download cache (1.7 GB) to make room. |
| 2026-12-13 | **Gate G0: option A** (one-way channel + 162 CKB reserve grant), chosen by the owner | S3 passed end to end in a browser node; S4 parallel payouts 10/10; e2e bot show 4/4 payouts. A2 (two-way) not needed. Phones (S5) and WSS (S1) still to test on the VPS. |
| 2026-12-13 | Player auto-accept threshold = channel size − 100 CKB | fnn compares it with the OpenChannel funding_amount, which excludes the opener's reserve (SPIKES.md S3 follow-up). With 400 the wallets silently ignored every open. |
| 2026-12-13 | Solo team | Owner's choice. |
| 2026-12-13 | VPS: Vultr vc2-1c-2gb (1 vCPU, 2 GB), London, Ubuntu 24.04, no backups | Owner has limited funds. DigitalOcean account suspended (old unpaid balance); Hetzner shared plans showed "currently unavailable". Hourly billing $0.014/hr. The local hub uses ~43 MB RAM. |
| 2026-12-13 | Domain: free sslip.io names (gbam.45-32-179-191.sslip.io, hub.45-32-179-191.sslip.io) | Owner's choice. Let's Encrypt cert via certbot standalone, registered without an email. |
| 2026-12-13 | Live hub and treasury use new keys generated on the VPS; local keys stay local | One key must not run in two fnn stores. Funded from the local treasury: 40 × 450 CKB hub cells + 40,000 CKB treasury (tx 0x1cc15cd09657d215b621086a2fe206f94e9db5537ec50615cb2674a343a55157). |
| 2026-12-13 | Player app redials the hub every 5 s when it is missing from list_peers | First VPS run: 3 bots loaded the page while nginx restarted, their single bootnode dial failed, and the hub's opens failed with "Peer not found". |
| 2026-12-13 | Auto-rejoin: the browser remembers each show it joined (`gbam-joined:<showId>` in localStorage) and rejoins on load | A reload or a killed tab should put the player straight back in the show (4–8 s measured), not on the Join form. Forgotten when the server answers "no such show", "show is full" or "show has ended" for a newcomer. |
| 2026-12-13 | /wallet page: balance, address and cash-out outside any show; never creates a wallet | Players must be able to cash out any time, not only on a live show's end screen. Same one-tab lock as the show page. |
| 2026-12-13 | Hold a payout while the player can't answer it (node not in the hub's peers, or page reported hidden) | fnn force-closes a channel whose peer doesn't ack a TLC within 30 s (measured, SPIKES R1). Sending to an absent node also burns one of the three attempts and the answer's invoice. The prize is paid when they're back. |
| 2026-12-13 | Server-assisted hub redial: `hub_peer` messages, app drops and redials after 5 s of "not seen" | The browser node notices a dead hub link only after ~52 s, longer than fnn's 30 s (SPIKES R1). Only acts while "not seen" reports are fresh, after a loop seen in run I. |
| 2026-12-13 | Re-onboard an online player right after a force close; cooperative closes (cash-outs) still wait for the next hello | Otherwise every later prize waits for a reload. A player who just cashed out may be leaving, so no new 400 CKB channel for them until they come back. |
| | | |
