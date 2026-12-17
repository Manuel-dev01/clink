// Player onboarding: reserve grant (batched on-chain) → channel open (queued) → ready.
//
// Stages: new → grant_queued → granting → open_queued → opening → ready   (or failed)
//
// Why a grant: the player's node must lock its own 100 CKB reserve even in a one-way channel,
// and its funding input must also leave a ≥61 CKB change cell (SPIKES.md S3), so a new player
// receives GRANT_CKB (162) before the hub opens the channel.
import { config } from "./config.ts";
import { db, now } from "./db.ts";
import { logEvent } from "./events.ts";
import { hub, toHex, RpcError } from "./hub.ts";
import { hubState, readyChannel } from "./hubState.ts";
import { notify, registry } from "./notify.ts";
import { balanceOf, ckbClient, sendGrantTx } from "./ckb.ts";

export type Stage = "new" | "grant_queued" | "granting" | "open_queued" | "opening" | "ready" | "failed";

export interface PlayerRow {
  pubkey: string;
  address: string;
  name: string;
  stage: Stage;
  stage_detail: string | null;
  grant_tx: string | null;
  open_attempts: number;
  open_started_at: number | null;
  channel_id: string | null;
  cashed_out_at: number | null;
  channel_outpoint: string | null;
  ready_at: number | null;
  first_seen: number;
}

export const getPlayer = (pubkey: string) => db.prepare("SELECT * FROM players WHERE pubkey = ?").get(pubkey) as PlayerRow | undefined;

function setStage(pubkey: string, stage: Stage, detail: string | null = null, extra: Record<string, unknown> = {}) {
  const cols = Object.keys(extra);
  db.prepare(`UPDATE players SET stage = ?, stage_detail = ?${cols.map((c) => `, ${c} = ?`).join("")} WHERE pubkey = ?`).run(
    stage,
    detail,
    ...(Object.values(extra) as (string | number | null)[]),
    pubkey,
  );
  const p = getPlayer(pubkey)!;
  notify.player(pubkey, channelStatusMsg(p));
  return p;
}

export function channelStatusMsg(p: PlayerRow) {
  return {
    t: "channel_status",
    stage: p.stage,
    detail: p.stage_detail,
    channelId: p.channel_id,
    outpoint: p.channel_outpoint,
    grantTx: p.grant_tx,
  };
}

const newWallets = new Map<string, number[]>(); // ip → times it brought a new wallet, last hour

/**
 * May this address start one more new wallet? Each one costs a 162 CKB grant and a 400 CKB channel.
 * Loopback means the real address is unknown (a proxy that doesn't pass it on): never block on that.
 * Set high enough for a room of people on one Wi-Fi.
 */
export function allowNewWallet(ip: string | undefined, t = now()) {
  if (!ip || /^(127\.|::1$|::ffff:127\.)/.test(ip)) return true;
  const recent = (newWallets.get(ip) ?? []).filter((x) => x > t - 3600_000);
  if (recent.length >= config.rooms.newWalletsPerIpHour) return false;
  newWallets.set(ip, [...recent, t]);
  return true;
}

/** Create or refresh the player's row. Must run before the player joins a show (foreign key). */
export function upsertPlayer(pubkey: string, address: string, name: string, userAgent: string | undefined) {
  // Check first: a hello with someone else's pubkey must not even change their name.
  const before = getPlayer(pubkey);
  if (before && before.address !== address) throw new Error("address does not match this node's earlier address");
  const t = now();
  db.prepare(
    `INSERT INTO players (pubkey, address, name, first_seen, last_seen, user_agent) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(pubkey) DO UPDATE SET name = excluded.name, last_seen = excluded.last_seen, user_agent = excluded.user_agent`,
  ).run(pubkey, address, name, t, t, userAgent ?? null);
  const p = getPlayer(pubkey)!;
  if (p.address !== address) throw new Error("address does not match this node's earlier address");
  return p;
}

