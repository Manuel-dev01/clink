// Payout engine: pays correct answers over the hub's channel to each player.
//
// Rules (written up in docs/PAYMENTS.md):
//  - One payout per (show, question, player): UNIQUE key in `payouts`.
//  - Never start an attempt while an earlier attempt is Created, Inflight or Unknown.
//  - Retry only after a definite Failed, at most twice (3 attempts in all):
//      attempt 1: the invoice the player sent with the answer
//      attempt 2: wait for the channel, ask the player's node for a fresh invoice
//      attempt 3: keysend
//    then Abandoned, with the reason, shown on the proof page.
//  - Player not ready yet (no channel): the payout waits and is paid once the channel is ready.
//  - Inflight for more than 20 s: handed to the reconcile loop, which keeps asking get_payment.
//  - A keysend whose send_payment call got no answer (transport error) is Unknown: we cannot
//    know its payment hash, so it is never retried automatically.
import { config } from "./config.ts";
import { db, now, tx } from "./db.ts";
import { logEvent } from "./events.ts";
import { fromHex, hub, toHex, RpcError, type Payment } from "./hub.ts";
import { hubState, readyChannel } from "./hubState.ts";
import { notify, registry } from "./notify.ts";

export type PayoutStatus = "waiting" | "queued" | "awaiting_invoice" | "inflight" | "success" | "abandoned" | "unknown";
type Method = "invoice" | "fresh_invoice" | "keysend";

export interface PayoutRow {
  id: number;
  show_id: string;
  q: number;
  pubkey: string;
  amount: number;
  status: PayoutStatus;
  attempts: number;
  next_method: Method;
  invoice: string | null;
  awaiting_since: number | null;
  payment_hash: string | null;
  preimage: string | null;
  method: string | null;
  created_at: number;
  done_at: number | null;
  latency_ms: number | null;
  reason: string | null;
}

const KEYSEND_RECORD = "0x4742"; // "GB": our ledger tag in keysend custom_records (key must be ≤ 0xffff)

const getPayout = (id: number) => db.prepare("SELECT * FROM payouts WHERE id = ?").get(id) as unknown as PayoutRow;

function update(id: number, fields: Partial<PayoutRow>) {
  const cols = Object.keys(fields);
  db.prepare(`UPDATE payouts SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`).run(
    ...(Object.values(fields) as (string | number | null)[]),
    id,
  );
  return getPayout(id);
}

function publish(p: PayoutRow) {
  const msg = {
    t: "payout",
    payoutId: p.id,
    showId: p.show_id,
    q: p.q,
    amount: p.amount,
    status: p.status,
    attempts: p.attempts,
    latencyMs: p.latency_ms,
    method: p.method,
    paymentHash: p.payment_hash,
    reason: p.reason,
  };
  notify.player(p.pubkey, msg);
  notify.show(p.show_id, { ...msg, pubkey: p.pubkey });
}

/** Create payouts for the winners of one question. Safe to call twice: the UNIQUE key ignores repeats. */
export function createPayouts(showId: string, q: number, amount: number, winners: { pubkey: string; invoice: string | null }[], at = now()) {
  const ins = db.prepare(
    `INSERT INTO payouts (show_id, q, pubkey, amount, status, next_method, invoice, created_at)
     VALUES (?, ?, ?, ?, 'waiting', ?, ?, ?) ON CONFLICT (show_id, q, pubkey) DO NOTHING`,
  );
  let created = 0;
  tx(() => {
    for (const w of winners) {
      const r = ins.run(showId, q, w.pubkey, amount, w.invoice ? "invoice" : "fresh_invoice", w.invoice, at);
      created += Number(r.changes);
    }
  });
  logEvent(showId, "payouts_created", { q, count: created, amount });
  tick();
  return created;
}

