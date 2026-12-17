// Opening a player's channel: retries. In-memory DB, the hub's RPC replaced by stubs, a fake clock.
import { mock, test } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const { db } = await import("./db.ts");
const { config } = await import("./config.ts");
const { hub, RpcError } = await import("./hub.ts");
const { hubState } = await import("./hubState.ts");
const { getPlayer, openTick, upsertPlayer } = await import("./onboarding.ts");

let PK = ""; // a new player per test
let n = 0;
const RPC_DOWN = "Funding failed during NegotiatingFunding phase (fund channel): Failed to call CKB RPC: http error: `error decoding response body`";
let opens = 0;
let failure: string | null = null; // what the hub reports for the last open, once it has failed

hubState.ok = true;
const stub = hub as unknown as Record<string, (...a: never[]) => unknown>;
stub.openChannel = async () => (opens++, { temporary_channel_id: "0x0" });
stub.abandonChannel = async () => null;
stub.listChannels = async () => ({ channels: failure ? [chan(`0xfailed${opens}`, "Closed", failure)] : [] });

const chan = (id: string, state: string, detail: string | null = null) =>
  ({ channel_id: id, created_at: "0x" + Date.now().toString(16), failure_detail: detail, state: { state_name: state, state_flags: "THEIR_INIT_SENT" } }) as never;
const settle = () => new Promise((r) => setImmediate(r));

function reset() {
  PK = "02" + String(++n).padStart(64, "0");
  hubState.peers.add(PK);
  db.prepare("DELETE FROM players").run();
  db.prepare("INSERT INTO players (pubkey, address, name, first_seen, last_seen, stage) VALUES (?, 'ckt1x', 'Ada', 0, 0, 'open_queued')").run(PK);
  hubState.channels.clear();
  opens = 0;
  failure = null;
}

mock.timers.enable({ apis: ["Date"], now: 1_000_000 });

test("a retry gets its own stuck timer", async () => {
  reset();
  openTick(); // attempt 1
  hubState.channels.set(PK, [chan("0x1", "NegotiatingFunding")]);
  openTick();
  mock.timers.tick(100_000); // it fails after 100 s, for a reason that counts
  hubState.channels.clear();
  failure = "Received TxAbort from peer";
  openTick();
  await settle();
  assert.equal(getPlayer(PK)!.stage, "open_queued");
  failure = null;
  openTick(); // attempt 2
  assert.equal(opens, 2);
  hubState.channels.set(PK, [chan("0x2", "NegotiatingFunding")]);
  openTick();
  mock.timers.tick(100_000); // 200 s since attempt 1 entered this state, 100 s for attempt 2
  openTick();
  await settle();
  assert.equal(getPlayer(PK)!.stage, "opening");
  mock.timers.tick(81_000); // past 3 minutes on its own clock: now it is stuck
  openTick();
  await settle();
  assert.equal(getPlayer(PK)!.stage_detail, "retrying: stuck in NegotiatingFunding");
});

test("a dropped CKB RPC call doesn't use up the player's attempts, and the retries end", async () => {
  reset();
  let failed = 0;
  while (getPlayer(PK)!.stage !== "failed" && failed < 50) {
    failure = null;
    openTick();
    mock.timers.tick(61_000); // past the grace time, and past any wait between retries
    if (getPlayer(PK)!.stage !== "opening") continue;
    failure = RPC_DOWN;
    openTick();
    await settle();
    failed++;
    if (failed === config.openMaxAttempts) assert.equal(getPlayer(PK)!.stage, "open_queued"); // used to be "failed"
  }
  assert.ok(failed > config.openMaxAttempts && failed < 20, `gave up after ${failed}`);
});

test("after our side fails, the next open waits a few seconds", async () => {
  reset();
  stub.openChannel = async () => {
    opens++;
    throw new RpcError("open_channel", undefined, "Failed to call CKB RPC");
  };
  openTick();
  await settle();
  assert.equal(getPlayer(PK)!.stage, "open_queued");
  openTick();
  assert.equal(opens, 1);
  mock.timers.tick(5_001);
  openTick();
  assert.equal(opens, 2);
});

test("a hello with someone else's pubkey and another address changes nothing, not even the name", () => {
  const pk = "03" + "7".repeat(64);
  upsertPlayer(pk, "ckt1qowner", "Ada", "ua");
  assert.throws(() => upsertPlayer(pk, "ckt1qother", "HACKED", "ua"), /address does not match/);
  assert.equal(getPlayer(pk)!.name, "Ada");
  upsertPlayer(pk, "ckt1qowner", "Ada B", "ua"); // the owner can still rename
  assert.equal(getPlayer(pk)!.name, "Ada B");
});

test("one address can start only so many new wallets an hour; loopback is never limited", async () => {
  const { allowNewWallet } = await import("./onboarding.ts");
  const max = config.rooms.newWalletsPerIpHour;
  const t = 1_000_000_000;
  for (let i = 0; i < max; i++) assert.equal(allowNewWallet("203.0.113.9", t + i), true);
  assert.equal(allowNewWallet("203.0.113.9", t + max), false);
  assert.equal(allowNewWallet("203.0.113.10", t + max), true, "another address is not affected");
  assert.equal(allowNewWallet("203.0.113.9", t + 3600_001), true, "an hour later it may again");
  for (let i = 0; i < max + 5; i++) assert.equal(allowNewWallet("127.0.0.1", t), true);
  assert.equal(allowNewWallet("::1", t), true);
});

test("grants go only to wallets whose node the hub can see", async () => {
  const pk = "03" + "8".repeat(64);
  upsertPlayer(pk, "ckt1qghost", "ghost", "ua");
  db.prepare("UPDATE players SET stage = 'grant_queued' WHERE pubkey = ?").run(pk);
  hubState.peers.delete(pk);
  const { grantWaveForTest } = await import("./onboarding.ts");
  await grantWaveForTest();
  assert.equal(getPlayer(pk)!.stage, "grant_queued", "no grant for a node the hub has never seen");
});

test("a hello while the channel is closing (cash-out) doesn't onboard again", async () => {
  reset();
  db.prepare("UPDATE players SET stage = 'ready', channel_id = '0xclosing' WHERE pubkey = ?").run(PK);
  const before = stub.listChannels;
  stub.listChannels = async () => ({ channels: [chan("0xclosing", "ShuttingDown")] });
  const { onboard } = await import("./onboarding.ts");
  const p = await onboard(PK);
  stub.listChannels = before;
  assert.equal(p.stage, "ready", "still ready until the close is recorded: no second grant, no second channel");
  assert.equal(getPlayer(PK)!.stage, "ready");
});