/** Called on every hello, after upsertPlayer. Decides where this player's onboarding stands. */
export async function onboard(pubkey: string) {
  let p = getPlayer(pubkey)!;
  const address = p.address;

  const ch = readyChannel(pubkey);
  if (ch) {
    if (p.stage !== "ready" || p.channel_id !== ch.channel_id) p = markReady(p, ch.channel_id, ch.channel_outpoint);
    else notify.player(pubkey, channelStatusMsg(p));
    return p;
  }
  if (["grant_queued", "granting", "open_queued", "opening"].includes(p.stage)) {
    notify.player(pubkey, channelStatusMsg(p));
    return p;
  }
  // The channel went away (cash-out, or a force close by the hub) and the player said hello before
  // the open queue noticed: record the closure (close tx, event) before re-onboarding, as the
  // open queue would have. Seen when a tab died mid-payout and came back 35 s later.
  if (p.stage === "ready" && p.channel_id) {
    await channelGone(p, false);
    p = getPlayer(pubkey)!;
    // Still "ready": the channel is closing (cash-out takes about a minute) and its close isn't
    // recorded yet. Re-onboarding now would grant again or open a second channel beside it.
    if (p.stage === "ready") {
      notify.player(pubkey, channelStatusMsg(p));
      return p;
    }
  }
  ourFailures.delete(pubkey); // they asked again: no waiting
  // new, failed, or a returning player whose channel was closed (cash-out).
  // A failed balance read (CKB RPC down) still queues the grant: grantWave re-checks the balance
  // of anyone granted before, and a stuck "new" would leave the player with no way forward.
  const bal = await balanceOf(address).catch(() => -1n);
  if (bal >= BigInt(config.grantShannons)) {
    return setStage(pubkey, "open_queued", "wallet already funded", { open_attempts: 0 });
  }
  return setStage(pubkey, "grant_queued", null, { open_attempts: 0 });
}

function markReady(p: PlayerRow, channelId: string, outpoint: string | null) {
  const t = now();
  ourFailures.delete(p.pubkey);
  stateSince.delete(p.pubkey);
  const q = setStage(p.pubkey, "ready", null, { channel_id: channelId, channel_outpoint: outpoint, ready_at: t });
  logEvent(null, "channel_ready", {
    pubkey: p.pubkey,
    channelId,
    outpoint,
    msSinceOpen: p.open_started_at ? t - p.open_started_at : null,
    msSinceFirstSeen: t - p.first_seen,
  });
  return q;
}

// ---------------------------------------------------------------- grant batcher

let granting = false;
export const grantWaveForTest = () => grantWave();
async function grantWave() {
  if (granting) return;
  // Only wallets whose node the hub can see: a script that sends hellos without running a node
  // gets nothing. A real page links to the hub as it starts, so it waits at most a wave or two.
  const batch = (db.prepare("SELECT * FROM players WHERE stage = 'grant_queued' ORDER BY last_seen").all() as unknown as PlayerRow[])
    .filter((p) => hubState.peers.has(p.pubkey))
    .slice(0, 60);
  if (!batch.length) return;
  granting = true;
  const sentAt = now();
  let sent: string | null = null;
  try {
    // Granted before (a retry, or a re-onboard after cash-out): skip anyone who already holds a grant.
    for (const p of batch.filter((x) => x.grant_tx)) {
      const bal = await balanceOf(p.address).catch(() => null);
      if (bal !== null && bal >= BigInt(config.grantShannons)) setStage(p.pubkey, "open_queued", "wallet already funded", { open_attempts: 0 });
    }
    const funded = new Set(batch.filter((p) => getPlayer(p.pubkey)?.stage !== "grant_queued").map((p) => p.pubkey));
    if (funded.size) batch.splice(0, batch.length, ...batch.filter((p) => !funded.has(p.pubkey)));
    if (!batch.length) return;
    const txHash = await sendGrantTx(
      batch.map((p) => p.address),
      config.grantShannons,
      (h) => {
        sent = h;
        db.prepare("INSERT INTO grants (tx_hash, outputs, amount_each, sent_at) VALUES (?, ?, ?, ?)").run(h, batch.length, config.grantShannons, sentAt);
        for (const p of batch) {
          setStage(p.pubkey, "granting", null, { grant_tx: h, grant_sent_at: sentAt });
          notify.player(p.pubkey, { t: "grant_sent", txHash: h, amount: config.grantShannons });
        }
        logEvent(null, "grant_sent", { txHash: h, outputs: batch.length, amountEach: config.grantShannons });
      },
    );
    const t = now();
    db.prepare("UPDATE grants SET committed_at = ? WHERE tx_hash = ?").run(t, txHash);
    for (const p of batch) setStage(p.pubkey, "open_queued", null, { granted_at: t });
    logEvent(null, "grant_committed", { txHash, outputs: batch.length, msToCommit: t - sentAt });
  } catch (e) {
    const msg = (e as Error).message.slice(0, 300);
    logEvent(null, "grant_failed", { error: msg, players: batch.length, txHash: sent });
    if (sent) {
      // The tx went out; only the wait for it failed. Sending again would grant twice: keep the
      // players in "granting" and keep watching this tx.
      void confirmGrantLater(sent, batch, sentAt);
    } else for (const p of batch) setStage(p.pubkey, "grant_queued", `grant failed, retrying: ${msg}`);
  } finally {
    granting = false;
  }
}