/** The player's node sent a fresh invoice for a payout we asked about. */
export function receiveFreshInvoice(payoutId: number, pubkey: string, invoice: string) {
  const p = getPayout(payoutId);
  if (!p || p.pubkey !== pubkey || p.status !== "awaiting_invoice") return false;
  update(p.id, { status: "queued", invoice, next_method: "invoice", awaiting_since: null });
  tick();
  return true;
}

// ---------------------------------------------------------------- scheduling

const active = new Set<number>(); // payouts with an attempt running in this process

function tick() {
  if (!hubState.ok) return;
  const t = now();

  // waiting → queued / awaiting_invoice once the channel is ready, the player's node is connected
  // and their page is not hidden (see canReceive)
  for (const p of db.prepare("SELECT * FROM payouts WHERE status = 'waiting'").all() as unknown as PayoutRow[]) {
    if (!canReceive(p.pubkey, p.amount)) {
      markFull(p);
      continue;
    }
    if (p.reason === CHANNEL_FULL) update(p.id, { reason: null });
    if (p.next_method === "fresh_invoice") requestInvoice(p);
    else publish(update(p.id, { status: "queued" }));
  }

  // awaiting_invoice: ask again if the player reconnected; fall back to keysend after the wait
  for (const p of db.prepare("SELECT * FROM payouts WHERE status = 'awaiting_invoice'").all() as unknown as PayoutRow[]) {
    if (t - (p.awaiting_since ?? t) > config.invoiceWaitMs) {
      logEvent(p.show_id, "payout_invoice_timeout", { payoutId: p.id, pubkey: p.pubkey, q: p.q });
      publish(update(p.id, { status: "queued", next_method: "keysend", invoice: null, awaiting_since: null }));
    }
  }

  // start attempts, up to the concurrency limit
  let slots = config.payoutConcurrency - active.size;
  if (slots <= 0) return;
  const queued = db.prepare("SELECT * FROM payouts WHERE status = 'queued' ORDER BY created_at, id LIMIT ?").all(slots) as unknown as PayoutRow[];
  for (const p of queued) {
    if (active.has(p.id)) continue;
    // A player whose node is offline (tab closed, phone asleep, hub restarting) can't receive:
    // sending now would only burn one of the three attempts (and the answer's own invoice).
    // Wait for the node to reconnect instead; the waiting loop above re-queues it.
    if (!canReceive(p.pubkey, p.amount)) {
      publish(update(p.id, { status: "waiting" }));
      markFull(getPayout(p.id));
      continue;
    }
    slots--;
    active.add(p.id);
    attempt(p).finally(() => active.delete(p.id));
  }
}

/**
 * A player said hello again (reload, reconnect): re-send any invoice request they may have missed
 * while offline, and restart its wait so they get the full window to answer.
 */
export function resendInvoiceRequests(pubkey: string) {
  const rows = db.prepare("SELECT * FROM payouts WHERE pubkey = ? AND status = 'awaiting_invoice'").all(pubkey) as unknown as PayoutRow[];
  for (const p of rows) {
    update(p.id, { awaiting_since: now() });
    notify.player(p.pubkey, { t: "request_invoice", payoutId: p.id, showId: p.show_id, q: p.q, amount: p.amount });
  }
  return rows.length;
}

/**
 * Send only to a player who can answer within fnn's 30 s: a TLC the player's node does not ack in
 * time makes the hub force-close the channel (fnn channel.rs PEER_CHANNEL_RESPONSE_TIMEOUT; seen
 * with a tab killed mid-payout and with the hub link cut at the reveal, PAYMENTS.md). So: a ready
 * channel, the node connected, and the page not reported hidden (a locked phone may freeze it).
 */
export const CHANNEL_FULL = "prize channel full: cash out, then come back to receive it";

/** The hub's side of the player's channel can still carry `amount` (prizes already in flight count as spent). */
function hasRoom(pubkey: string, amount: number) {
  const ch = readyChannel(pubkey);
  return !!ch && fromHex(ch.local_balance) - fromHex(ch.offered_tlc_balance) >= amount;
}

