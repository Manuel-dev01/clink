// Host report rows: names joined in, per-player totals, and the same time-to-ready / cash-out
// rules as showStats. In-memory DB; never talks to a node.
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const { db } = await import("./db.ts");
const { hostReport } = await import("./reports.ts");
const { showStats } = await import("./stats.ts");

const PK_A = "02" + "a".repeat(64);
const PK_B = "03" + "b".repeat(64);
const PK_C = "02" + "c".repeat(64);

function seed() {
  db.prepare(
    `INSERT INTO shows (id, title, status, phase, questions_json, salt, commitment, prize_shannons, question_secs, max_players, created_at)
     VALUES ('r1', 't', 'ended', 'ended', '[]', '00', 'c', 1000000000, 12, 10, 0)`,
  ).run();
  const pl = db.prepare("INSERT INTO players (pubkey, address, name, first_seen, last_seen, stage, ready_at, cashed_out_at) VALUES (?, 'ckt1x', ?, 0, 0, ?, ?, ?)");
  pl.run(PK_A, "Ada", "ready", 5_000, 9_000); // new for this show: ready 4 s after joining, cashed out after
  pl.run(PK_B, "=HYPERLINK(1)", "ready", 500, 400); // returning: ready and cashed out before joining
  pl.run(PK_C, "Cy", "grant_queued", null, null);
  db.prepare("UPDATE players SET user_agent = 'Mozilla/5.0 (X11; Linux) Chrome ClinkBot' WHERE pubkey = ?").run(PK_C);
  const sp = db.prepare("INSERT INTO show_players (show_id, pubkey, joined_at) VALUES ('r1', ?, ?)");
  sp.run(PK_A, 1_000);
  sp.run(PK_B, 1_500);
  sp.run(PK_C, 2_000);
  const an = db.prepare("INSERT INTO answers (show_id, q, pubkey, choice, received_at, correct) VALUES ('r1', ?, ?, 0, 0, ?)");
  an.run(0, PK_A, 1);
  an.run(1, PK_A, 1);
  an.run(0, PK_B, 0);
  an.run(1, PK_B, 1);
  const po = db.prepare(
    "INSERT INTO payouts (show_id, q, pubkey, amount, status, attempts, next_method, created_at, done_at, latency_ms, payment_hash, reason) VALUES ('r1', ?, ?, 1000000000, ?, ?, 'invoice', ?, ?, ?, ?, ?)",
  );
  const a1 = po.run(0, PK_A, "success", 1, 10_000, 10_400, 400, "0xh1", null).lastInsertRowid;
  po.run(1, PK_A, "success", 1, 20_000, 20_300, 300, "0xh2", null);
  const b1 = po.run(1, PK_B, "abandoned", 3, 20_000, null, null, "0xh3", "no route").lastInsertRowid;
  const at = db.prepare("INSERT INTO payout_attempts (payout_id, n, method, status, started_at, ended_at) VALUES (?, ?, 'invoice', ?, ?, ?)");
  at.run(a1, 1, "Success", 10_001, 10_400);
  at.run(b1, 1, "Failed", 20_001, 21_000);
  at.run(b1, 2, "Failed", 22_000, 25_000);
  at.run(b1, 3, "Failed", 26_000, null);
}
seed();

test("payout rows carry the player's name and the last change time", () => {
  const { payouts } = hostReport("r1");
  assert.equal(payouts.length, 3);
  assert.deepEqual(
    payouts.map((p) => [p.q, p.name, p.status, p.updatedAt]),
    [
      [0, "Ada", "success", 10_400],
      [1, "Ada", "success", 20_300],
      [1, "=HYPERLINK(1)", "abandoned", 26_000], // no done_at: latest attempt start
    ],
  );
  assert.equal(payouts[2].reason, "no route");
  assert.equal(payouts[2].attempts, 3);
});

test("a test bot with an ordinary name is still marked as a bot", () => {
  assert.deepEqual(hostReport("r1").players.map((p) => [p.name, p.device]), [["Ada", "unknown"], ["=HYPERLINK(1)", "unknown"], ["Cy", "bot"]]);
});

test("player rows: answers, correct, CKB won, and showStats' ready / cash-out rules", () => {
  const { players } = hostReport("r1");
  assert.deepEqual(
    players.map((p) => [p.name, p.answers, p.correct, p.won, p.timeToReadyMs, p.cashedOutAt]),
    [
      ["Ada", 2, 2, 2_000_000_000, 4_000, 9_000],
      ["=HYPERLINK(1)", 2, 1, 0, null, null],
      ["Cy", 0, 0, 0, null, null],
    ],
  );
  const st = showStats("r1");
  assert.equal(players.filter((p) => p.timeToReadyMs != null).length, st.timeToReadyMs.n);
  assert.equal(players.filter((p) => p.cashedOutAt != null).length, st.cashedOut);
  assert.equal(players.reduce((a, p) => a + p.answers, 0), st.answers);
});

test("unknown show: empty rows", () => {
  assert.deepEqual(hostReport("nope"), { payouts: [], players: [] });
});

test("returning: players (not bots) who answered in an earlier show", async () => {
  const { showStats } = await import("./stats.ts");
  const { createShow } = await import("./show.ts");
  const first = createShow({ title: "week 1", questions: [{ text: "a?", choices: ["x", "y"], answer: 0 }], maxPlayers: 5 });
  const second = createShow({ title: "week 2", questions: [{ text: "a?", choices: ["x", "y"], answer: 0 }], maxPlayers: 5 });
  const add = (pk: string, ua: string) => db.prepare("INSERT INTO players (pubkey, address, name, first_seen, last_seen, user_agent) VALUES (?, 'ckt1x', 'p', 0, 0, ?)").run(pk, ua);
  add("02r1", "Mozilla/5.0 (Linux; Android 14)"); // played week 1 and answered
  add("02r2", "Mozilla/5.0 (Linux; Android 14)"); // joined week 1 but never answered
  add("02r3", "Mozilla/5.0 HeadlessChrome ClinkBot"); // a bot that came back
  add("02r4", "Mozilla/5.0 (Windows NT 10.0)"); // new in week 2
  for (const pk of ["02r1", "02r2", "02r3"]) db.prepare("INSERT INTO show_players (show_id, pubkey, joined_at) VALUES (?, ?, 100)").run(first.id, pk);
  for (const pk of ["02r1", "02r3"]) db.prepare("INSERT INTO answers (show_id, q, pubkey, choice, received_at) VALUES (?, 0, ?, 0, 150)").run(first.id, pk);
  for (const pk of ["02r1", "02r2", "02r3", "02r4"]) db.prepare("INSERT INTO show_players (show_id, pubkey, joined_at) VALUES (?, ?, 1000)").run(second.id, pk);
  assert.equal(showStats(second.id).returning, 1);
  assert.equal(showStats(first.id).returning, 0);
});
