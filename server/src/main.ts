// Clink! show server: HTTP API + WebSocket, show engine, onboarding, payouts.
import Fastify from "fastify";
import websocket from "@fastify/websocket";
import fstatic from "@fastify/static";
import { createHash } from "node:crypto";
import { config } from "./config.ts";
import { db } from "./db.ts";
import { eventsFor, logEvent } from "./events.ts";
import { dropDeadLink, hubState, startHubState } from "./hubState.ts";
import { allowNewWallet, channelStatusMsg, getPlayer, onboard, recoverOnboarding, startOnboarding, upsertPlayer } from "./onboarding.ts";
import { payoutsFor, receiveFreshInvoice, resendInvoiceRequests, startPayouts } from "./payouts.ts";
import { answer, createShow, end, finish, getShow, join, next, parseStartsAt, proofData, publicState, resumeShows, reveal, schedule, ShowError, start, type ShowRow } from "./show.ts";
import { notify, registry, type Sink } from "./notify.ts";
import { showStats } from "./stats.ts";
import { treasuryInfo } from "./ckb.ts";
import { capacity } from "./capacity.ts";
import { checkInvoice } from "./invoices.ts";
import { escrowInvoices, escrowProof, onEscrowChange, setupEscrow, startEscrow } from "./escrow.ts";
import { coinKey, sanitizeName } from "./roster.ts";
import { sendLeaderboard, standings } from "./leaderboard.ts";
import { cheer, CheerError } from "./cheers.ts";
import { hostReport } from "./reports.ts";
import { hubPeerStatus } from "./hubPeer.ts";
import { canHost, closeAbandonedRooms, createRoom, roomLimits, type RoomInput } from "./rooms.ts";

// nginx runs on this machine and sets X-Forwarded-For; only then is the header believed (room limits).
if (config.hostToken === "dev-host-token")
  console.warn("WARNING: HOST_TOKEN is not set: the operator console accepts the public default token. Set HOST_TOKEN in server/.env before going online.");

// Cash-outs already in the proof log, by channel id (one line per channel).
const cashoutLogged = new Set<string>();
// Last line of defence: a rejected promise nobody awaited is logged, not a crash in the middle of a show.
process.on("unhandledRejection", (e) => console.error("unhandledRejection", e));

const app = Fastify({ logger: { level: "info" }, bodyLimit: 1_000_000, trustProxy: "127.0.0.1" });
await app.register(websocket, { options: { maxPayload: 64 * 1024 } });

// ---------------------------------------------------------------- helpers

function base58(bytes: Buffer) {
  const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let n = BigInt("0x" + bytes.toString("hex"));
  let out = "";
  while (n > 0n) {
    out = A[Number(n % 58n)] + out;
    n /= 58n;
  }
  return out;
}
/** tentacle peer id: base58(multihash sha2-256 of the compressed pubkey). Matches fnn's log. */
const peerId = (pubkey: string) =>
  base58(Buffer.concat([Buffer.from([0x12, 0x20]), createHash("sha256").update(Buffer.from(pubkey.replace(/^0x/, ""), "hex")).digest()]));

function hubPublicAddr() {
  return config.hubPublicAddr || `/ip4/127.0.0.1/tcp/8229/ws/p2p/${peerId(hubState.pubkey)}`;
}

const bearer = (req: { headers: Record<string, unknown> }) => String(req.headers.authorization ?? "").replace(/^Bearer /, "");

/** The operator only (HOST_TOKEN). */
function requireHost(req: { headers: Record<string, unknown> }) {
  if (!canHost(bearer(req))) throw Object.assign(new Error("host token required"), { statusCode: 401 });
}

/** Whoever may run this show: the operator, or the holder of the room's own host key. */
function requireHostOf(req: { headers: Record<string, unknown> }, id: string): ShowRow {
  const s = getShow(id);
  if (!canHost(bearer(req), s)) throw Object.assign(new Error("This link doesn't control that show"), { statusCode: 401 });
  return mustShow(id);
}

