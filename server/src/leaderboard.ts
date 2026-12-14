// The leaderboard: one ranking for the end-of-show board (GET /api/shows/:id/leaderboard), the
// between-rounds board on the big screen and each player's own rank.
//
// Score = CKB won (successful payouts only). Ties: more right answers first, then the faster total
// answer time over the right answers (time from the question opening to the server receiving the
// answer). Players with no right answer yet are not ranked.
//
// Pushed over the WebSocket after each reveal and, throttled, as payouts land:
//   leaderboard {showId, afterQ, top[{rank,name,k,won,correct,avgMs}], ranked, paid{amount,count}}  → every watcher
//   my_rank     {showId, afterQ, rank, prevRank, won, correct, streak, ranked}                     → each ranked player
import { db } from "./db.ts";
import { bus } from "./events.ts";
import { notify, type Sink } from "./notify.ts";
import { coinKey, sanitizeName } from "./roster.ts";

export const TOP_N = 5;
const ALL = 1_000_000_000; // "every question"

export interface Standing {
  pubkey: string;
  name: string;
  correct: number;
  won: number; // shannons
  speed: number; // ms, summed over right answers
  rank: number | null;
}

/** Every player who answered a graded question up to `maxQ`, best first. */
export function standings(showId: string, maxQ = ALL): Standing[] {
  const rows = db
    .prepare(
      `WITH starts AS (
         SELECT CAST(json_extract(data, '$.q') AS INTEGER) AS q, MIN(ts) AS ts FROM events
         WHERE show_id = ? AND type = 'question_started' GROUP BY 1
       ),
       won AS (
         SELECT pubkey, SUM(amount) AS won FROM payouts WHERE show_id = ? AND status = 'success' AND q <= ? GROUP BY pubkey
       )
       SELECT a.pubkey, p.name, SUM(a.correct) AS correct, COALESCE(MAX(w.won), 0) AS won,
              COALESCE(SUM(CASE WHEN a.correct = 1 THEN a.received_at - st.ts ELSE 0 END), 0) AS speed
       FROM answers a
       JOIN players p ON p.pubkey = a.pubkey
       LEFT JOIN starts st ON st.q = a.q
       LEFT JOIN won w ON w.pubkey = a.pubkey
       WHERE a.show_id = ? AND a.q <= ? AND a.correct IS NOT NULL
       GROUP BY a.pubkey
       ORDER BY won DESC, correct DESC, speed ASC, a.pubkey ASC`,
    )
    .all(showId, showId, maxQ, showId, maxQ) as { pubkey: string; name: string; correct: number; won: number; speed: number }[];
  let n = 0;
  return rows.map((r) => ({ ...r, correct: Number(r.correct), won: Number(r.won), speed: Number(r.speed), rank: r.correct > 0 ? ++n : null }));
}

/** Right answers in a row ending at question `maxQ`, per player. */
export function streaks(showId: string, maxQ: number): Map<string, number> {
  const rows = db.prepare("SELECT pubkey, q FROM answers WHERE show_id = ? AND q <= ? AND correct = 1").all(showId, maxQ) as { pubkey: string; q: number }[];
  const right = new Map<string, Set<number>>();
  for (const r of rows) {
    let s = right.get(r.pubkey);
    if (!s) right.set(r.pubkey, (s = new Set()));
    s.add(r.q);
  }
  const out = new Map<string, number>();
  for (const [pk, s] of right) {
    let n = 0;
    while (s.has(maxQ - n)) n++;
    out.set(pk, n);
  }
  return out;
}

/** The last question whose answers have been graded, or -1. */
export function lastRevealed(showId: string): number {
  const s = db.prepare("SELECT phase, current_q FROM shows WHERE id = ?").get(showId) as { phase: string; current_q: number } | undefined;
  if (!s || s.current_q < 0) return -1;
  return s.phase === "reveal" || s.phase === "ended" ? s.current_q : s.current_q - 1;
}

export function boardMsg(showId: string, maxQ: number, list = standings(showId, maxQ)) {
  const paid = db.prepare("SELECT COALESCE(SUM(amount), 0) amount, COUNT(*) count FROM payouts WHERE show_id = ? AND status = 'success'").get(showId) as {
    amount: number;
    count: number;
  };
  const ranked = list.filter((x) => x.rank != null);
  return {
    t: "leaderboard",
    showId,
    afterQ: maxQ,
    top: ranked.slice(0, TOP_N).map((x) => ({
      rank: x.rank,
      name: sanitizeName(x.name),
      k: coinKey(x.pubkey),
      won: x.won,
      correct: x.correct,
      avgMs: x.correct > 0 ? Math.round(x.speed / x.correct) : null,
    })),
    ranked: ranked.length,
    paid: { amount: Number(paid.amount), count: Number(paid.count) },
  };
}

function rankMsgs(showId: string, maxQ: number, list: Standing[]) {
  const before = maxQ > 0 ? new Map(standings(showId, maxQ - 1).map((x) => [x.pubkey, x.rank])) : null;
  const row = streaks(showId, maxQ);
  const ranked = list.filter((x) => x.rank != null).length;
  return list.map((x) => ({
    pubkey: x.pubkey,
    msg: {
      t: "my_rank",
      showId,
      afterQ: maxQ,
      rank: x.rank,
      prevRank: before?.get(x.pubkey) ?? null,
      won: x.won,
      correct: x.correct,
      streak: row.get(x.pubkey) ?? 0,
      ranked,
    },
  }));
}

/** Broadcast the board and send every ranked player their own rank. */
export function pushLeaderboard(showId: string) {
  const m = lastRevealed(showId);
  if (m < 0) return;
  const list = standings(showId, m);
  notify.show(showId, boardMsg(showId, m, list));
  for (const r of rankMsgs(showId, m, list)) notify.player(r.pubkey, r.msg);
}

/** The current board (and this player's rank) for one socket that just said hello or started watching. */
export function sendLeaderboard(sink: Sink, showId: string, pubkey?: string) {
  const m = lastRevealed(showId);
  if (m < 0) return;
  const list = standings(showId, m);
  sink.send(boardMsg(showId, m, list));
  if (pubkey && list.some((x) => x.pubkey === pubkey)) {
    const mine = rankMsgs(showId, m, list).find((r) => r.pubkey === pubkey);
    if (mine) sink.send(mine.msg);
  }
}

// Payouts land in bursts (dozens within a second): recompute at most about once a second per show.
const THROTTLE_MS = 800;
const pending = new Map<string, NodeJS.Timeout>();
export function schedulePush(showId: string) {
  if (pending.has(showId)) return;
  pending.set(
    showId,
    setTimeout(() => {
      pending.delete(showId);
      try {
        pushLeaderboard(showId);
      } catch {
        /* the board is cosmetic; never let it disturb payouts */
      }
    }, THROTTLE_MS).unref(),
  );
}

bus.on("event", (ev: { showId: string | null; type: string }) => {
  if (ev.showId && ev.type === "payout_success") schedulePush(ev.showId);
});
