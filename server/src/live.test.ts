// Live-show extras: roster names, scheduled start, leaderboard ranking, cheers. In-memory DB, no node.
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const { db } = await import("./db.ts");
const { coinKey, roster, sanitizeName, ROSTER_CAP } = await import("./roster.ts");
const { createShow, getShow, parseStartsAt, publicState, schedule, ShowError, MAX_SCHEDULE_AHEAD_MS } = await import("./show.ts");
const { boardMsg, lastRevealed, standings, streaks } = await import("./leaderboard.ts");
const { cheer, CheerError, CheerLimiter } = await import("./cheers.ts");

const QS = [
  { text: "a?", choices: ["x", "y"], answer: 0 },
  { text: "b?", choices: ["x", "y"], answer: 1 },
  { text: "c?", choices: ["x", "y"], answer: 0 },
];
const pk = (i: number) => "02" + i.toString(16).padStart(64, "0");

function addPlayer(showId: string, i: number, name: string, joinedAt = i) {
  db.prepare("INSERT OR IGNORE INTO players (pubkey, address, name, first_seen, last_seen) VALUES (?, 'ckt1x', ?, 0, 0)").run(pk(i), name);
  db.prepare("INSERT INTO show_players (show_id, pubkey, joined_at) VALUES (?, ?, ?)").run(showId, pk(i), joinedAt);
}

// ---------------------------------------------------------------- names and roster

test("sanitizeName trims, strips control and bidi characters, caps at 24 code points", () => {
  assert.equal(sanitizeName("  Ada  "), "Ada");
  assert.equal(sanitizeName("A\u0000d\u0007a\u202e"), "Ada");
  assert.equal(sanitizeName("Line\nbreak\ttab"), "Line break tab");
  assert.equal(sanitizeName("x".repeat(40)), "x".repeat(24));
  assert.equal(Array.from(sanitizeName("🥂".repeat(30))).length, 24); // no split surrogate pairs
  assert.equal(sanitizeName("\u200b\u0001 "), "player");
  assert.equal(sanitizeName(undefined), "player");
  assert.equal(sanitizeName("<b>hi</b>"), "<b>hi</b>"); // rendered as text by React, not stripped
});

test("coin key: 8 hex chars, stable, not the pubkey", () => {
  const k = coinKey(pk(1));
  assert.match(k, /^[0-9a-f]{8}$/);
  assert.equal(coinKey(pk(1)), k);
  assert.equal(coinKey("0x" + pk(1).toUpperCase()), k);
  assert.notEqual(coinKey(pk(2)), k);
  assert.ok(!pk(1).includes(k));
});

test("roster: newest first, capped, with the total; names sanitized", () => {
  const s = createShow({ title: "Roster", questions: QS, maxPlayers: 200 });
  for (let i = 1; i <= ROSTER_CAP + 15; i++) addPlayer(s.id, 1000 + i, i === ROSTER_CAP + 15 ? " Last\u0007one " : `P${i}`);
  const r = roster(s.id);
  assert.equal(r.total, ROSTER_CAP + 15);
  assert.equal(r.people.length, ROSTER_CAP);
  assert.deepEqual(r.people[0], { name: "Lastone", k: coinKey(pk(1000 + ROSTER_CAP + 15)) });
  assert.equal(r.people[1].name, `P${ROSTER_CAP + 14}`);
  assert.equal(roster(s.id, 3).people.length, 3);
  // In the lobby the public state carries it; nothing in it identifies a pubkey.
  const st = publicState(getShow(s.id)!);
  assert.equal(st.roster?.total, ROSTER_CAP + 15);
  assert.ok(!JSON.stringify(st.roster).includes(pk(1001).slice(2, 20)));
});

test("roster stays out of broadcasts once the show runs, unless asked for", () => {
  const s = createShow({ title: "Running", questions: QS });
  addPlayer(s.id, 2001, "Ada");
  db.prepare("UPDATE shows SET status = 'running', phase = 'question', current_q = 0 WHERE id = ?").run(s.id);
  const row = getShow(s.id)!;
  assert.equal(publicState(row).roster, undefined);
  assert.equal(publicState(row, { withRoster: true }).roster?.people[0].name, "Ada");
});

// ---------------------------------------------------------------- scheduled start

