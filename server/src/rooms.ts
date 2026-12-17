// Self-serve rooms: anyone can open a show at /host without an account.
//
// Creating one returns a host key, shown to that browser once. Only its hash is stored, and it
// controls that show only. HOST_TOKEN (the operator) still controls every show and has no limits.
// Prizes and channel reserves come from our testnet wallets, so public rooms have caps, and rooms
// nobody runs are closed so their prize pool goes back to the sponsor.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { config } from "./config.ts";
import { db, now } from "./db.ts";
import { createShow, finish, parseStartsAt, ShowError, type ShowRow } from "./show.ts";

const HOUR = 3600_000;
const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest();

/** Constant-time comparison of two secrets of any length. */
export const sameSecret = (a: string, b: string) => timingSafeEqual(sha256(a), sha256(b));

/** May this bearer token run the show? The operator's token, or the show's own host key. */
export function canHost(bearer: string, show?: ShowRow): boolean {
  if (!bearer) return false;
  if (sameSecret(bearer, config.hostToken)) return true;
  return !!show?.host_key_hash && timingSafeEqual(sha256(bearer), Buffer.from(show.host_key_hash, "hex"));
}

export const roomLimits = () => config.rooms;

export interface RoomInput {
  title?: unknown;
  questions?: unknown;
  prizeCkb?: unknown;
  questionSecs?: unknown;
  maxPlayers?: unknown;
  startsAt?: unknown;
}

function int(v: unknown, name: string, min: number, max: number) {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new ShowError(`${name} must be a whole number from ${min} to ${max}`);
  return v;
}

/** Checks a public room's settings. The questions' shape is checked again by createShow. */
export function checkRoom(input: RoomInput) {
  const L = config.rooms;
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title) throw new ShowError("Give your show a title");
  if (title.length > 80) throw new ShowError("The title can be at most 80 characters");
  const qs = input.questions;
  if (!Array.isArray(qs) || qs.length === 0) throw new ShowError("Add at least one question");
  if (qs.length > L.maxQuestions) throw new ShowError(`A show can have at most ${L.maxQuestions} questions`);
  qs.forEach((q, i) => {
    const { text, choices, answer } = (q ?? {}) as { text?: unknown; choices?: unknown; answer?: unknown };
    const n = `Question ${i + 1}`;
    if (typeof text !== "string" || !text.trim()) throw new ShowError(`${n}: write the question`);
    if (text.length > 200) throw new ShowError(`${n}: at most 200 characters`);
    if (!Array.isArray(choices) || choices.length < 2 || choices.length > 4) throw new ShowError(`${n}: give 2 to 4 answers`);
    if (choices.some((c) => typeof c !== "string" || !c.trim())) throw new ShowError(`${n}: an answer is blank`);
    if (choices.some((c) => (c as string).length > 80)) throw new ShowError(`${n}: answers can be at most 80 characters`);
    if (!Number.isInteger(answer) || (answer as number) < 0 || (answer as number) >= choices.length) throw new ShowError(`${n}: mark the right answer`);
  });
  const startsAt = parseStartsAt(input.startsAt);
  // The pool is locked when the room is created and its invoices last a day.
  if (startsAt != null && startsAt > now() + L.maxAheadHours * HOUR) throw new ShowError(`Schedule the start within the next ${L.maxAheadHours} hours`);
  return {
    title,
    questions: qs,
    prizeCkb: int(input.prizeCkb, "The prize", 1, L.maxPrizeCkb),
    questionSecs: int(input.questionSecs, "Seconds per question", 5, 60),
    maxPlayers: int(input.maxPlayers, "The player cap", 1, L.maxPlayers),
    startsAt,
  };
}

const recent = new Map<string, number[]>(); // ip → creation times in the last hour
const openBy = new Map<string, string[]>(); // ip → its rooms (pruned to the open ones). Kept in memory: a restart forgets it.

export function createRoom(input: RoomInput, ip: string): { show: ShowRow; hostKey: string } {
  const L = config.rooms;
  if (!L.enabled) throw new ShowError("Opening new rooms is switched off right now");
  const checked = checkRoom(input);
  const t = now();
  const open = (db.prepare("SELECT COUNT(*) n FROM shows WHERE host_key_hash IS NOT NULL AND status IN ('lobby', 'running')").get() as { n: number }).n;
  if (open >= L.maxOpen) throw new ShowError("All rooms are in use right now. Try again in a few minutes.");
  const today = (db.prepare("SELECT COUNT(*) n FROM shows WHERE host_key_hash IS NOT NULL AND created_at > ?").get(t - 24 * HOUR) as { n: number }).n;
  if (today >= L.maxPerDay) throw new ShowError("We've reached today's limit for new rooms. Try again tomorrow.");
  for (const [k, v] of recent) if (v.every((x) => x <= t - HOUR)) recent.delete(k);
  const mine = (recent.get(ip) ?? []).filter((x) => x > t - HOUR);
  if (mine.length >= L.perIpHour) throw new ShowError("You've opened several rooms in the last hour. Try again later.");
  const stillOpen = (openBy.get(ip) ?? []).filter((id) => {
    const s = db.prepare("SELECT status FROM shows WHERE id = ?").get(id) as { status: string } | undefined;
    return s?.status === "lobby" || s?.status === "running";
  });
  if (stillOpen.length >= L.maxOpenPerIp) throw new ShowError(`You already have ${stillOpen.length} rooms open. Run or end one first.`);

  const show = createShow(checked);
  const hostKey = randomBytes(24).toString("base64url");
  db.prepare("UPDATE shows SET host_key_hash = ? WHERE id = ?").run(sha256(hostKey).toString("hex"), show.id);
  recent.set(ip, [...mine, t]);
  openBy.set(ip, [...stillOpen, show.id]);
  return { show: { ...show, host_key_hash: sha256(hostKey).toString("hex") }, hostKey };
}

/** Ends public rooms nobody is running: never started, or stuck on a question. Moving the start time can't hold a room past maxAheadHours after it was created. */
export function closeAbandonedRooms(t = now()): string[] {
  const L = config.rooms;
  const rows = db
    .prepare(
      `SELECT id FROM shows WHERE host_key_hash IS NOT NULL AND (
         (status = 'lobby' AND MIN(MAX(created_at, COALESCE(starts_at, 0)), created_at + ?) < ?)
         OR (status = 'running' AND COALESCE(q_deadline, started_at) < ?)
         OR (status = 'lobby' AND created_at < ? AND (max_players = 1
              OR (starts_at IS NULL AND NOT EXISTS (SELECT 1 FROM show_players sp WHERE sp.show_id = shows.id)))))`,
    )
    .all(L.maxAheadHours * HOUR, t - L.lobbyHours * HOUR, t - L.stalledMins * 60_000, t - L.emptyLobbyMins * 60_000) as { id: string }[];
  for (const r of rows) void finish(r.id).catch(() => {}); // a lobby ends at once; a stuck question is revealed first
  return rows.map((r) => r.id);
}