function mustShow(id: string): ShowRow {
  const s = getShow(id);
  if (!s) throw Object.assign(new Error("no such show"), { statusCode: 404 });
  return s;
}

app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
  const code = err instanceof ShowError || err instanceof CheerError ? 409 : (err.statusCode ?? 500);
  if (code >= 500) app.log.error(err);
  reply.code(code).send({ error: err.message });
});

// ---------------------------------------------------------------- public API

let rr = 0;
app.get("/api/config", async () => ({
  hubAddr: hubPublicAddr(),
  hubPubkey: hubState.pubkey,
  ckbRpcUrl: config.ckbRpcUrls[rr++ % config.ckbRpcUrls.length],
  grant: config.grantShannons,
  channel: config.channelShannons,
  oneWay: config.oneWay,
  explorer: "https://testnet.explorer.nervos.org",
  // The hub's channel-accept settings (shannons, from its node_info; null = not reported). The
  // sponsor's in-browser wallet sizes its channel to the hub with these (app/src/sponsor/funding.ts).
  hubAcceptMin: hubState.acceptMin,
  hubAcceptFunding: hubState.acceptFunding,
}));

// Whether the hub sees a (non-player) node right now: the sponsor's browser wallet relinks on "false".
app.get<{ Params: { pubkey: string } }>("/api/hub/peer/:pubkey", async (req) => hubPeerStatus(req.params.pubkey));

app.get("/api/health", async () => ({ hubOk: hubState.ok, hubError: hubState.error, hubPeers: hubState.peers.size, updatedAt: hubState.updatedAt, capacity: await capacity() }));

app.get<{ Params: { id: string } }>("/api/shows/:id", async (req) => publicState(mustShow(req.params.id), { withRoster: true }));

app.get<{ Params: { id: string } }>("/api/shows/:id/proof", async (req) => {
  const s = mustShow(req.params.id);
  const channels = db
    .prepare(
      `SELECT p.pubkey, p.channel_id, p.channel_outpoint, p.grant_tx, p.close_tx, p.stage
       FROM show_players sp JOIN players p ON p.pubkey = sp.pubkey WHERE sp.show_id = ? ORDER BY sp.joined_at`,
    )
    .all(s.id);
  const payouts = payoutsFor(s.id).map((p) => ({
    id: p.id,
    q: p.q,
    pubkey: p.pubkey,
    amount: p.amount,
    status: p.status,
    attempts: p.attempts,
    method: p.method,
    paymentHash: p.payment_hash,
    preimage: p.preimage,
    latencyMs: p.latency_ms,
    reason: p.reason,
  }));
  const attempts = db
    .prepare(
      `SELECT a.payout_id, a.n, a.method, a.payment_hash, a.status, a.started_at, a.ended_at, a.error
       FROM payout_attempts a JOIN payouts p ON p.id = a.payout_id WHERE p.show_id = ? ORDER BY a.payout_id, a.n`,
    )
    .all(s.id);
  return { show: proofData(s), stats: showStats(s.id), payouts, attempts, channels, escrow: escrowProof(s.id), events: eventsFor(s.id) };
});

// The tranche invoices, for a sponsor who pays them from their own node (scripts/sponsor-pay.ts).
app.get<{ Params: { id: string } }>("/api/shows/:id/escrow", async (req) => {
  const s = mustShow(req.params.id);
  return { showId: s.id, commitment: s.commitment, tranches: escrowInvoices(s.id) };
});

app.get<{ Params: { id: string } }>("/api/shows/:id/leaderboard", async (req) => {
  const s = mustShow(req.params.id);
  // Display names only (chosen by players for the big screen). Same ranking as the live board
  // (leaderboard.ts): CKB won, then right answers, then the faster total answer time.
  return standings(s.id)
    .filter((x) => x.rank != null)
    .slice(0, 10)
    .map((x) => ({ rank: x.rank, name: sanitizeName(x.name), k: coinKey(x.pubkey), correct: x.correct, won: x.won, speed: x.speed }));
});

