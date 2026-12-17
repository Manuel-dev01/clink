// Sponsor escrow: the sponsor locks the prize pool in hold invoices before the show.
//
//   create show → one hold invoice per question ("tranche"), created by the HUB with a payment hash
//                 whose preimage only this server knows (new_invoice with payment_hash, no preimage)
//   sponsor pays each invoice → its TLC is held by the hub: invoice Received = "held" = pool locked
//   show ends  → tranches whose question paid out are settled (settle_invoice reveals the preimage),
//                the rest are cancelled (cancel_invoice fails the held TLC: the sponsor gets it back)
//
// Statuses (escrow_tranches.status), mirrored from the hub's get_invoice:
//   creating  row written, new_invoice not confirmed yet
//   open      invoice exists, not paid               (hub: Open)
//   held      sponsor's payment is held by the hub   (hub: Received)
//   settled   preimage released, sponsor paid        (hub: Paid)
//   cancelled refunded / never paid                  (hub: Cancelled)
//   expired   never paid before the invoice expired  (hub: Expired)
//
// Every step is driven from the DB by one loop, so a restart picks up where it left off: rows still
// `creating` are re-created (or found), and decisions taken at show end are re-applied until the
// hub reports the final status. settle/cancel are safe to repeat.
//
// Who pays: in the demo we run the sponsor's node, so the server pays from it (SPONSOR_AUTOPAY,
// `sponsorPay` below). That path is optional and separate: a third-party sponsor fetches the invoices
// from GET /api/shows/:id/escrow and pays them from their own node (scripts/sponsor-pay.ts).
import { randomBytes } from "node:crypto";
import { ccc } from "@ckb-ccc/core";
import { config } from "./config.ts";
import { db, now, tx } from "./db.ts";
import { logEvent } from "./events.ts";
import { hub, RpcError, sponsorNode, toHex, type InvoiceStatus } from "./hub.ts";

export type TrancheStatus = "creating" | "open" | "held" | "settled" | "cancelled" | "expired";

export interface TrancheRow {
  id: number;
  show_id: string;
  n: number;
  amount: number;
  payment_hash: string;
  preimage: string;
  invoice: string | null;
  description: string;
  status: TrancheStatus;
  decision: "settle" | "cancel" | null;
  reason: string | null;
  error: string | null;
  sponsor_sent_at: number | null;
  sponsor_status: string | null;
  created_at: number;
  held_at: number | null;
  decided_at: number | null;
  settled_at: number | null;
  cancelled_at: number | null;
}

const FINAL: TrancheStatus[] = ["settled", "cancelled", "expired"];
const PAYOUT_PENDING = ["waiting", "queued", "awaiting_invoice", "inflight"];
/** After the show ends, wait at most this long for pending payouts before deciding. */
const DECIDE_GRACE_MS = 5 * 60_000;
const SPONSOR_RETRY_MS = 30_000;

/** fnn's default hash_algorithm is ckb_hash: blake2b-256 with CKB's personalization. */
export const hashPreimage = (preimage: string) => ccc.hashCkb(ccc.bytesFrom(preimage));

export function trancheAmount(prizeShannons: number, maxPlayers: number) {
  if (config.escrowTrancheShannons > 0) return config.escrowTrancheShannons;
  return prizeShannons * Math.max(1, Math.min(maxPlayers, config.escrowCoverWinners));
}

const getRow = (id: number) => db.prepare("SELECT * FROM escrow_tranches WHERE id = ?").get(id) as unknown as TrancheRow;
export const tranchesFor = (showId: string) =>
  db.prepare("SELECT * FROM escrow_tranches WHERE show_id = ? ORDER BY n").all(showId) as unknown as TrancheRow[];

function update(id: number, f: Partial<TrancheRow>) {
  const cols = Object.keys(f);
  db.prepare(`UPDATE escrow_tranches SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`).run(
    ...(Object.values(f) as (string | number | null)[]),
    id,
  );
  return getRow(id);
}

let onChange: (showId: string) => void = () => {};
/** main.ts hooks this up to broadcast the show's public state (avoids an import cycle with show.ts). */
export function onEscrowChange(fn: (showId: string) => void) {
  onChange = fn;
}

// ---------------------------------------------------------------- create

