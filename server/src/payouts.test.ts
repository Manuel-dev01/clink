// When a prize is sent, and when it waits. In-memory DB, the hub's RPC replaced by stubs, nothing sent.
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const { db } = await import("./db.ts");
const { hub, toHex } = await import("./hub.ts");
const { hubState } = await import("./hubState.ts");
const { registry } = await import("./notify.ts");
const { createShow } = await import("./show.ts");
const { CHANNEL_FULL, createPayouts } = await import("./payouts.ts");

const sent: unknown[] = [];
const stub = hub as unknown as Record<string, (...a: never[]) => unknown>;
stub.sendPayment = async (p: never) => (sent.push(p), { payment_hash: "0x" + "ab".repeat(32), status: "Inflight" });
stub.getPayment = async () => ({ status: "Inflight" });
hubState.ok = true;

const show = createShow({ title: "t", questions: [{ text: "a?", choices: ["x", "y"], answer: 0 }], prizeCkb: 10, maxPlayers: 5 });
const PRIZE = 10 * 1e8;
let n = 0;
const sink = () => ({ send() {} });

/** A new player: in the hub's peers, with a ready channel holding `balance` CKB on the hub's side. */
function player(balance: number) {
  const pk = "02" + String(++n).padStart(64, "0");
  db.prepare("INSERT INTO players (pubkey, address, name, first_seen, last_seen) VALUES (?, 'ckt1x', 'p', 0, 0)").run(pk);
  hubState.peers.add(pk);
  hubState.channels.set(pk, [
    { channel_id: "0x" + n, state: { state_name: "ChannelReady" }, local_balance: toHex(balance * 1e8), offered_tlc_balance: "0x0" } as never,
  ]);
  const s = sink();
  registry.addPlayer(pk, s);
  return { pk, s };
}
const pay = (pk: string, q: number) => {
  createPayouts(show.id, q, PRIZE, [{ pubkey: pk, invoice: "fibt1fake" }]);
  return db.prepare("SELECT status, reason FROM payouts WHERE show_id = ? AND q = ? AND pubkey = ?").get(show.id, q, pk) as { status: string; reason: string | null };
};

test("a reachable player with room in the channel is paid at once", () => {
  const before = sent.length;
  const { pk } = player(300);
  assert.equal(pay(pk, 0).status, "inflight");
  assert.equal(sent.length, before + 1);
});

test("a hidden page waits, and is not sent to", () => {
  const before = sent.length;
  const { pk, s } = player(300);
  registry.setVisible(s, false);
  assert.equal(pay(pk, 0).status, "waiting");
  assert.equal(sent.length, before);
});

test("a page whose own node says it isn't linked to the hub waits, even if the hub lists it", () => {
  const before = sent.length;
  const { pk, s } = player(300);
  registry.setLinked(s, false);
  assert.equal(pay(pk, 0).status, "waiting");
  assert.equal(sent.length, before);
});

test("a channel too empty for the prize waits with a reason, instead of failing three times", () => {
  const before = sent.length;
  const { pk } = player(5);
  const p = pay(pk, 0);
  assert.equal(p.status, "waiting");
  assert.equal(p.reason, CHANNEL_FULL);
  assert.equal(sent.length, before);
});

test("prizes already in flight count as spent", () => {
  const before = sent.length;
  const { pk } = player(15);
  hubState.channels.get(pk)![0].offered_tlc_balance = toHex(10 * 1e8);
  assert.equal(pay(pk, 0).status, "waiting");
  assert.equal(sent.length, before);
});
