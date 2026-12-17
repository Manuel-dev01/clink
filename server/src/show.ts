// Show engine.
//   status: lobby → running → ended → settled
//   phase:  lobby → question → locked → reveal → question … → ended
// Answers are timestamped by the server and accepted once per player per question.
// The answer key is committed at creation (commitment published) and revealed at the end.
import { randomBytes } from "node:crypto";
import { config, SHANNONS_PER_CKB } from "./config.ts";
import { commitment, newSalt, validateQuestions, type Question } from "./commit.ts";
import { db, now } from "./db.ts";
import { logEvent } from "./events.ts";
import { checkInvoice } from "./invoices.ts";
import { notify } from "./notify.ts";
import { createPayouts } from "./payouts.ts";
import { hubState } from "./hubState.ts";
import { escrowSummary, kick as kickEscrow } from "./escrow.ts";
import { pushLeaderboard } from "./leaderboard.ts";
import { person, roster } from "./roster.ts";
import { deviceOf } from "./stats.ts";

export interface ShowRow {
  id: string;
  title: string;
  status: "lobby" | "running" | "ended" | "settled";
  phase: "lobby" | "question" | "locked" | "reveal" | "ended";
  current_q: number;
  q_started_at: number | null;
  q_deadline: number | null;
  questions_json: string;
  salt: string;
  commitment: string;
  prize_shannons: number;
  question_secs: number;
  max_players: number;
  created_at: number;
  started_at: number | null;
  ended_at: number | null;
  revealed_at: number | null;
  starts_at: number | null;
  host_key_hash: string | null;
}

export const getShow = (id: string) => db.prepare("SELECT * FROM shows WHERE id = ?").get(id) as unknown as ShowRow | undefined;
const questionsOf = (s: ShowRow) => JSON.parse(s.questions_json) as Question[];

export class ShowError extends Error {}

/** A scheduled start can be at most this far ahead. */
export const MAX_SCHEDULE_AHEAD_MS = 30 * 24 * 3600_000;

/**
 * The optional scheduled start: null/undefined/"" for none, else UTC epoch milliseconds or an ISO
 * time with an explicit zone ("…Z" or "…+01:00"). Not in the past (one minute of slack for clock
 * skew), at most 30 days ahead. It only drives the countdown: the host still starts the show.
 */
export function parseStartsAt(v: unknown, t = now()): number | null {
  if (v === undefined || v === null || v === "") return null;
  let ms: number;
  if (typeof v === "number") ms = v;
  else if (typeof v === "string" && /^\d+$/.test(v.trim())) ms = Number(v.trim());
  else if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:?\d{2})$/i.test(v.trim())) ms = Date.parse(v.trim());
  else throw new ShowError("startsAt must be epoch milliseconds or an ISO time with a zone");
  if (!Number.isFinite(ms) || !Number.isInteger(ms)) throw new ShowError("startsAt is not a valid time");
  if (ms < t - 60_000) throw new ShowError("startsAt is in the past");
  if (ms > t + MAX_SCHEDULE_AHEAD_MS) throw new ShowError("startsAt is more than 30 days away");
  return ms;
}