/** A grant tx that went out but whose commit wait failed: poll it (errors are just retried) until it
 *  commits, or give up after 15 min and re-queue, where grantWave's balance check stops a second grant. */
async function confirmGrantLater(txHash: string, batch: PlayerRow[], sentAt: number) {
  const until = now() + 15 * 60_000;
  while (now() < until) {
    await new Promise((r) => setTimeout(r, 5000));
    const st = await ckbClient.getTransaction(txHash).then((r) => r?.status ?? null, () => null);
    if (st === "committed") {
      const t = now();
      db.prepare("UPDATE grants SET committed_at = ? WHERE tx_hash = ?").run(t, txHash);
      for (const p of batch) if (getPlayer(p.pubkey)?.stage === "granting") setStage(p.pubkey, "open_queued", null, { granted_at: t });
      logEvent(null, "grant_committed", { txHash, outputs: batch.length, msToCommit: t - sentAt, late: true });
      return;
    }
    if (st === "rejected") break;
  }
  for (const p of batch) if (getPlayer(p.pubkey)?.stage === "granting") setStage(p.pubkey, "grant_queued", "grant not confirmed, retrying");
}

// ---------------------------------------------------------------- open queue

/**
 * Opens that vanished: fnn drops a channel whose funding attempt failed without leaving a state (S4).
 * The grace must outlast the hub's funding step: the hub builds the funding tx before the channel
 * shows in list_channels, and that took 15-17 s on the local hub (fnn.log "CkbChainActor, Fund,
 * elapsed_ms"). A 15 s grace declared live opens "dropped" and started a second open to the same
 * player; the two then aborted each other (TxAbort in CollaboratingFundingTx).
 */
const DROP_GRACE_MS = 60_000;
const OPEN_TIMEOUT_MS = 10 * 60_000;

export function openTick() {
  if (!hubState.ok) return;
  const t = now();

  // 1. watch channels being opened
  const opening = db.prepare("SELECT * FROM players WHERE stage = 'opening'").all() as unknown as PlayerRow[];
  let parked = 0; // funded opens waiting for an absent player; they do not hold an open slot
  for (const p of opening) {
    const chans = hubState.channels.get(p.pubkey) ?? [];
    const ready = chans.find((c) => c.state.state_name === "ChannelReady");
    if (ready) {
      markReady(p, ready.channel_id, ready.channel_outpoint);
      continue;
    }
    const pending = chans.find((c) => c.state.state_name !== "Closed" && !c.failure_detail);
    const age = t - (p.open_started_at ?? t);
    // Funding tx is on-chain; only the player's channel_ready is missing (their tab closed or slept).
    // fnn refuses abandon_channel here, and a retry would lock a second 400 CKB. When the player's
    // node reconnects, fnn re-establishes and the channel becomes ready on its own. Seen on the VPS
    // with a debug browser closed mid-open.
    if (pending && pending.state.state_name === "AwaitingChannelReady") {
      if (age > OPEN_TIMEOUT_MS) {
        parked++;
        const detail = "funded; waiting for the player's node to come back";
        if (detail !== p.stage_detail) setStage(p.pubkey, "opening", detail);
      }
      continue;
    }
    // The player's node never answered our OpenChannel (seen when a tab was asleep or reconnecting):
    // the hub would wait indefinitely in NegotiatingFunding / OUR_INIT_SENT. Abandon and try again.
    if (pending && pending.state.state_name === "NegotiatingFunding" && !/THEIR_INIT_SENT/.test(pending.state.state_flags ?? "") && age > NO_ANSWER_MS) {
      void abandonAndRetry(p, pending.channel_id, "player's node did not answer the open request");
      continue;
    }
    // Stuck before both sides have signed: normally these states pass in ~15 s (S3), so minutes in
    // the same one means the player's node went away mid-negotiation. Abandoning is still allowed here.
    if (pending && PRE_SIGNING.has(pending.state.state_name)) {
      const seen = stateSince.get(p.pubkey);
      // Per channel: a retry starts its own clock, or it is abandoned seconds in (seen Dec 15: 25 s).
      const state = `${pending.channel_id} ${pending.state.state_name}`;
      if (!seen || seen.state !== state) stateSince.set(p.pubkey, { state, since: t });
      else if (t - seen.since > STUCK_MS) {
        stateSince.delete(p.pubkey);
        void abandonAndRetry(p, pending.channel_id, `stuck in ${pending.state.state_name}`);
        continue;
      }
    }
    if (pending && age < OPEN_TIMEOUT_MS) {
      const detail = pending.state.state_name;
      if (detail !== p.stage_detail) setStage(p.pubkey, "opening", detail);
      continue;
    }
    if (pending) {
      void abandonAndRetry(p, pending.channel_id, "open timed out");
      continue;
    }
    if (age < DROP_GRACE_MS) continue;
    // Failed opens are kept by the hub as Closed / FUNDING_ABORTED with a failure_detail, but plain
    // list_channels hides them; ask for them explicitly to record the real reason. If the hub does
    // still have a live open to this player, keep waiting for it rather than opening another.
    void failedOpenReason(p).then((why) => {
      if (why !== null) retryOrFail(p, why);
    });
  }

  // 2. ready players whose channel has gone (cashed out or closed): they re-onboard on next hello.
  const ready = db.prepare("SELECT * FROM players WHERE stage = 'ready'").all() as unknown as PlayerRow[];
  for (const p of ready) if (!readyChannel(p.pubkey)) void channelGone(p);

  // 3. start new opens, up to the concurrency limit, for players whose node is connected to the hub
  let slots = config.openConcurrency - (opening.length - parked);
  if (slots <= 0) return;
  const queued = db.prepare("SELECT * FROM players WHERE stage = 'open_queued' ORDER BY granted_at, last_seen").all() as unknown as PlayerRow[];
  for (const p of queued) {
    if (slots <= 0) break;
    if (!hubState.peers.has(p.pubkey)) continue; // wait for the browser node to connect
    if ((ourFailures.get(p.pubkey)?.retryAt ?? 0) > now()) continue;
    // Never two opens to one player: they abort each other, and each locks 400 CKB.
    const chans = hubState.channels.get(p.pubkey) ?? [];
    const ready = chans.find((c) => c.state.state_name === "ChannelReady");
    if (ready) {
      markReady(p, ready.channel_id, ready.channel_outpoint);
      continue;
    }
    if (chans.some((c) => OPENING_STATES.has(c.state.state_name) && !c.failure_detail)) continue;
    slots--;
    startOpen(p);
  }
}