// ---------------------------------------------------------------- host API

// Self-serve: open a room without an account. The host key in the reply is the only copy.
app.post<{ Body: RoomInput }>("/api/rooms", async (req) => {
  const { show, hostKey } = createRoom(req.body ?? {}, req.ip);
  // The room exists now: whatever happens to the prize pool, the host must get the only copy of the key.
  await setupEscrow(show, (JSON.parse(show.questions_json) as unknown[]).length).catch((e) => app.log.error(e, "escrow setup failed"));
  return { ...publicState(getShow(show.id)!), hostKey };
});
app.get("/api/rooms/limits", async () => {
  const { enabled, maxQuestions, maxPrizeCkb, maxPlayers, maxAheadHours } = roomLimits();
  return { enabled, maxQuestions, maxPrizeCkb, maxPlayers, maxAheadHours };
});

app.get("/api/host/shows", async (req) => {
  requireHost(req);
  return (db.prepare("SELECT id FROM shows ORDER BY created_at DESC LIMIT 50").all() as { id: string }[]).map((r) => publicState(getShow(r.id)!).show);
});

app.post<{ Body: { title: string; questions: unknown; prizeCkb?: number; questionSecs?: number; maxPlayers?: number; startsAt?: unknown } }>("/api/host/shows", async (req) => {
  requireHost(req);
  const s = createShow(req.body);
  await setupEscrow(s, (JSON.parse(s.questions_json) as unknown[]).length);
  return publicState(getShow(s.id)!);
});

for (const action of ["start", "reveal", "next", "end"] as const) {
  app.post<{ Params: { id: string } }>(`/api/host/shows/:id/${action}`, async (req) => {
    requireHostOf(req, req.params.id);
    if (action === "start") start(req.params.id);
    if (action === "reveal") await reveal(req.params.id);
    if (action === "next") next(req.params.id);
    if (action === "end") await finish(req.params.id);
    return publicState(getShow(req.params.id)!);
  });
}

// Set or clear the scheduled start (lobby only): {startsAt: epoch ms | ISO time with zone | null}.
// The countdown is for the room; the show still starts only when the host presses Start.
app.post<{ Params: { id: string }; Body: { startsAt?: unknown } }>("/api/host/shows/:id/schedule", async (req) => {
  const s = requireHostOf(req, req.params.id);
  if (s.host_key_hash && !canHost(bearer(req))) {
    const at = parseStartsAt(req.body?.startsAt ?? null);
    if (at != null && at > Date.now() + roomLimits().maxAheadHours * 3600_000) throw new ShowError(`Schedule the start within the next ${roomLimits().maxAheadHours} hours`);
  }
  return publicState(schedule(req.params.id, req.body?.startsAt ?? null));
});

app.get<{ Params: { id: string } }>("/api/host/shows/:id/stats", async (req) => {
  return showStats(requireHostOf(req, req.params.id).id);
});

// Rows for the host console's CSV downloads and show report (names and per-player totals).
app.get<{ Params: { id: string } }>("/api/host/shows/:id/report", async (req) => {
  const s = requireHostOf(req, req.params.id);
  return { showId: s.id, generatedAt: Date.now(), ...hostReport(s.id) };
});

app.get("/api/host/treasury", async (req) => {
  requireHost(req);
  const t = await treasuryInfo();
  return { address: t.address, balance: t.balance.toString() };
});

// ---------------------------------------------------------------- WebSocket protocol
//
// client → server: hello{showId,pubkey,address,name} | watch{showId} | answer{q,choice,invoice}
//                  | invoice_for{payoutId,invoice} | visibility{visible} | hub_link{up,stuck} | cashout_started | cheer{q} | ping
// server → client: state, me{name,k}, grant_sent, channel_status, question, reveal, payout, request_invoice,
//                  show_end, answer_ok, hub_peer{connected}, hub_ok{ok}, leaderboard, my_rank,
//                  cheer{name,k,q}, cheer_ok{q}, error, pong

