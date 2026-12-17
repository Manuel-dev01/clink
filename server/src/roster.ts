// Who's in the room: display names for the coins on phones and the big screen.
// Public data is the name the player typed plus a short coin key `k` for the coin colour. `k` is an
// HMAC of the pubkey under a server secret, so the key itself can't be matched to the pubkeys on the
// proof page. Names can still be linked to payouts there (join times, a unique prize total on the
// leaderboard): display names are public, so players should pick one they're happy to show.
import { createHmac } from "node:crypto";
import { config } from "./config.ts";
import { db } from "./db.ts";

export const NAME_MAX = 24;
/** Most recent joiners sent with the lobby state. Small: the state message goes to every watcher. */
export const ROSTER_CAP = 60;

export interface Person {
  name: string;
  k: string;
}

// C0/C1 controls, and the bidi / invisible formatting characters that can flip or hide text on the
// screen (ZWJ U+200D stays: emoji sequences need it).
const STRIP = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;

/** Trim, strip control characters, collapse whitespace, cap at 24 characters (code points). */
export function sanitizeName(raw: unknown, fallback = "player"): string {
  const s = String(raw ?? "")
    .replace(/[\t\n\r\v\f\u2028\u2029]/g, " ")
    .replace(STRIP, "")
    .replace(/\s+/g, " ")
    .trim();
  const capped = Array.from(s).slice(0, NAME_MAX).join("").trim();
  return capped || fallback;
}

/** Stable, non-identifying coin key for a player (8 hex chars). */
export function coinKey(pubkey: string): string {
  return createHmac("sha256", `clink-coin:${config.hostToken}`).update(pubkey.replace(/^0x/, "").toLowerCase()).digest("hex").slice(0, 8);
}

export const person = (name: string, pubkey: string): Person => ({ name: sanitizeName(name), k: coinKey(pubkey) });

/** The show's most recent joiners (newest first, capped) and the total count. */
export function roster(showId: string, cap = ROSTER_CAP): { total: number; people: Person[] } {
  const total = (db.prepare("SELECT COUNT(*) n FROM show_players WHERE show_id = ?").get(showId) as { n: number }).n;
  const rows = db
    .prepare(
      `SELECT p.name, p.pubkey FROM show_players sp JOIN players p ON p.pubkey = sp.pubkey
       WHERE sp.show_id = ? ORDER BY sp.joined_at DESC, sp.rowid DESC LIMIT ?`,
    )
    .all(showId, Math.max(0, cap)) as { name: string; pubkey: string }[];
  return { total, people: rows.map((r) => person(r.name, r.pubkey)) };
}
