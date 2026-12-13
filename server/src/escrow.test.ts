// Escrow: preimage hashing (must match fnn's default ckb_hash) and the settle/cancel decision.
// Runs against an in-memory DB; never talks to a node.
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
process.env.ESCROW_COVER_WINNERS = "10";
const { db } = await import("./db.ts");
const { decide, hashPreimage, trancheAmount, tranchesFor } = await import("./escrow.ts");

test("hashPreimage = fnn ckb_hash (pair from a hold invoice settled on testnet, Dec 13)", () => {
  // The hub accepted this hash in new_invoice and the sponsor's get_payment returned this preimage.
  assert.equal(
    hashPreimage("0x7bd5c5e118fa44667dc76beb01828719034ffd9440362c2c5f35a3f2706a96e8"),
    "0x50c36b90381231a5518a88f02db577a4f14dd4a46f07e9b1cc51caf7f9402ec0",
  );
});

test("tranche = prize × min(max players, cover)", () => {
  assert.equal(trancheAmount(2e8, 3), 6e8);
  assert.equal(trancheAmount(10e8, 50), 100e8);
  assert.equal(trancheAmount(10e8, 0), 10e8);
});

function seed(id: string) {
  db.prepare(
    `INSERT INTO shows (id, title, status, phase, questions_json, salt, commitment, prize_shannons, question_secs, max_players, created_at, ended_at)
     VALUES (?, 't', 'ended', 'ended', '[]', '00', 'c', 200000000, 12, 3, 0, ?)`,
  ).run(id, Date.now());
  const ins = db.prepare(
    "INSERT INTO escrow_tranches (show_id, n, amount, payment_hash, preimage, description, status, created_at) VALUES (?, ?, 600000000, ?, ?, 'd', ?, 0)",
  );
  ["held", "held", "held", "open"].forEach((st, n) => ins.run(id, n, `0x${id}${n}`, `0xp${id}${n}`, st));
  db.prepare("INSERT INTO events (show_id, ts, type, data) VALUES (?, 0, 'reveal', ?)").run(id, JSON.stringify({ q: 0 }));
  db.prepare("INSERT INTO events (show_id, ts, type, data) VALUES (?, 0, 'reveal', ?)").run(id, JSON.stringify({ q: 1 }));
}
const payout = (id: string, q: number, pk: string, status: string) =>
  db.prepare("INSERT INTO payouts (show_id, q, pubkey, amount, status, next_method, created_at) VALUES (?, ?, ?, 2, ?, 'invoice', 0)").run(id, q, pk, status);

test("settle questions that paid out, cancel the rest", () => {
  seed("s1");
  payout("s1", 0, "a", "success");
  payout("s1", 0, "b", "abandoned");
  decide("s1", Date.now());
  const d = tranchesFor("s1").map((t) => [t.decision, t.reason]);
  assert.deepEqual(d, [
    ["settle", "Q1 paid 1 winner"],
    ["cancel", "Q2: nobody right"],
    ["cancel", "Q3 not played"],
    ["cancel", "never paid by the sponsor"],
  ]);
});

test("a question whose only winner was never paid is cancelled", () => {
  seed("s2");
  payout("s2", 0, "a", "abandoned");
  decide("s2", Date.now());
  assert.equal(tranchesFor("s2")[0].decision, "cancel");
  assert.equal(tranchesFor("s2")[0].reason, "Q1: no prize delivered");
});

test("waits for pending payouts, then counts them as used after the grace period", () => {
  seed("s3");
  payout("s3", 0, "a", "inflight");
  decide("s3", Date.now());
  assert.equal(tranchesFor("s3")[0].decision, null);
  decide("s3", Date.now() - 6 * 60_000);
  assert.equal(tranchesFor("s3")[0].decision, "settle");
});

test("decisions are taken once", () => {
  seed("s4");
  decide("s4", Date.now());
  payout("s4", 0, "a", "success");
  decide("s4", Date.now());
  assert.equal(tranchesFor("s4")[0].decision, "cancel");
});