/** Write one tranche per question for a new show, then create the hold invoices on the hub. */
export async function setupEscrow(show: { id: string; commitment: string; prize_shannons: number; max_players: number }, questions: number) {
  if (!config.escrow) return [];
  const amount = trancheAmount(show.prize_shannons, show.max_players);
  const ins = db.prepare(
    `INSERT INTO escrow_tranches (show_id, n, amount, payment_hash, preimage, description, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'creating', ?) ON CONFLICT (show_id, n) DO NOTHING`,
  );
  tx(() => {
    for (let n = 0; n < questions; n++) {
      const preimage = ccc.hexFrom(randomBytes(32));
      // The description binds the tranche to this show's answer-key commitment H.
      const desc = `Clink! ${show.id} prize escrow Q${n + 1}/${questions} H=${show.commitment}`;
      ins.run(show.id, n, amount, hashPreimage(preimage), preimage, desc, now());
    }
  });
  await Promise.all(tranchesFor(show.id).filter((t) => t.status === "creating").map(createInvoice));
  const rows = tranchesFor(show.id);
  logEvent(show.id, "escrow_opened", {
    tranches: rows.length,
    amountEach: amount,
    total: rows.reduce((a, r) => a + r.amount, 0),
    hashAlgorithm: "ckb_hash",
    invoices: rows.map((r) => ({ n: r.n, paymentHash: r.payment_hash, invoice: r.invoice })),
  });
  onChange(show.id);
  kick();
  return rows;
}

async function createInvoice(t: TrancheRow) {
  try {
    const r = await hub.newInvoice({
      amount: toHex(t.amount),
      currency: "Fibt",
      description: t.description,
      payment_hash: t.payment_hash, // hash only, no preimage: a hold invoice
      hash_algorithm: "ckb_hash",
      expiry: toHex(config.escrowInvoiceExpirySecs),
    });
    update(t.id, { invoice: r.invoice_address, status: "open", error: null });
  } catch (e) {
    // Maybe it was created before a crash / lost response: look it up by hash.
    try {
      const g = await hub.getInvoice(t.payment_hash);
      update(t.id, { invoice: g.invoice_address, status: "open", error: null });
    } catch {
      update(t.id, { error: `new_invoice: ${(e as Error).message}`.slice(0, 300) });
    }
  }
}

// ---------------------------------------------------------------- views

export function escrowSummary(showId: string) {
  const rows = db.prepare("SELECT status, amount FROM escrow_tranches WHERE show_id = ?").all(showId) as { status: TrancheStatus; amount: number }[];
  const sum = (s: TrancheStatus[]) => rows.filter((r) => s.includes(r.status)).reduce((a, r) => a + r.amount, 0);
  return {
    tranches: rows.length,
    total: rows.reduce((a, r) => a + r.amount, 0),
    /** Paid by the sponsor and held by the hub right now. */
    held: sum(["held"]),
    settled: sum(["settled"]),
    refunded: sum(["cancelled"]),
    heldCount: rows.filter((r) => r.status === "held").length,
    /** Every tranche is held (or already settled): the whole pool is locked. */
    locked: rows.length > 0 && rows.every((r) => r.status === "held" || r.status === "settled"),
  };
}

/** Proof-page rows. The preimage is only shown once the tranche is settled. */
export function escrowProof(showId: string) {
  return tranchesFor(showId).map((t) => ({
    n: t.n,
    amount: t.amount,
    paymentHash: t.payment_hash,
    invoice: t.invoice,
    description: t.description,
    status: t.status,
    decision: t.decision,
    reason: t.reason,
    createdAt: t.created_at,
    heldAt: t.held_at,
    settledAt: t.settled_at,
    cancelledAt: t.cancelled_at,
    preimage: t.status === "settled" ? t.preimage : null,
  }));
}

/** What a third-party sponsor needs to pay: the open invoices. */
export function escrowInvoices(showId: string) {
  return tranchesFor(showId).map((t) => ({ n: t.n, amount: t.amount, paymentHash: t.payment_hash, invoice: t.invoice, status: t.status }));
}

// ---------------------------------------------------------------- follow the hub

const MAP: Record<InvoiceStatus, TrancheStatus> = { Open: "open", Received: "held", Paid: "settled", Cancelled: "cancelled", Expired: "expired" };

