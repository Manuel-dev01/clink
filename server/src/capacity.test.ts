// What /api/health says the wallets can still pay for.
import { test } from "node:test";
import assert from "node:assert/strict";
import { capacityFrom } from "./capacity.ts";

const CKB = 100_000_000n;

test("new players: whichever of the hub (400 CKB a channel) and the treasury (162 a grant) runs out first", () => {
  assert.equal(capacityFrom({ hub: 4_399n * CKB, treasury: 100_000n * CKB, sponsor: null }).newPlayers, 10);
  assert.equal(capacityFrom({ hub: 100_000n * CKB, treasury: 324n * CKB, sponsor: null }).newPlayers, 2);
});

test("paid questions: 100 CKB each from the demo sponsor; unknown without one", () => {
  assert.equal(capacityFrom({ hub: 0n, treasury: 0n, sponsor: 4_300n * CKB }).paidQuestions, 43);
  assert.equal(capacityFrom({ hub: 0n, treasury: 0n, sponsor: null }).paidQuestions, null);
});
