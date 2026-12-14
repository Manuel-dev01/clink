// "Cheers the room": a player who was just paid raises a glass on the big screen.
// Social only: nothing here reads or writes payments beyond checking that the player was paid.
//   client → server: cheer {q}
//   server → watchers of the show: cheer {name, k, q}
import { db } from "./db.ts";
import { notify } from "./notify.ts";
import { person } from "./roster.ts";

export class CheerError extends Error {}

/** One cheer per player per question, and at most `perSecond` cheers per show in any second. */
export class CheerLimiter {
  private used = new Map<string, number>(); // `${showId}:${q}:${pubkey}` -> time
  private recent = new Map<string, number[]>(); // showId -> times in the last second

  constructor(private perSecond = 4, private keepMs = 6 * 3600_000) {}

  /** "ok" (and counts it), "again" (already cheered this question) or "busy" (show-wide cap). */
  take(showId: string, q: number, pubkey: string, t = Date.now()): "ok" | "again" | "busy" {
    const key = `${showId}:${q}:${pubkey}`;
    if (this.used.has(key)) return "again";
    const win = (this.recent.get(showId) ?? []).filter((x) => t - x < 1000);
    if (win.length >= this.perSecond) {
      this.recent.set(showId, win);
      return "busy";
    }
    win.push(t);
    this.recent.set(showId, win);
    this.used.set(key, t);
    if (this.used.size > 5000) for (const [k, at] of this.used) if (t - at > this.keepMs) this.used.delete(k);
    return "ok";
  }
}

const limiter = new CheerLimiter();

/** Validate and broadcast a cheer. Throws CheerError with a short reason when it's refused. */
export function cheer(showId: string, pubkey: string, q: number, lim = limiter) {
  if (!Number.isInteger(q) || q < 0) throw new CheerError("bad question");
  const p = db
    .prepare(
      `SELECT pl.name FROM show_players sp JOIN players pl ON pl.pubkey = sp.pubkey
       WHERE sp.show_id = ? AND sp.pubkey = ?`,
    )
    .get(showId, pubkey) as { name: string } | undefined;
  if (!p) throw new CheerError("not in this show");
  const paid = db.prepare("SELECT 1 FROM payouts WHERE show_id = ? AND q = ? AND pubkey = ? AND status = 'success'").get(showId, q, pubkey);
  if (!paid) throw new CheerError("cheers are for paid winners");
  const r = lim.take(showId, q, pubkey);
  if (r === "again") throw new CheerError("already cheered this round");
  if (r === "busy") throw new CheerError("the room is busy cheering, try again");
  const msg = { t: "cheer", q, ...person(p.name, pubkey) };
  notify.show(showId, msg);
  return msg;
}
