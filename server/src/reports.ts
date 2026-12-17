// Host reports: the rows behind the host console's CSV downloads and show report
// (GET /api/host/shows/:id/report, host token only). Joins what the public proof leaves out on
// purpose (display names, per-player totals, payout times). No secrets: no invoices, no preimages
// beyond what the proof page already shows, no addresses or user agents
// (only the kind of device, where our own test players are "bot").
import { db } from "./db.ts";
import { deviceOf } from "./stats.ts";

export interface ReportPayout {
  id: number;
  q: number;
  pubkey: string;
  name: string | null;
  amount: number; // shannons
  status: string;
  attempts: number;
  method: string | null;
  latencyMs: number | null;
  reason: string | null;
  paymentHash: string | null;
  createdAt: number; // = the reveal
  /** Last change we know of: done, or the latest attempt start/end, else created. */
  updatedAt: number;
}

export interface ReportPlayer {
  pubkey: string;
  name: string;
  /** Same rule as showStats: "bot", "iOS", "Android", "desktop", … */
  device: string;
  joinedAt: number;
  /** Onboarding stage now (players are shared across shows, so this is the current stage). */
  stage: string;
  readyAt: number | null;
  /** Same rule as showStats: only players who became ready after joining this show. */
  timeToReadyMs: number | null;
  answers: number;
  correct: number;
  won: number; // shannons, successful payouts in this show
  /** Same rule as showStats' cashedOut: a cash-out after joining this show. */
  cashedOutAt: number | null;
}

export function hostReport(showId: string): { payouts: ReportPayout[]; players: ReportPlayer[] } {
  const payouts = (
    db
      .prepare(
        `SELECT po.id, po.q, po.pubkey, p.name, po.amount, po.status, po.attempts, po.method, po.latency_ms, po.reason, po.payment_hash,
                po.created_at, po.done_at,
                (SELECT MAX(MAX(a.started_at, COALESCE(a.ended_at, 0))) FROM payout_attempts a WHERE a.payout_id = po.id) AS last_attempt_at
         FROM payouts po LEFT JOIN players p ON p.pubkey = po.pubkey
         WHERE po.show_id = ? ORDER BY po.q, po.id`,
      )
      .all(showId) as {
      id: number;
      q: number;
      pubkey: string;
      name: string | null;
      amount: number;
      status: string;
      attempts: number;
      method: string | null;
      latency_ms: number | null;
      reason: string | null;
      payment_hash: string | null;
      created_at: number;
      done_at: number | null;
      last_attempt_at: number | null;
    }[]
  ).map((r) => ({
    id: r.id,
    q: r.q,
    pubkey: r.pubkey,
    name: r.name,
    amount: r.amount,
    status: r.status,
    attempts: r.attempts,
    method: r.method,
    latencyMs: r.latency_ms,
    reason: r.reason,
    paymentHash: r.payment_hash,
    createdAt: r.created_at,
    updatedAt: Math.max(r.created_at, r.done_at ?? 0, r.last_attempt_at ?? 0),
  }));

  const end = (db.prepare("SELECT ended_at FROM shows WHERE id = ?").get(showId) as { ended_at: number | null } | undefined)?.ended_at ?? Infinity;
  const players = (
    db
      .prepare(
        `SELECT p.pubkey, p.name, p.user_agent, p.stage, p.ready_at, p.cashed_out_at, sp.joined_at,
                (SELECT COUNT(*) FROM answers a WHERE a.show_id = sp.show_id AND a.pubkey = sp.pubkey) AS answers,
                (SELECT COALESCE(SUM(a.correct), 0) FROM answers a WHERE a.show_id = sp.show_id AND a.pubkey = sp.pubkey) AS correct,
                (SELECT COALESCE(SUM(po.amount), 0) FROM payouts po WHERE po.show_id = sp.show_id AND po.pubkey = sp.pubkey AND po.status = 'success') AS won
         FROM show_players sp JOIN players p ON p.pubkey = sp.pubkey
         WHERE sp.show_id = ? ORDER BY sp.joined_at, p.pubkey`,
      )
      .all(showId) as {
      pubkey: string;
      name: string;
      user_agent: string | null;
      stage: string;
      ready_at: number | null;
      cashed_out_at: number | null;
      joined_at: number;
      answers: number;
      correct: number;
      won: number;
    }[]
  ).map((r) => {
    // Latest values are shared across shows: only this show's (see showStats).
    if (r.ready_at && r.ready_at > end) r.ready_at = null;
    if (r.cashed_out_at && r.cashed_out_at > end + 2 * 3600_000) r.cashed_out_at = null;
    return r;
  }).map((r) => ({
    pubkey: r.pubkey,
    name: r.name,
    device: deviceOf(r.user_agent),
    joinedAt: r.joined_at,
    stage: r.stage,
    readyAt: r.ready_at,
    timeToReadyMs: r.ready_at && r.ready_at >= r.joined_at ? r.ready_at - r.joined_at : null,
    answers: r.answers,
    correct: r.correct,
    won: r.won,
    cashedOutAt: r.cashed_out_at && r.cashed_out_at >= r.joined_at ? r.cashed_out_at : null,
  }));

  return { payouts, players };
}
