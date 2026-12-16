// Who counts as hidden: prizes wait for these players (payouts.ts canReceive).
import { test } from "node:test";
import assert from "node:assert/strict";
import { registry, type Sink } from "./notify.ts";

const sink = (): Sink => ({ send() {} });

test("a hidden page stays hidden after its connection drops, until it says hello again", () => {
  const a = sink();
  registry.addPlayer("pk1", a);
  assert.equal(registry.isHidden("pk1"), false);
  registry.setVisible(a, false);
  assert.equal(registry.isHidden("pk1"), true);
  registry.removePlayer("pk1", a); // the phone cut the background page's socket
  assert.equal(registry.isHidden("pk1"), true);
  registry.addPlayer("pk1", sink());
  assert.equal(registry.isHidden("pk1"), false);
});

test("a visible page that drops its connection is not hidden", () => {
  const a = sink();
  registry.addPlayer("pk2", a);
  registry.removePlayer("pk2", a);
  assert.equal(registry.isHidden("pk2"), false);
});

test("one visible socket is enough", () => {
  const a = sink(), b = sink();
  registry.addPlayer("pk3", a);
  registry.addPlayer("pk3", b);
  registry.setVisible(a, false);
  assert.equal(registry.isHidden("pk3"), false);
  registry.removePlayer("pk3", a);
  assert.equal(registry.isHidden("pk3"), false);
});