/** A channel that can't carry this prize would refuse all three attempts: the prize waits for a new channel, and the player is told why (once). */
function markFull(p: PayoutRow) {
  if (p.reason === CHANNEL_FULL || !readyChannel(p.pubkey) || hasRoom(p.pubkey, p.amount)) return;
  logEvent(p.show_id, "payout_channel_full", { payoutId: p.id, pubkey: p.pubkey, q: p.q, amount: p.amount });
  publish(update(p.id, { reason: CHANNEL_FULL }));
}

function canReceive(pubkey: string, amount: number) {
  return !!readyChannel(pubkey) && hasRoom(pubkey, amount) && hubState.peers.has(pubkey) && !registry.isHidden(pubkey) && !registry.isUnlinked(pubkey);
}

function requestInvoice(p: PayoutRow) {
  publish(update(p.id, { status: "awaiting_invoice", awaiting_since: now(), invoice: null }));
  notify.player(p.pubkey, { t: "request_invoice", payoutId: p.id, showId: p.show_id, q: p.q, amount: p.amount });
  if (!registry.isOnline(p.pubkey)) logEvent(p.show_id, "payout_player_offline", { payoutId: p.id, pubkey: p.pubkey });
}

// ---------------------------------------------------------------- one attempt

async function attempt(p: PayoutRow) {
  // Guard: never overlap attempts. Checked in the DB, not just in memory, so it survives restarts.
  const open = db
    .prepare("SELECT n, status FROM payout_attempts WHERE payout_id = ? AND status IN ('Created','Inflight','Unknown')")
    .get(p.id);
  if (open) return;
  if (p.attempts >= config.payoutMaxAttempts) return abandon(p, "max attempts reached");

  const method: "invoice" | "keysend" = p.next_method === "invoice" && p.invoice ? "invoice" : "keysend";
  const n = p.attempts + 1;
  const startedAt = now();
  tx(() => {
    db.prepare("INSERT INTO payout_attempts (payout_id, n, method, status, started_at) VALUES (?, ?, ?, 'Created', ?)").run(p.id, n, method, startedAt);
    db.prepare("UPDATE payouts SET status = 'inflight', attempts = ? WHERE id = ?").run(n, p.id);
  });
  publish(getPayout(p.id));

  const params =
    method === "invoice"
      ? { invoice: p.invoice, timeout: toHex(60) }
      : {
          target_pubkey: p.pubkey,
          amount: toHex(p.amount),
          keysend: true,
          timeout: toHex(60),
          custom_records: { [KEYSEND_RECORD]: "0x" + Buffer.from(`${p.show_id}:${p.q}`).toString("hex") },
        };

  let pay: Payment;
  try {
    pay = await hub.sendPayment(params);
  } catch (e) {
    if (e instanceof RpcError) {
      // The hub answered and refused: definite failure, nothing is in flight.
      return failed(p.id, n, null, e.message);
    }
    // No answer: the payment may or may not exist.
    if (method === "invoice") {
      // We know the hash from the invoice, so the reconcile loop can find out what happened.
      const { invoice } = await hub.parseInvoice(p.invoice!).catch(() => ({ invoice: null }));
      const hash = invoice?.data.payment_hash ?? null;
      markAttempt(p.id, n, { status: "Unknown", payment_hash: hash, error: (e as Error).message });
      update(p.id, { payment_hash: hash, status: "inflight" });
    } else {
      markAttempt(p.id, n, { status: "Unknown", error: (e as Error).message });
      publish(update(p.id, { status: "unknown", reason: "keysend sent but no response from the hub; check manually" }));
      logEvent(p.show_id, "payout_unknown", { payoutId: p.id, pubkey: p.pubkey, q: p.q });
    }
    return;
  }

  markAttempt(p.id, n, { status: pay.status, payment_hash: pay.payment_hash });
  update(p.id, { payment_hash: pay.payment_hash });

  // Fast poll for up to 20 s; after that the reconcile loop takes over.
  const deadline = startedAt + config.payoutFastPollMs;
  while ((pay.status === "Created" || pay.status === "Inflight") && now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
    try {
      pay = await hub.getPayment(pay.payment_hash);
    } catch {
      /* transient; keep polling */
    }
  }
  settle(p.id, n, pay);
}