const NO_ANSWER_MS = 60_000;
const STUCK_MS = 3 * 60_000;
const PRE_SIGNING = new Set(["NegotiatingFunding", "CollaboratingFundingTx", "SigningCommitment"]);
const OPENING_STATES = new Set([...PRE_SIGNING, "AwaitingTxSignatures", "AwaitingChannelReady"]);
const stateSince = new Map<string, { state: string; since: number }>();
const resolving = new Set<string>(); // players whose failed open is being looked into (one at a time)

async function abandonAndRetry(p: PlayerRow, channelId: string, why: string) {
  if (resolving.has(p.pubkey)) return;
  resolving.add(p.pubkey);
  try {
    try {
      await hub.abandonChannel(channelId);
    } catch (e) {
      // Not abandonable (e.g. funding already on-chain): do not open a second channel next to it.
      logEvent(null, "open_abandon_failed", { pubkey: p.pubkey, channelId, why, error: String((e as Error).message ?? e).slice(0, 300) });
      return;
    }
    retryOrFail(p, why);
  } finally {
    resolving.delete(p.pubkey);
  }
}

/** Why the open went away, or null when the hub still has a live open to this player. */
async function failedOpenReason(p: PlayerRow): Promise<string | null> {
  if (resolving.has(p.pubkey)) return new Promise(() => {}); // already handled by another tick
  resolving.add(p.pubkey);
  try {
    const { channels } = await hub.listChannels({ pubkey: p.pubkey, only_pending: true });
    const since = (p.open_started_at ?? 0) - 5000;
    const mine = channels.filter((c) => Number(BigInt(c.created_at)) >= since);
    const live = mine.find((c) => !c.failure_detail && c.state.state_name !== "Closed");
    if (live && now() - (p.open_started_at ?? now()) < OPEN_TIMEOUT_MS) {
      if (p.stage_detail !== live.state.state_name) setStage(p.pubkey, "opening", live.state.state_name);
      return null;
    }
    const failed = mine.filter((c) => c.failure_detail).sort((a, b) => Number(BigInt(b.created_at) - BigInt(a.created_at)))[0];
    return failed?.failure_detail?.slice(0, 300) ?? "open dropped by the hub";
  } catch {
    return "open dropped by the hub";
  } finally {
    resolving.delete(p.pubkey);
  }
}

