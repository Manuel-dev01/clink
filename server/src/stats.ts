// Show metrics, computed from the database (never estimated).
import { db } from "./db.ts";

export function pct(xs: number[], p: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

export function deviceOf(ua: string | null): string {
  if (!ua) return "unknown";
  if (/HeadlessChrome|ClinkBot|GbamBot/i.test(ua)) return "bot";
  if (/iPhone|iPad/i.test(ua)) return "iOS";
  if (/Android/i.test(ua)) return "Android";
  if (/Windows|Macintosh|Linux|CrOS/i.test(ua)) return "desktop";
  return "other";
}

export function showStats(showId: string) {
  const players = db
    .prepare(
      `SELECT p.pubkey, p.stage, p.first_seen, p.ready_at, p.user_agent, p.cashed_out_at, sp.joined_at
       FROM show_players sp JOIN players p ON p.pubkey = sp.pubkey WHERE sp.show_id = ?`,
    )
    .all(showId) as { pubkey: string; stage: string; first_seen: number; ready_at: number | null; user_agent: string | null; cashed_out_at: number | null; joined_at: number }[];

  // ready_at / cashed_out_at are the player's latest, shared across shows: count them for this show
  // only up to its end (cash-outs up to 2 h after), so a finished show's numbers don't change later.
  const end = (db.prepare("SELECT ended_at FROM shows WHERE id = ?").get(showId) as { ended_at: number | null } | undefined)?.ended_at ?? Infinity;
  for (const p of players) {
    if (p.ready_at && p.ready_at > end) p.ready_at = null;
    if (p.cashed_out_at && p.cashed_out_at > end + 2 * 3600_000) p.cashed_out_at = null;
  }
  const stages: Record<string, number> = {};
  const devices: Record<string, number> = {};
  const toReady: number[] = [];
  for (const p of players) {
    stages[p.stage] = (stages[p.stage] ?? 0) + 1;
    const d = deviceOf(p.user_agent);
    devices[d] = (devices[d] ?? 0) + 1;
    // Only first-time players onboarded for this show: returning players were ready before they joined.
    if (p.ready_at && p.ready_at >= p.joined_at) toReady.push(p.ready_at - p.joined_at);
  }
  const everReady = players.filter((p) => p.ready_at).length;
  // Came back: not a bot, and answered in an earlier show. Counts browser wallets, not people.
  const before = db.prepare(
    `SELECT 1 FROM show_players sp JOIN answers a ON a.show_id = sp.show_id AND a.pubkey = sp.pubkey
     WHERE sp.pubkey = ? AND sp.show_id != ? AND sp.joined_at < ? LIMIT 1`,
  );
  const returning = players.filter((p) => deviceOf(p.user_agent) !== "bot" && before.get(p.pubkey, showId, p.joined_at)).length;

  const payouts = db.prepare("SELECT status, latency_ms, attempts, method FROM payouts WHERE show_id = ?").all(showId) as {
    status: string;
    latency_ms: number | null;
    attempts: number;
    method: string | null;
  }[];
  const byStatus: Record<string, number> = {};
  for (const p of payouts) byStatus[p.status] = (byStatus[p.status] ?? 0) + 1;
  const lat = payouts.filter((p) => p.status === "success" && p.latency_ms != null).map((p) => p.latency_ms!);
  const answers = (db.prepare("SELECT COUNT(*) n, SUM(correct) c FROM answers WHERE show_id = ?").get(showId) as { n: number; c: number | null });

  return {
    joins: players.length,
    reachedReady: everReady,
    readyShare: players.length ? everReady / players.length : null,
    timeToReadyMs: { n: toReady.length, p50: pct(toReady, 50), p95: pct(toReady, 95) },
    stages,
    devices,
    answers: answers.n,
    correct: answers.c ?? 0,
    payouts: {
      total: payouts.length,
      byStatus,
      successRate: payouts.length ? (byStatus.success ?? 0) / payouts.length : null,
      retried: payouts.filter((p) => p.attempts > 1).length,
      keysend: payouts.filter((p) => p.method === "keysend").length,
      latencyMs: { n: lat.length, p50: pct(lat, 50), p95: pct(lat, 95), max: lat.length ? Math.max(...lat) : null },
    },
    returning,
    cashedOut: players.filter((p) => p.cashed_out_at && p.cashed_out_at >= p.joined_at).length,
  };
}