export function createShow(input: { title: string; questions: unknown; prizeCkb?: number; questionSecs?: number; maxPlayers?: number; startsAt?: unknown }) {
  // Rooms are checked in rooms.ts first; the operator route comes straight here, so check the basics.
  if (typeof input.title !== "string" || !input.title.trim()) throw new ShowError("give the show a title");
  const num = (v: unknown, def: number, lo: number, hi: number, what: string) => {
    const n = v === undefined || v === null ? def : Number(v);
    if (!Number.isFinite(n) || n < lo || n > hi) throw new ShowError(`${what} must be between ${lo} and ${hi}`);
    return n;
  };
  const prizeCkb = num(input.prizeCkb, 10, 1, 10_000, "prize");
  const questionSecs = Math.round(num(input.questionSecs, 12, 5, 120, "seconds per question"));
  const maxPlayers = Math.round(num(input.maxPlayers, 50, 1, 1000, "player cap"));
  let questions: Question[];
  try {
    questions = validateQuestions(input.questions);
  } catch (e) {
    throw new ShowError((e as Error).message);
  }
  const startsAt = parseStartsAt(input.startsAt);
  const id = randomBytes(4).toString("hex");
  const salt = newSalt();
  const c = commitment(questions, salt);
  const prize = Math.round(prizeCkb * SHANNONS_PER_CKB);
  db.prepare(
    `INSERT INTO shows (id, title, status, phase, questions_json, salt, commitment, prize_shannons, question_secs, max_players, created_at, starts_at)
     VALUES (?, ?, 'lobby', 'lobby', ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, input.title.trim().slice(0, 120), JSON.stringify(questions), salt, c, prize, questionSecs, maxPlayers, now(), startsAt);
  logEvent(id, "commitment_published", { commitment: c, questions: questions.length, prizeShannons: prize, scheme: "sha256(canonical_json(questions) || salt)" });
  return getShow(id)!;
}

/** Set or clear the scheduled start (lobby only). */
export function schedule(showId: string, startsAt: unknown) {
  const s = getShow(showId);
  if (!s) throw new ShowError("no such show");
  if (s.status !== "lobby") throw new ShowError("the show has already started");
  const ms = parseStartsAt(startsAt);
  db.prepare("UPDATE shows SET starts_at = ? WHERE id = ?").run(ms, showId);
  const after = getShow(showId)!;
  broadcast(after);
  return after;
}

// ---------------------------------------------------------------- public view

/**
 * The show's public state. `roster` (the most recent joiners' names) is included in the lobby, where
 * the coins show initials, and whenever a single client asks (`withRoster`); once the show runs it
 * stays out of the broadcasts, which go to every watcher on every change.
 */
export function publicState(s: ShowRow, opts: { withRoster?: boolean } = {}) {
  const qs = questionsOf(s);
  const players = (db.prepare("SELECT COUNT(*) n FROM show_players WHERE show_id = ?").get(s.id) as { n: number }).n;
  const ready = (
    db.prepare("SELECT COUNT(*) n FROM show_players sp JOIN players p ON p.pubkey = sp.pubkey WHERE sp.show_id = ? AND p.stage = 'ready'").get(s.id) as {
      n: number;
    }
  ).n;
  const cur = s.current_q >= 0 && s.current_q < qs.length ? qs[s.current_q] : null;
  const answered =
    s.current_q >= 0
      ? (db.prepare("SELECT COUNT(*) n FROM answers WHERE show_id = ? AND q = ?").get(s.id, s.current_q) as { n: number }).n
      : 0;
  return {
    t: "state",
    serverTime: now(),
    show: {
      id: s.id,
      title: s.title,
      status: s.status,
      phase: s.phase,
      currentQ: s.current_q,
      total: qs.length,
      deadline: s.q_deadline,
      prize: s.prize_shannons,
      questionSecs: s.question_secs,
      commitment: s.commitment,
      players,
      ready,
      answered,
      maxPlayers: s.max_players,
      startsAt: s.starts_at ?? null,
      hubOk: hubState.ok,
      escrow: escrowSummary(s.id),
    },
    question: cur && s.phase !== "lobby" && s.phase !== "ended" ? { q: s.current_q, text: cur.text, choices: cur.choices } : null,
    reveal: s.phase === "reveal" && cur ? revealData(s, s.current_q) : null,
    ...(opts.withRoster || s.status === "lobby" ? { roster: roster(s.id) } : {}),
  };
}

function revealData(s: ShowRow, q: number) {
  const cur = questionsOf(s)[q];
  const counts = cur.choices.map(
    (_, i) => (db.prepare("SELECT COUNT(*) n FROM answers WHERE show_id = ? AND q = ? AND choice = ?").get(s.id, q, i) as { n: number }).n,
  );
  // The first few to get it right, for the "You and N others" coins on the winners' phones.
  const first = db
    .prepare(
      `SELECT p.name, a.pubkey FROM answers a JOIN players p ON p.pubkey = a.pubkey
       WHERE a.show_id = ? AND a.q = ? AND a.choice = ? ORDER BY a.received_at, a.pubkey LIMIT 5`,
    )
    .all(s.id, q, cur.answer) as { name: string; pubkey: string }[];
  return { q, answer: cur.answer, counts, winners: first.map((w) => person(w.name, w.pubkey)) };
}

const broadcast = (s: ShowRow) => notify.show(s.id, publicState(s));

// ---------------------------------------------------------------- joining and answering

export function join(showId: string, pubkey: string, device: string | undefined) {
  const s = getShow(showId);
  if (!s) throw new ShowError("no such show");
  const existing = db.prepare("SELECT 1 FROM show_players WHERE show_id = ? AND pubkey = ?").get(showId, pubkey);
  // Players who were in the show may reconnect after it ends (phone slept, server restarted): they
  // need the end screen to see their winnings and cash out. Only newcomers are turned away.
  if (!existing && (s.status === "ended" || s.status === "settled")) throw new ShowError("this show has ended");
  if (!existing) {
    const n = (db.prepare("SELECT COUNT(*) n FROM show_players WHERE show_id = ?").get(showId) as { n: number }).n;
    if (n >= s.max_players) throw new ShowError("this show is full");
    db.prepare("INSERT INTO show_players (show_id, pubkey, joined_at, device) VALUES (?, ?, ?, ?)").run(showId, pubkey, now(), device ?? null);
    // The proof log is public: the kind of device only, never the full user agent.
    logEvent(showId, "player_joined", { pubkey, device: deviceOf(device ?? null), lateJoin: s.status === "running" });
    broadcast(s);
  }
  return s;
}

/** Validations still running, so a reveal can wait for answers that arrived before the lock. */
const pendingAnswers = new Map<string, Set<Promise<unknown>>>();

export async function answer(showId: string, pubkey: string, q: number, choice: number, invoice: string | undefined) {
  const receivedAt = now();
  const s = getShow(showId);
  if (!s || s.status !== "running") throw new ShowError("show not running");
  if (s.phase !== "question" || q !== s.current_q) throw new ShowError("question closed");
  if (s.q_deadline && receivedAt > s.q_deadline) throw new ShowError("too late");
  if (!db.prepare("SELECT 1 FROM show_players WHERE show_id = ? AND pubkey = ?").get(showId, pubkey)) throw new ShowError("not in this show");
  const qs = questionsOf(s);
  if (!Number.isInteger(choice) || choice < 0 || choice >= qs[q].choices.length) throw new ShowError("bad choice");
  if (db.prepare("SELECT 1 FROM answers WHERE show_id = ? AND q = ? AND pubkey = ?").get(showId, q, pubkey)) throw new ShowError("already answered");

  const work = (async () => {
    let inv: { invoice: string; paymentHash: string } | null = null;
    let invoiceError: string | null = null;
    if (invoice) {
      try {
        inv = await checkInvoice(invoice, pubkey, s.prize_shannons);
      } catch (e) {
        invoiceError = (e as Error).message;
      }
    } else invoiceError = "no invoice sent";
    try {
      db.prepare(
        "INSERT INTO answers (show_id, q, pubkey, choice, received_at, invoice, invoice_hash, invoice_error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(showId, q, pubkey, choice, receivedAt, inv?.invoice ?? null, inv?.paymentHash ?? null, invoiceError);
    } catch (e) {
      if (/UNIQUE/.test((e as Error).message)) throw new ShowError("already answered");
      throw e;
    }
    return { receivedAt, invoiceOk: !!inv, invoiceError };
  })();
  let set = pendingAnswers.get(showId);
  if (!set) pendingAnswers.set(showId, (set = new Set()));
  set.add(work);
  try {
    const r = await work;
    notify.show(showId, { t: "answer_count", q, answered: (db.prepare("SELECT COUNT(*) n FROM answers WHERE show_id = ? AND q = ?").get(showId, q) as { n: number }).n });
    return r;
  } finally {
    set.delete(work);
  }
}

// ---------------------------------------------------------------- host commands

const lockTimers = new Map<string, NodeJS.Timeout>();

export function start(showId: string) {
  const s = getShow(showId);
  if (!s || s.status !== "lobby") throw new ShowError("show is not in the lobby");
  db.prepare("UPDATE shows SET status = 'running', started_at = ? WHERE id = ?").run(now(), showId);
  logEvent(showId, "show_started", {});
  openQuestion(showId, 0);
}

function openQuestion(showId: string, q: number) {
  const s0 = getShow(showId)!;
  const t = now();
  const deadline = t + s0.question_secs * 1000;
  db.prepare("UPDATE shows SET phase = 'question', current_q = ?, q_started_at = ?, q_deadline = ? WHERE id = ?").run(q, t, deadline, showId);
  logEvent(showId, "question_started", { q, deadline });
  const s = getShow(showId)!;
  const cur = questionsOf(s)[q];
  notify.show(showId, { t: "question", q, text: cur.text, choices: cur.choices, deadline, total: questionsOf(s).length, prize: s.prize_shannons });
  broadcast(s);
  clearTimeout(lockTimers.get(showId));
  lockTimers.set(
    showId,
    setTimeout(() => lock(showId, q), deadline - t + 250),
  );
}

function lock(showId: string, q: number) {
  const s = getShow(showId);
  if (!s || s.phase !== "question" || s.current_q !== q) return;
  db.prepare("UPDATE shows SET phase = 'locked' WHERE id = ?").run(showId);
  const answered = (db.prepare("SELECT COUNT(*) n FROM answers WHERE show_id = ? AND q = ?").get(showId, q) as { n: number }).n;
  logEvent(showId, "question_locked", { q, answered });
  broadcast(getShow(showId)!);
}

// Two reveal calls at once (double click, two host tabs) would both pass the phase check below,
// which runs before an await: let only one through.
const revealing = new Set<string>();
export async function reveal(showId: string) {
  if (revealing.has(showId)) throw new ShowError("already revealing");
  revealing.add(showId);
  try {
    return await revealOnce(showId);
  } finally {
    revealing.delete(showId);
  }
}

async function revealOnce(showId: string) {
  let s = getShow(showId);
  if (!s || s.status !== "running") throw new ShowError("show not running");
  if (s.phase === "question") lock(showId, s.current_q);
  s = getShow(showId)!;
  if (s.phase !== "locked") throw new ShowError(`cannot reveal in phase ${s.phase}`);
  await Promise.allSettled([...(pendingAnswers.get(showId) ?? [])]);

  const q = s.current_q;
  const key = questionsOf(s)[q].answer;
  const revealAt = now();
  db.prepare("UPDATE answers SET correct = (choice = ?) WHERE show_id = ? AND q = ?").run(key, showId, q);
  db.prepare("UPDATE shows SET phase = 'reveal' WHERE id = ?").run(showId);
  const winners = db.prepare("SELECT pubkey, invoice FROM answers WHERE show_id = ? AND q = ? AND correct = 1").all(showId, q) as {
    pubkey: string;
    invoice: string | null;
  }[];
  const rd = revealData(s, q);
  logEvent(showId, "reveal", { ...rd, winners: winners.length });
  notify.show(showId, { t: "reveal", ...rd, winners: winners.length, prize: s.prize_shannons });
  createPayouts(showId, q, s.prize_shannons, winners, revealAt);
  broadcast(getShow(showId)!);
  // Between rounds: the board after this question (updated again as the payouts land).
  try {
    pushLeaderboard(showId);
  } catch {
    /* cosmetic; the reveal and the payouts already went out */
  }
}

export function next(showId: string) {
  const s = getShow(showId);
  if (!s || s.status !== "running") throw new ShowError("show not running");
  if (s.phase !== "reveal") throw new ShowError("reveal the answer first");
  if (s.current_q + 1 < questionsOf(s).length) openQuestion(showId, s.current_q + 1);
  else end(showId);
}

/**
 * End the show from any point. A question that is open or locked is revealed first, so its right
 * answers are paid: ending a show must never quietly cancel prizes people already earned.
 * Ends at once (no await) when there's nothing to reveal.
 */
export async function finish(showId: string) {
  const s = getShow(showId);
  if (s?.status === "running" && (s.phase === "question" || s.phase === "locked")) await reveal(showId);
  end(showId);
}

export function end(showId: string) {
  const s = getShow(showId);
  if (!s || (s.status !== "running" && s.status !== "lobby")) throw new ShowError("show already ended");
  clearTimeout(lockTimers.get(showId));
  const t = now();
  db.prepare("UPDATE shows SET status = 'ended', phase = 'ended', ended_at = ?, revealed_at = ? WHERE id = ?").run(t, t, showId);
  const qs = questionsOf(s);
  logEvent(showId, "show_ended", {});
  // Reveal the salt and the answer key: anyone can now recompute the commitment.
  logEvent(showId, "key_revealed", { salt: s.salt, questions: qs, commitment: s.commitment });
  notify.show(showId, { t: "show_end", commitment: s.commitment, salt: s.salt, questions: qs });
  broadcast(getShow(showId)!);
  // Escrow: settle the tranches whose questions paid out, cancel the rest (escrow.ts, restart-safe).
  kickEscrow();
}

/** Proof-page data: secrets only once the show has ended. */
export function proofData(s: ShowRow) {
  const ended = s.status === "ended" || s.status === "settled";
  return {
    id: s.id,
    title: s.title,
    status: s.status,
    commitment: s.commitment,
    scheme: "sha256(utf8(canonical_json(questions)) || salt_bytes); canonical_json = JSON with sorted keys, no whitespace",
    salt: ended ? s.salt : null,
    questions: ended ? questionsOf(s) : null,
    createdAt: s.created_at,
    startedAt: s.started_at,
    endedAt: s.ended_at,
    prize: s.prize_shannons,
    oneWay: config.oneWay,
  };
}

/** After a restart: re-arm the lock timer of a running question, or lock it if its time is up. */
export function resumeShows() {
  const rows = db.prepare("SELECT * FROM shows WHERE status = 'running' AND phase = 'question'").all() as unknown as ShowRow[];
  for (const s of rows) {
    const left = (s.q_deadline ?? 0) - now();
    if (left <= 0) lock(s.id, s.current_q);
    else lockTimers.set(s.id, setTimeout(() => lock(s.id, s.current_q), left + 250));
  }
}