function markAttempt(payoutId: number, n: number, f: { status: string; payment_hash?: string | null; error?: string | null }) {
  db.prepare(
    `UPDATE payout_attempts SET status = ?, payment_hash = COALESCE(?, payment_hash), error = COALESCE(?, error),
       ended_at = CASE WHEN ? IN ('Success','Failed') THEN ? ELSE ended_at END
     WHERE payout_id = ? AND n = ?`,
  ).run(f.status, f.payment_hash ?? null, f.error ?? null, f.status, now(), payoutId, n);
}

/** Apply a get_payment result to attempt n of a payout. */
function settle(payoutId: number, n: number, pay: Payment) {
  if (pay.status === "Success") {
    markAttempt(payoutId, n, { status: "Success", payment_hash: pay.payment_hash });
    const p = getPayout(payoutId);
    const done = now();
    const att = db.prepare("SELECT method FROM payout_attempts WHERE payout_id = ? AND n = ?").get(payoutId, n) as { method: string };
    const q = update(payoutId, {
      status: "success",
      preimage: pay.payment_preimage,
      payment_hash: pay.payment_hash,
      method: att.method,
      done_at: done,
      latency_ms: done - p.created_at,
    });
    logEvent(q.show_id, "payout_success", {
      payoutId: q.id,
      pubkey: q.pubkey,
      q: q.q,
      amount: q.amount,
      paymentHash: q.payment_hash,
      preimage: q.preimage,
      method: q.method,
      attempts: q.attempts,
      latencyMs: q.latency_ms,
      fee: pay.fee,
    });
    publish(q);
  } else if (pay.status === "Failed") {
    failed(payoutId, n, pay.payment_hash, pay.failed_error ?? "failed");
  } else {
    // still Created/Inflight after the fast poll: reconcile loop. Say so (once), so the player sees
    // a slow payment as slow rather than a spinner. Seen when the player's tab died with the TLC
    // in flight: fnn then force-closes the channel after 30 s and the TLC waits for its expiry.
    markAttempt(payoutId, n, { status: pay.status, payment_hash: pay.payment_hash });
    const p = getPayout(payoutId);
    if (p.status === "inflight" && !p.reason) publish(update(payoutId, { reason: "still in flight after 20 s; the hub keeps checking it" }));
  }
}

function failed(payoutId: number, n: number, hash: string | null, error: string) {
  markAttempt(payoutId, n, { status: "Failed", payment_hash: hash, error: error.slice(0, 500) });
  const p = getPayout(payoutId);
  logEvent(p.show_id, "payout_attempt_failed", { payoutId, pubkey: p.pubkey, q: p.q, attempt: n, error: error.slice(0, 300) });
  if (n >= config.payoutMaxAttempts) return abandon(p, `${n} attempts failed; last error: ${error.slice(0, 200)}`);
  // Next try: first a fresh invoice from the player's node, then keysend. Both wait for the channel.
  const next: Method = n === 1 ? "fresh_invoice" : "keysend";
  publish(update(payoutId, { status: "waiting", next_method: next, invoice: null }));
}

function abandon(p: PayoutRow, reason: string) {
  const q = update(p.id, { status: "abandoned", reason, done_at: now() });
  logEvent(q.show_id, "payout_abandoned", { payoutId: q.id, pubkey: q.pubkey, q: q.q, amount: q.amount, reason });
  publish(q);
}

// ---------------------------------------------------------------- reconcile