async function refresh(t: TrancheRow): Promise<TrancheRow> {
  let st: InvoiceStatus;
  try {
    st = (await hub.getInvoice(t.payment_hash)).status;
  } catch (e) {
    return update(t.id, { error: `get_invoice: ${(e as Error).message}`.slice(0, 300) });
  }
  const next = MAP[st];
  if (!next || next === t.status) return t;
  const at = now();
  const f: Partial<TrancheRow> = { status: next, error: null };
  if (next === "held") f.held_at = t.held_at ?? at;
  if (next === "settled") f.settled_at = t.settled_at ?? at;
  if (next === "cancelled" || next === "expired") f.cancelled_at = t.cancelled_at ?? at;
  const r = update(t.id, f);
  const data: Record<string, unknown> = { n: r.n, amount: r.amount, paymentHash: r.payment_hash, from: t.status };
  if (next === "held") data.msFromSponsorSend = r.sponsor_sent_at ? at - r.sponsor_sent_at : null;
  if (next === "settled") data.preimage = r.preimage; // public from now on: anyone can check hash(preimage)
  if (r.decided_at && (next === "settled" || next === "cancelled")) data.msFromDecision = at - r.decided_at;
  logEvent(r.show_id, `escrow_${next}`, data);
  onChange(r.show_id);
  return r;
}

// ---------------------------------------------------------------- end of show

/** Decide each tranche of an ended show: settle the questions that paid out, cancel the rest. */
export function decide(showId: string, endedAt: number) {
  const rows = tranchesFor(showId).filter((t) => !t.decision && !FINAL.includes(t.status));
  if (!rows.length) return;
  const payouts = db.prepare("SELECT q, status FROM payouts WHERE show_id = ?").all(showId) as { q: number; status: string }[];
  const pending = payouts.some((p) => PAYOUT_PENDING.includes(p.status));
  // Wait for payouts still in flight (normally < 1 s), but not forever: a winner whose channel never
  // opened stays "waiting", and the hub still owes them the prize.
  if (pending && now() - endedAt < DECIDE_GRACE_MS) return;

  const revealed = new Set(
    (db.prepare("SELECT json_extract(data, '$.q') AS q FROM events WHERE show_id = ? AND type = 'reveal'").all(showId) as { q: number }[]).map((r) => r.q),
  );
  const decided: Record<string, unknown>[] = [];
  tx(() => {
    for (const t of rows) {
      const qp = payouts.filter((p) => p.q === t.n);
      // Used = at least one prize for this question went out (or may have: unknown / still pending).
      const used = qp.filter((p) => p.status === "success" || p.status === "unknown" || PAYOUT_PENDING.includes(p.status)).length;
      let decision: "settle" | "cancel";
      let reason: string;
      if (t.status !== "held") {
        decision = "cancel";
        reason = "never paid by the sponsor";
      } else if (used > 0) {
        decision = "settle";
        reason = `Q${t.n + 1} paid ${used} winner${used === 1 ? "" : "s"}`;
      } else {
        decision = "cancel";
        reason = qp.length ? `Q${t.n + 1}: no prize delivered` : revealed.has(t.n) ? `Q${t.n + 1}: nobody right` : `Q${t.n + 1} not played`;
      }
      db.prepare("UPDATE escrow_tranches SET decision = ?, reason = ?, decided_at = ? WHERE id = ?").run(decision, reason, now(), t.id);
      decided.push({ n: t.n, decision, reason, amount: t.amount });
    }
  });
  logEvent(showId, "escrow_decided", { tranches: decided });
}

async function apply(t: TrancheRow) {
  try {
    if (t.decision === "settle" && t.status === "held") {
      await hub.settleInvoice(t.payment_hash, t.preimage);
    } else if (t.decision === "cancel" && (t.status === "open" || t.status === "held")) {
      await hub.cancelInvoice(t.payment_hash);
    } else if (t.decision === "cancel" && t.status === "creating") {
      // The invoice never reached the hub (or we cannot tell): make sure it can't be paid later.
      try {
        await hub.getInvoice(t.payment_hash);
        update(t.id, { status: "open" });
        return;
      } catch {
        const r = update(t.id, { status: "cancelled", cancelled_at: now() });
        logEvent(r.show_id, "escrow_cancelled", { n: r.n, amount: r.amount, paymentHash: r.payment_hash, from: "creating" });
        onChange(r.show_id);
        return;
      }
    } else if (t.decision === "settle" && t.status === "open") {
      // Cannot happen (decided only on held), kept for safety: nothing to settle.
      return;
    }
  } catch (e) {
    update(t.id, { error: `${t.decision}: ${(e as Error).message}`.slice(0, 300) });
  }
  // settle_invoice returns before the TLC is removed; the hub shows Paid once the sponsor's side
  // has acknowledged it. Poll briefly so the proof page and the event log get the real time.
  const until = now() + 5000;
  let r = await refresh(getRow(t.id));
  while (!FINAL.includes(r.status) && now() < until) {
    await new Promise((res) => setTimeout(res, 50));
    r = await refresh(r);
  }
}