const checkingGone = new Set<string>();
async function channelGone(p: PlayerRow, reonboard = true) {
  if (checkingGone.has(p.pubkey)) return;
  checkingGone.add(p.pubkey);
  try {
    const { channels } = await hub.listChannels({ pubkey: p.pubkey, include_closed: true });
    const ch = channels.find((c) => c.channel_id === p.channel_id);
    // Wait until it is Closed: while ShuttingDown the shutdown tx hash is not known yet.
    if (ch && ch.state.state_name !== "Closed") return;
    const closeTx = ch?.shutdown_transaction_hash ?? null;
    const forced = /UNCOOPERATIVE/.test(ch?.state.state_flags ?? "");
    const cashedOutAt = forced ? p.cashed_out_at : now(); // a force close is not the player's cash-out
    // A hello may have re-onboarded the player meanwhile: record the close, keep the newer stage.
    if (getPlayer(p.pubkey)?.stage === "ready") setStage(p.pubkey, "new", "channel closed", { cashed_out_at: cashedOutAt, close_tx: closeTx });
    else db.prepare("UPDATE players SET cashed_out_at = ?, close_tx = ? WHERE pubkey = ?").run(cashedOutAt, closeTx, p.pubkey);
    logEvent(null, "channel_closed", { pubkey: p.pubkey, channelId: p.channel_id, closeTx, flags: ch?.state.state_flags ?? null });
    // A force close (not the player's own cash-out) while they're still in the show: start a new
    // channel now instead of waiting for their next hello, or every later prize waits for a reload.
    // Same after a normal cash-out if a prize is still waiting for a channel (a "channel full" prize).
    const waiting = !!db.prepare("SELECT 1 FROM payouts WHERE pubkey = ? AND status = 'waiting' LIMIT 1").get(p.pubkey);
    if (reonboard && (forced || waiting) && registry.isOnline(p.pubkey) && getPlayer(p.pubkey)?.stage === "new") {
      logEvent(null, "reonboard_after_force_close", { pubkey: p.pubkey, channelId: p.channel_id });
      void onboard(p.pubkey).catch(() => {});
    }
  } catch {
    /* try again next tick */
  } finally {
    checkingGone.delete(p.pubkey);
  }
}

/** After a restart: a grant wave that was mid-flight goes back to the queue (the balance check avoids paying twice). */
export function recoverOnboarding() {
  const stuck = db.prepare("SELECT * FROM players WHERE stage = 'granting'").all() as unknown as PlayerRow[];
  for (const p of stuck) setStage(p.pubkey, "new", "server restarted during grant");
}

function retryOrFail(p: PlayerRow, why: string) {
  logEvent(null, "channel_open_failed", { pubkey: p.pubkey, attempt: p.open_attempts, reason: why });
  // Our own side failed (the public CKB RPC dropped a call, or the hub was down): nothing is wrong with
  // the player, so it doesn't use up an attempt. Wait a little longer each time, and stop in the end.
  if (OUR_SIDE.test(why)) {
    const n = (ourFailures.get(p.pubkey)?.n ?? 0) + 1;
    if (n <= MAX_OUR_FAILURES) {
      ourFailures.set(p.pubkey, { n, retryAt: now() + Math.min(n * 5000, 30_000) });
      setStage(p.pubkey, "open_queued", `retrying: ${why}`, { open_attempts: Math.max(0, p.open_attempts - 1) });
      return;
    }
  }
  if (p.open_attempts < config.openMaxAttempts) setStage(p.pubkey, "open_queued", `retrying: ${why}`);
  else setStage(p.pubkey, "failed", why);
}
const OUR_SIDE = /Failed to call CKB RPC|hub unreachable/i;
const MAX_OUR_FAILURES = 10;
const ourFailures = new Map<string, { n: number; retryAt: number }>();

function startOpen(p: PlayerRow) {
  const attempts = p.open_attempts + 1;
  setStage(p.pubkey, "opening", "requested", { open_attempts: attempts, open_started_at: now() });
  logEvent(null, "channel_open_requested", { pubkey: p.pubkey, attempt: attempts, oneWay: config.oneWay, amount: config.channelShannons });
  hub
    .openChannel({ pubkey: p.pubkey, funding_amount: toHex(config.channelShannons), public: false, one_way: config.oneWay })
    .catch((e) => {
      const msg = e instanceof RpcError ? e.message : `hub unreachable: ${(e as Error).message}`;
      retryOrFail({ ...p, open_attempts: attempts }, msg.slice(0, 300));
    });
}

export function startOnboarding() {
  // A throw in a timer would take the server down mid-show: log it and try again next round.
  setInterval(() => grantWave().catch((e) => console.error("grantWave", e)), config.grantWaveMs).unref();
  setInterval(() => {
    try {
      openTick();
    } catch (e) {
      console.error("openTick", e);
    }
  }, 1000).unref();
}