/** Attempts that outlived the fast poll, or were in flight when the server restarted. */
async function reconcile() {
  // An invoice send whose send_payment got no answer while the hub was unreachable also failed to
  // parse_invoice, so its hash was never recorded: without it the loop below skips the attempt,
  // and the Unknown attempt blocks every retry. Fill the hash in once the hub answers again.
  const noHash = db
    .prepare(
      `SELECT a.payout_id, a.n, p.invoice FROM payout_attempts a JOIN payouts p ON p.id = a.payout_id
       WHERE a.status = 'Unknown' AND a.payment_hash IS NULL AND a.method = 'invoice' AND p.status = 'inflight' AND p.invoice IS NOT NULL`,
    )
    .all() as { payout_id: number; n: number; invoice: string }[];
  for (const r of noHash) {
    if (active.has(r.payout_id)) continue;
    try {
      const { invoice } = await hub.parseInvoice(r.invoice);
      markAttempt(r.payout_id, r.n, { status: "Unknown", payment_hash: invoice.data.payment_hash });
      update(r.payout_id, { payment_hash: invoice.data.payment_hash });
    } catch {
      /* hub still unreachable; next round */
    }
  }

  const rows = db
    .prepare(
      `SELECT a.payout_id, a.n, a.payment_hash, a.started_at FROM payout_attempts a JOIN payouts p ON p.id = a.payout_id
       WHERE a.status IN ('Created','Inflight','Unknown') AND a.payment_hash IS NOT NULL AND p.status = 'inflight'`,
    )
    .all() as { payout_id: number; n: number; payment_hash: string; started_at: number }[];
  for (const r of rows) {
    if (active.has(r.payout_id)) continue;
    try {
      const pay = await hub.getPayment(r.payment_hash);
      settle(r.payout_id, r.n, pay);
    } catch (e) {
      // fnn 0.10.1: "InvalidParameter: Payment session not found: Hash256(0x…)".
      // Only trust "not found" a minute after the attempt started, so a send that is still being
      // processed is never mistaken for one that never happened.
      if (e instanceof RpcError && /session not found/i.test(e.message) && now() - r.started_at > 60_000) {
        failed(r.payout_id, r.n, r.payment_hash, "payment not found on hub (send never reached it)");
      }
    }
  }
}

/** After a restart: attempts that never got a payment hash recorded. */
async function recover() {
  const rows = db
    .prepare(
      `SELECT a.payout_id, a.n, a.method, p.invoice FROM payout_attempts a JOIN payouts p ON p.id = a.payout_id
       WHERE a.status IN ('Created','Inflight') AND a.payment_hash IS NULL`,
    )
    .all() as { payout_id: number; n: number; method: string; invoice: string | null }[];
  for (const r of rows) {
    if (r.method === "invoice" && r.invoice) {
      const { invoice } = await hub.parseInvoice(r.invoice);
      markAttempt(r.payout_id, r.n, { status: "Unknown", payment_hash: invoice.data.payment_hash, error: "server restarted mid-send" });
      update(r.payout_id, { status: "inflight", payment_hash: invoice.data.payment_hash });
    } else {
      markAttempt(r.payout_id, r.n, { status: "Unknown", error: "server restarted mid-keysend" });
      const p = update(r.payout_id, { status: "unknown", reason: "server restarted during a keysend; check manually" });
      logEvent(p.show_id, "payout_unknown", { payoutId: p.id, pubkey: p.pubkey, q: p.q });
    }
  }
}

export async function startPayouts() {
  await recover();
  // A throw in a timer would take the server down mid-show: log it and try again next round.
  setInterval(() => {
    try {
      void Promise.resolve(tick()).catch((e) => console.error("payout tick", e));
    } catch (e) {
      console.error("payout tick", e);
    }
  }, 250).unref();
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await reconcile();
    } catch (e) {
      console.error("reconcile", e);
    } finally {
      busy = false;
    }
  }, 5000).unref();
}

export function payoutsFor(showId: string) {
  return db.prepare("SELECT * FROM payouts WHERE show_id = ? ORDER BY q, id").all(showId) as unknown as PayoutRow[];
}