test("parseStartsAt: optional, epoch ms or zoned ISO, not past, at most 30 days ahead", () => {
  const t = Date.UTC(2026, 11, 14, 12, 0, 0);
  assert.equal(parseStartsAt(undefined, t), null);
  assert.equal(parseStartsAt(null, t), null);
  assert.equal(parseStartsAt("", t), null);
  assert.equal(parseStartsAt(t + 5 * 60_000, t), t + 5 * 60_000);
  assert.equal(parseStartsAt(String(t + 60_000), t), t + 60_000);
  assert.equal(parseStartsAt("2026-12-14T12:30:00Z", t), Date.UTC(2026, 11, 14, 12, 30));
  assert.equal(parseStartsAt("2026-12-14T13:30:00+01:00", t), Date.UTC(2026, 11, 14, 12, 30));
  assert.equal(parseStartsAt(t - 30_000, t), t - 30_000); // clock-skew slack
  assert.throws(() => parseStartsAt(t - 5 * 60_000, t), /past/);
  assert.throws(() => parseStartsAt(t + MAX_SCHEDULE_AHEAD_MS + 1, t), /30 days/);
  assert.throws(() => parseStartsAt("2026-12-14T12:30:00", t), ShowError); // no zone: ambiguous
  assert.throws(() => parseStartsAt("tomorrow", t), ShowError);
  assert.throws(() => parseStartsAt(t + 0.5, t), ShowError);
  assert.throws(() => parseStartsAt(NaN, t), ShowError);
  assert.throws(() => parseStartsAt({}, t), ShowError);
});

test("startsAt is stored, public, editable in the lobby only", () => {
  const at = Date.now() + 10 * 60_000;
  const s = createShow({ title: "Sched", questions: QS, startsAt: at });
  assert.equal(publicState(s).show.startsAt, at);
  assert.equal(schedule(s.id, null).starts_at, null);
  assert.equal(schedule(s.id, at + 1000).starts_at, at + 1000);
  assert.throws(() => createShow({ title: "Bad", questions: QS, startsAt: "soon" }), ShowError);
  db.prepare("UPDATE shows SET status = 'running', phase = 'question', current_q = 0 WHERE id = ?").run(s.id);
  assert.throws(() => schedule(s.id, at), /already started/);
});

// ---------------------------------------------------------------- leaderboard

/** Three questions revealed; answers at `ms` after each question opened (question q opens at q*100000). */
function seedBoard() {
  const s = createShow({ title: "Board", questions: QS, prizeCkb: 10 });
  db.prepare("UPDATE shows SET status = 'running', phase = 'reveal', current_q = 2 WHERE id = ?").run(s.id);
  for (let q = 0; q < 3; q++) db.prepare("INSERT INTO events (show_id, ts, type, data) VALUES (?, ?, 'question_started', ?)").run(s.id, q * 100_000, JSON.stringify({ q }));
  const ans = (i: number, q: number, correct: 0 | 1, ms: number) =>
    db.prepare("INSERT INTO answers (show_id, q, pubkey, choice, received_at, correct) VALUES (?, ?, ?, 0, ?, ?)").run(s.id, q, pk(i), q * 100_000 + ms, correct);
  const pay = (i: number, q: number, status: string) =>
    db.prepare("INSERT INTO payouts (show_id, q, pubkey, amount, status, next_method, created_at) VALUES (?, ?, ?, 1000000000, ?, 'invoice', 0)").run(s.id, q, pk(i), status);
  // Ada: 3 right, all paid, slow. Ben: 3 right, all paid, fast. Cy: 3 right, one payout still sending.
  // Di: 1 right (q0), paid. Ed: nothing right.
  for (const [i, n] of [[1, "Ada"], [2, "Ben"], [3, "Cy"], [4, "Di"], [5, "Ed"]] as const) addPlayer(s.id, 3000 + i, n);
  for (let q = 0; q < 3; q++) {
    ans(3001, q, 1, 4000), pay(3001, q, "success");
    ans(3002, q, 1, 1000), pay(3002, q, "success");
    ans(3003, q, 1, 500), pay(3003, q, q === 2 ? "inflight" : "success");
    ans(3005, q, 0, 300);
  }
  ans(3004, 0, 1, 200), pay(3004, 0, "success");
  ans(3004, 1, 0, 200);
  return s.id;
}