app.register(async (f) => {
  f.get("/ws", { websocket: true }, (socket, req) => {
    const sink: Sink = { send: (m) => socket.readyState === 1 && socket.send(JSON.stringify(m)) };
    let showId: string | null = null;
    let pubkey: string | null = null;
    const ua = req.headers["user-agent"];
    let rateSec = 0;
    let rateN = 0;

    const fail = (ref: string | undefined, e: unknown) =>
      sink.send({ t: "error", ref, error: e instanceof ShowError || e instanceof Error ? e.message : String(e) });

    socket.on("message", async (raw) => {
      // A page sends a few messages a second at most: a socket that floods is closed.
      const sec = Math.floor(Date.now() / 1000);
      if (sec !== rateSec) (rateSec = sec), (rateN = 0);
      if (++rateN > 30) return socket.close(1008, "too many messages");
      let msg: Record<string, any>;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return fail(undefined, "bad json");
      }
      // "null" and "5" are valid JSON: reading msg.t of null here would throw and take the server down.
      if (typeof msg !== "object" || msg === null) return fail(undefined, "bad message");
      try {
        switch (msg.t) {
          case "ping":
            return sink.send({ t: "pong", serverTime: Date.now() });

          case "watch": {
            // big screen, host console or proof page
            const s = mustShow(String(msg.showId));
            if (showId) registry.unwatchShow(showId, sink);
            showId = s.id;
            registry.watchShow(s.id, sink);
            sink.send(publicState(s, { withRoster: true }));
            sendLeaderboard(sink, s.id);
            return;
          }

          case "hello": {
            const pk = String(msg.pubkey ?? "");
            if (!/^0[23][0-9a-f]{64}$/i.test(pk.replace(/^0x/, ""))) throw new Error("bad pubkey");
            if (!/^ckt1[0-9a-z]{40,120}$/.test(String(msg.address ?? ""))) throw new Error("bad testnet address");
            const name = sanitizeName(msg.name);
            if (!getPlayer(pk) && !allowNewWallet(req.ip)) throw new Error("Too many new wallets from this network in the last hour. Try again later.");
            upsertPlayer(pk, String(msg.address), name, ua);
            const s = join(String(msg.showId), pk, ua);
            if (pubkey && pubkey !== pk) registry.removePlayer(pubkey, sink);
            pubkey = pk;
            showId = s.id;
            registry.addPlayer(pk, sink);
            registry.watchShow(s.id, sink);
            sink.send(publicState(s, { withRoster: true }));
            sink.send({ t: "me", name, k: coinKey(pk) });
            // This player's answers and payouts in this show (reconnect / refresh), right after the
            // state and before the onboarding check (which may wait on a CKB RPC): otherwise a
            // returning player briefly sees "No answer this time". `replay` so the app shows payouts
            // without celebrating each one again.
            const mine = db.prepare("SELECT q, choice FROM answers WHERE show_id = ? AND pubkey = ?").all(s.id, pk);
            sink.send({ t: "my_answers", answers: mine });
            for (const po of payoutsFor(s.id).filter((x) => x.pubkey === pk))
              sink.send({ t: "payout", replay: true, payoutId: po.id, showId: s.id, q: po.q, amount: po.amount, status: po.status, attempts: po.attempts, latencyMs: po.latency_ms, method: po.method, paymentHash: po.payment_hash, reason: po.reason });
            sendLeaderboard(sink, s.id, pk);
            sink.send({ t: "hub_peer", connected: hubState.peers.has(pk) });
            // An ended show needs no new channel (a returning player who cashed out would get a fresh
            // 400 CKB one just by reopening the link), unless a prize of theirs is still waiting for one.
            const over = s.status === "ended" || s.status === "settled";
            const owed = db.prepare("SELECT 1 FROM payouts WHERE show_id = ? AND pubkey = ? AND status = 'waiting' LIMIT 1").get(s.id, pk);
            const p = over && !owed ? getPlayer(pk)! : await onboard(pk);
            sink.send(channelStatusMsg(p));
            // invoice requests sent while this player was away
            resendInvoiceRequests(pk);
            return;
          }

          case "answer": {
            if (!pubkey || !showId) throw new Error("say hello first");
            const r = await answer(showId, pubkey, Number(msg.q), Number(msg.choice), msg.invoice ? String(msg.invoice) : undefined);
            return sink.send({ t: "answer_ok", q: Number(msg.q), choice: Number(msg.choice), ...r });
          }

          case "invoice_for": {
            if (!pubkey) throw new Error("say hello first");
            const po = db.prepare("SELECT amount FROM payouts WHERE id = ? AND pubkey = ?").get(Number(msg.payoutId), pubkey) as { amount: number } | undefined;
            if (!po) throw new Error("no such payout");
            const inv = await checkInvoice(String(msg.invoice), pubkey, po.amount);
            receiveFreshInvoice(Number(msg.payoutId), pubkey, inv.invoice);
            return;
          }

          case "visibility": {
            // The page went to the background or came back. Payouts wait while it's hidden (payouts.ts).
            registry.setVisible(sink, msg.visible !== false);
            return;
          }

          case "hub_link": {
            // Whether the page's own node is linked to the hub. Payouts wait while it isn't (payouts.ts).
            registry.setLinked(sink, msg.up === true);
            if (msg.stuck === true && msg.up !== true && pubkey) await dropDeadLink(pubkey);
            return;
          }

          case "cheer": {
            if (!pubkey || !showId) throw new Error("say hello first");
            const c = cheer(showId, pubkey, Number(msg.q));
            return sink.send({ t: "cheer_ok", q: c.q });
          }

          case "cashout_started": {
            // Logged in the public proof log: only the player's own current channel, once.
            const ch = String(msg.channelId ?? "");
            if (!pubkey || !/^0x[0-9a-f]{64}$/.test(ch) || getPlayer(pubkey)?.channel_id !== ch || cashoutLogged.has(ch)) return;
            cashoutLogged.add(ch);
            logEvent(showId, "cashout_started", { pubkey, channelId: ch });
            return;
          }

          default:
            throw new Error(`unknown message ${msg.t}`);
        }
      } catch (e) {
        fail(msg.t, e);
      }
    });

    socket.on("close", () => {
      if (pubkey) registry.removePlayer(pubkey, sink);
      if (showId) registry.unwatchShow(showId, sink);
    });
  });
});