// ---------------------------------------------------------------- demo sponsor (optional)

/** Pay one tranche from the sponsor node we run. A real sponsor does this from their own node. */
async function sponsorPay(t: TrancheRow) {
  if (!t.invoice) return;
  update(t.id, { sponsor_sent_at: now(), sponsor_status: "Created" });
  try {
    const p = await sponsorNode.sendPayment(t.invoice);
    update(t.id, { sponsor_status: p.status });
    logEvent(t.show_id, "escrow_sponsor_paying", { n: t.n, amount: t.amount, paymentHash: t.payment_hash, status: p.status });
  } catch (e) {
    // RpcError: the node refused (e.g. no route / not enough balance). Transport: unreachable.
    // Either way nothing is held; paying the same invoice again later is safe (the hub accepts it once).
    const status = e instanceof RpcError ? "Failed" : "Unreachable";
    update(t.id, { sponsor_status: status, error: `sponsor send_payment: ${(e as Error).message}`.slice(0, 300) });
  }
  // Catch the held state quickly so the lobby badge appears at once (and to time it).
  const until = now() + 10_000;
  let r = getRow(t.id);
  while (r.status === "open" && now() < until && r.sponsor_status !== "Failed" && r.sponsor_status !== "Unreachable") {
    await new Promise((res) => setTimeout(res, 100));
    r = await refresh(r);
  }
}

async function sponsorReconcile(t: TrancheRow) {
  try {
    const p = await sponsorNode.getPayment(t.payment_hash);
    if (p.status !== t.sponsor_status) update(t.id, { sponsor_status: p.status });
  } catch (e) {
    if (e instanceof RpcError && /not found/i.test(e.message) && now() - (t.sponsor_sent_at ?? 0) > 60_000) update(t.id, { sponsor_status: "Failed" });
  }
}

// ---------------------------------------------------------------- loop

let busy = false;
let again = false;

async function loop() {
  if (busy) {
    again = true;
    return;
  }
  busy = true;
  try {
    do {
      again = false;
      // 1. tranches of ended shows that have no decision yet
      const ended = db
        .prepare(
          `SELECT DISTINCT s.id, s.ended_at FROM shows s JOIN escrow_tranches t ON t.show_id = s.id
           WHERE s.status IN ('ended','settled') AND t.decision IS NULL AND t.status NOT IN ('settled','cancelled','expired')`,
        )
        .all() as { id: string; ended_at: number }[];
      for (const s of ended) decide(s.id, s.ended_at ?? now());

      const live = db
        .prepare("SELECT * FROM escrow_tranches WHERE status NOT IN ('settled','cancelled','expired') ORDER BY show_id, n")
        .all() as unknown as TrancheRow[];
      const work: Promise<unknown>[] = [];
      for (const t of live) {
        if (t.decision) {
          work.push(apply(t));
          continue;
        }
        if (t.status === "creating") {
          work.push(createInvoice(t));
          continue;
        }
        work.push(
          refresh(t).then(async (r) => {
            if (!config.sponsorAutopay || r.status !== "open") return;
            const retry = r.sponsor_status === "Failed" || r.sponsor_status === "Unreachable";
            if (!r.sponsor_sent_at || (retry && now() - r.sponsor_sent_at > SPONSOR_RETRY_MS)) await sponsorPay(r);
          }),
        );
      }
      // demo path: keep the sponsor's view of its payments up to date (evidence only)
      if (config.sponsorAutopay) {
        const sp = db
          .prepare("SELECT * FROM escrow_tranches WHERE sponsor_sent_at IS NOT NULL AND (sponsor_status IS NULL OR sponsor_status IN ('Created','Inflight'))")
          .all() as unknown as TrancheRow[];
        for (const t of sp) work.push(sponsorReconcile(t));
      }
      await Promise.allSettled(work);
    } while (again);
  } finally {
    busy = false;
  }
}

/** Run the loop now (after a show is created or ended) instead of waiting for the next tick. */
export function kick() {
  loop().catch((e) => console.error("escrow loop", e));
}

export function startEscrow() {
  if (!config.escrow) return;
  kick();
  setInterval(kick, 3000).unref();
}
