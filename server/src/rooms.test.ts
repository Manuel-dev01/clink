// Public rooms: per-address limits and closing rooms nobody uses. In-memory DB, no node.
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const { db } = await import("./db.ts");
const { config } = await import("./config.ts");
const { closeAbandonedRooms, createRoom } = await import("./rooms.ts");
const { getShow } = await import("./show.ts");

const room = (over: Record<string, unknown> = {}) => ({
  title: "t",
  questions: [{ text: "a?", choices: ["x", "y"], answer: 0 }],
  prizeCkb: 1,
  questionSecs: 10,
  maxPlayers: 5,
  ...over,
});
const MIN = 60_000;

test("one address holds at most maxOpenPerIp open rooms; ending one frees a place", () => {
  const ip = "10.0.0.1";
  const a = createRoom(room(), ip).show;
  createRoom(room(), ip);
  assert.throws(() => createRoom(room(), ip), /already have 2 rooms open/);
  createRoom(room(), "10.0.0.2"); // someone else is not blocked
  db.prepare("UPDATE shows SET status = 'ended' WHERE id = ?").run(a.id);
  createRoom(room(), ip);
});

test("empty lobbies and unstarted solo rooms close after emptyLobbyMins; joined or scheduled lobbies wait longer", () => {
  db.prepare("UPDATE shows SET status = 'ended'").run();
  const t0 = Date.now();
  const empty = createRoom(room(), "10.1.0.1").show;
  const solo = createRoom(room({ maxPlayers: 1 }), "10.1.0.2").show;
  const joined = createRoom(room(), "10.1.0.3").show;
  const later = createRoom(room({ startsAt: t0 + 3 * 3600_000 }), "10.1.0.4").show;
  db.prepare("INSERT INTO players (pubkey, address, name, first_seen, last_seen) VALUES ('02aa', 'ckt1x', 'p', 0, 0)").run();
  db.prepare("INSERT INTO show_players (show_id, pubkey, joined_at) VALUES (?, '02aa', ?)").run(joined.id, t0);

  assert.deepEqual(closeAbandonedRooms(t0 + (config.rooms.emptyLobbyMins - 1) * MIN), []);
  const closed = closeAbandonedRooms(t0 + (config.rooms.emptyLobbyMins + 1) * MIN).sort();
  assert.deepEqual(closed, [empty.id, solo.id].sort());
  for (const s of [joined, later]) assert.equal(getShow(s.id)!.status, "lobby");
  assert.deepEqual(closeAbandonedRooms(t0 + config.rooms.lobbyHours * 3600_000 + MIN), [joined.id]); // the old 2-hour rule still applies
});