test("standings: score is CKB won, ties go to more right answers then faster answers", () => {
  const id = seedBoard();
  const st = standings(id);
  assert.deepEqual(
    st.map((x) => [x.name, x.rank, x.won / 1e8, x.correct]),
    [
      ["Ben", 1, 30, 3],
      ["Ada", 2, 30, 3],
      ["Cy", 3, 20, 3], // faster than everyone, but one prize hasn't landed: not counted until it does
      ["Di", 4, 10, 1],
      ["Ed", null, 0, 0], // nothing right yet: not ranked
    ],
  );
  assert.equal(st[0].speed, 3000);
  // The board message: ranked players only, average answer time, real paid totals.
  const b = boardMsg(id, lastRevealed(id), st);
  assert.equal(b.ranked, 4);
  assert.deepEqual(b.top[0], { rank: 1, name: "Ben", k: coinKey(pk(3002)), won: 30e8, correct: 3, avgMs: 1000 });
  assert.deepEqual(b.paid, { amount: 9 * 10e8, count: 9 });
});

test("standings up to an earlier question give the previous rank", () => {
  const id = seedBoard();
  // After Q1 only: Di was the fastest right answer.
  assert.deepEqual(
    standings(id, 0).filter((x) => x.rank).map((x) => x.name),
    ["Di", "Cy", "Ben", "Ada"],
  );
  assert.equal(lastRevealed(id), 2);
  db.prepare("UPDATE shows SET phase = 'question', current_q = 3 WHERE id = ?").run(id);
  assert.equal(lastRevealed(id), 2);
});

test("streaks count right answers in a row ending at the question", () => {
  const id = seedBoard();
  const s = streaks(id, 2);
  assert.equal(s.get(pk(3001)), 3);
  assert.equal(s.get(pk(3004)), 0); // Di's only right answer was Q1
  assert.equal(s.get(pk(3005)), undefined); // never right
  assert.equal(streaks(id, 0).get(pk(3004)), 1);
});

// ---------------------------------------------------------------- cheers

test("cheer limiter: once per player per question, capped per show per second", () => {
  const lim = new CheerLimiter(2);
  assert.equal(lim.take("s", 0, "a", 1000), "ok");
  assert.equal(lim.take("s", 0, "a", 1001), "again");
  assert.equal(lim.take("s", 0, "b", 1002), "ok");
  assert.equal(lim.take("s", 0, "c", 1003), "busy"); // third in the same second
  assert.equal(lim.take("other", 0, "c", 1003), "ok"); // another show has its own cap
  assert.equal(lim.take("s", 0, "c", 2100), "ok"); // "busy" didn't use up c's cheer
  assert.equal(lim.take("s", 1, "a", 2200), "ok"); // next question
});

test("cheer: only paid winners in the show, broadcast as name + coin key", () => {
  const id = seedBoard();
  const lim = new CheerLimiter(10);
  assert.deepEqual(cheer(id, pk(3002), 2, lim), { t: "cheer", q: 2, name: "Ben", k: coinKey(pk(3002)) });
  assert.throws(() => cheer(id, pk(3002), 2, lim), /already/);
  assert.throws(() => cheer(id, pk(3003), 2, lim), CheerError); // payout still in flight
  assert.throws(() => cheer(id, pk(3005), 2, lim), /paid winners/);
  assert.throws(() => cheer(id, pk(9999), 0, lim), /not in this show/);
  assert.throws(() => cheer(id, pk(3002), -1, lim), /bad question/);
});

// ---------------------------------------------------------------- self-serve rooms (rooms.ts)

const { canHost, checkRoom, closeAbandonedRooms, createRoom } = await import("./rooms.ts");
const { config } = await import("./config.ts");
const room = (over = {}) => ({ title: "My room", questions: QS, prizeCkb: 10, questionSecs: 15, maxPlayers: 20, ...over });

test("a room's host key runs that room only; the operator's token runs any", () => {
  const a = createRoom(room(), "1.1.1.1");
  const b = createRoom(room(), "1.1.1.2");
  assert.ok(canHost(a.hostKey, getShow(a.show.id)));
  assert.ok(!canHost(a.hostKey, getShow(b.show.id)));
  assert.ok(!canHost(a.hostKey)); // operator-only endpoints
  assert.ok(!canHost("", getShow(a.show.id)));
  assert.ok(canHost(config.hostToken, getShow(a.show.id)) && canHost(config.hostToken));
  const own = createShow({ title: "operator", questions: QS }); // no key: the operator only
  assert.ok(!canHost(a.hostKey, own) && !canHost("null", own));
  // Neither the key nor its hash is in what players receive, and the key itself isn't stored.
  const seen = JSON.stringify(publicState(getShow(a.show.id)!));
  assert.ok(!seen.includes(a.hostKey) && !seen.includes(getShow(a.show.id)!.host_key_hash!));
  assert.ok(!JSON.stringify(getShow(a.show.id)).includes(a.hostKey));
  db.prepare("UPDATE shows SET status = 'ended' WHERE host_key_hash IS NOT NULL").run();
});

