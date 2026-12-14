// The sponsor wallet's "does the hub see me" check, and the hub's accept settings from node_info.
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const { db } = await import("./db.ts");
const { hubState, acceptSettings } = await import("./hubState.ts");
const { hubPeerStatus } = await import("./hubPeer.ts");

const SPONSOR = "03" + "5".repeat(64);
const PLAYER = "02" + "7".repeat(64);

test("connected / not connected, with or without 0x, any case", () => {
  hubState.peers = new Set([SPONSOR]);
  hubState.ok = true;
  assert.equal(hubPeerStatus(SPONSOR).connected, true);
  assert.equal(hubPeerStatus(`0x${SPONSOR}`).connected, true);
  assert.equal(hubPeerStatus(SPONSOR.toUpperCase().replace(/^0/, "0")).connected, true);
  assert.equal(hubPeerStatus("02" + "1".repeat(64)).connected, false);
});

test("rejects malformed pubkeys", () => {
  for (const bad of ["", "02", "04" + "1".repeat(64), "02" + "g".repeat(64), "02" + "1".repeat(65)])
    assert.throws(() => hubPeerStatus(bad), (e: { statusCode?: number }) => e.statusCode === 400);
});

test("never answers for a player's node", () => {
  db.prepare("INSERT INTO players (pubkey, address, name, first_seen, last_seen) VALUES (?, 'ckt1x', 'p', 0, 0)").run(PLAYER);
  hubState.peers = new Set([PLAYER]);
  assert.throws(() => hubPeerStatus(PLAYER), (e: { statusCode?: number }) => e.statusCode === 403);
  assert.throws(() => hubPeerStatus(`0x${PLAYER}`), (e: { statusCode?: number }) => e.statusCode === 403);
});

test("acceptSettings reads node_info's hex u64 fields", () => {
  // fnn v0.10.1 defaults: auto-accept opens with funding − reserve >= 100 CKB, put in 100 CKB (99 occupied + 1 shutdown fee).
  assert.deepEqual(
    acceptSettings({ open_channel_auto_accept_min_ckb_funding_amount: "0x2540be400", auto_accept_channel_ckb_funding_amount: "0x2540be400" }),
    { acceptMin: 100e8, acceptFunding: 100e8 },
  );
  assert.deepEqual(acceptSettings({}), { acceptMin: null, acceptFunding: null });
  assert.deepEqual(acceptSettings({ open_channel_auto_accept_min_ckb_funding_amount: "100" }), { acceptMin: null, acceptFunding: null });
});