// ---------------------------------------------------------------- static app (docker / single process)

if (config.appDist) {
  await app.register(fstatic, {
    root: config.appDist,
    setHeaders: (res) => {
      res.header("Cross-Origin-Opener-Policy", "same-origin");
      res.header("Cross-Origin-Embedder-Policy", "require-corp");
      res.header("Cross-Origin-Resource-Policy", "same-origin");
    },
  });
  // SPA fallback for /s/:id, /host, /screen/:id, /proof/:id
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith("/api") || req.url.startsWith("/ws")) return reply.code(404).send({ error: "not found" });
    reply
      .header("Cross-Origin-Opener-Policy", "same-origin")
      .header("Cross-Origin-Embedder-Policy", "require-corp")
      .sendFile("index.html");
  });
}

// ---------------------------------------------------------------- start

await startHubState();
app.log.info({ hub: hubState.pubkey, hubAddr: hubPublicAddr(), oneWay: config.oneWay }, "hub connected");
recoverOnboarding();
resumeShows();
startOnboarding();
await startPayouts();
onEscrowChange((id) => {
  const s = getShow(id);
  if (s) notify.show(id, publicState(s));
});
startEscrow();
// Public rooms nobody runs: end them, which refunds their prize pool.
setInterval(() => {
  try {
    for (const id of closeAbandonedRooms()) app.log.info({ showId: id }, "closed an abandoned room");
  } catch (e) {
    app.log.error(e);
  }
}, 60_000);
await app.listen({ port: config.port, host: config.host });