test("room settings are checked", () => {
  assert.equal(checkRoom(room({ title: "  Hi " })).title, "Hi");
  const bad: [object, RegExp][] = [
    [{ title: " " }, /title/],
    [{ questions: [] }, /at least one/],
    [{ questions: Array(config.rooms.maxQuestions + 1).fill(QS[0]) }, /at most/],
    [{ questions: [{ text: "a?", choices: ["x", " "], answer: 0 }] }, /Question 1: an answer is blank/],
    [{ questions: [{ text: "a?", choices: ["x", "y"], answer: 2 }] }, /right answer/],
    [{ questions: [null] }, /write the question/],
    [{ prizeCkb: 0 }, /prize/],
    [{ prizeCkb: -5 }, /prize/],
    [{ prizeCkb: 1e9 }, /prize/],
    [{ prizeCkb: "10" }, /prize/],
    [{ questionSecs: 1 }, /Seconds/],
    [{ maxPlayers: 5000 }, /player cap/],
    [{ startsAt: Date.now() + 48 * 3600_000 }, /within the next/],
  ];
  for (const [over, why] of bad) assert.throws(() => checkRoom(room(over) as never), (e: Error) => e instanceof ShowError && why.test(e.message), JSON.stringify(over));
});

test("room limits: per address, and rooms open at once", () => {
  for (let i = 0; i < config.rooms.perIpHour; i++) {
    const r = createRoom(room(), "2.2.2.2");
    db.prepare("UPDATE shows SET status = 'ended' WHERE id = ?").run(r.show.id);
  }
  assert.throws(() => createRoom(room(), "2.2.2.2"), /last hour/);
  const ids = Array.from({ length: config.rooms.maxOpen }, (_, i) => createRoom(room(), `3.3.3.${i}`).show.id);
  assert.throws(() => createRoom(room(), "4.4.4.4"), /in use/);
  // Abandoned lobbies are closed after the grace time; scheduled ones wait for their start; the operator's are left alone.
  const own = createShow({ title: "operator", questions: QS });
  const later = Date.now() + config.rooms.lobbyHours * 3600_000 + 1000;
  db.prepare("UPDATE shows SET starts_at = ? WHERE id = ?").run(later, ids[0]);
  assert.deepEqual(closeAbandonedRooms(Date.now()), []);
  assert.deepEqual(closeAbandonedRooms(later).sort(), ids.slice(1).sort());
  assert.equal(getShow(own.id)!.status, "lobby");
  assert.equal(getShow(ids[1])!.status, "ended");
  // Pushing the start back again and again doesn't hold a room for ever.
  const cap = Date.now() + (config.rooms.maxAheadHours + config.rooms.lobbyHours) * 3600_000 + 1000;
  db.prepare("UPDATE shows SET starts_at = ? WHERE id = ?").run(cap + 3600_000, ids[0]);
  assert.deepEqual(closeAbandonedRooms(cap), [ids[0]]);
});

test("ending a show on a locked question reveals it first, so its right answers are paid", async () => {
  const { finish, start } = await import("./show.ts");
  const s = createShow({ title: "end early", questions: QS, prizeCkb: 1, maxPlayers: 5 });
  addPlayer(s.id, 901, "Early");
  start(s.id);
  db.prepare("INSERT INTO answers (show_id, q, pubkey, choice, received_at) VALUES (?, 0, ?, 0, ?)").run(s.id, pk(901), Date.now());
  await finish(s.id);
  assert.equal(getShow(s.id)!.status, "ended");
  const paid = db.prepare("SELECT pubkey FROM payouts WHERE show_id = ? AND q = 0").all(s.id) as { pubkey: string }[];
  assert.deepEqual(paid.map((p) => p.pubkey), [pk(901)]);
});

test("the operator's create route checks its input too", () => {
  const bad: [object, RegExp][] = [
    [{ title: "" }, /title/],
    [{ prizeCkb: 0 }, /prize/],
    [{ prizeCkb: Number.NaN }, /prize/],
    [{ questionSecs: -3 }, /seconds/],
    [{ maxPlayers: 0 }, /player cap/],
    [{ questions: "nope" }, /./],
  ];
  for (const [over, why] of bad)
    assert.throws(() => createShow({ title: "Op", questions: QS, ...over } as never), (e: Error) => e instanceof ShowError && why.test(e.message), JSON.stringify(over));
  assert.equal(createShow({ title: " Op ", questions: QS }).title, "Op");
});
