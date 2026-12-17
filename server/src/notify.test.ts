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

test("prizes wait until a page says its own node is linked to the hub", () => {
  const a = sink(), b = sink();
  registry.addPlayer("pk4", a);
  assert.equal(registry.isUnlinked("pk4"), false, "a page that has not reported is not held back");
  registry.setLinked(a, false);
  assert.equal(registry.isUnlinked("pk4"), true);
  registry.addPlayer("pk4", b);
  assert.equal(registry.isUnlinked("pk4"), false, "one page without a complaint is enough");
  registry.setLinked(b, false);
  registry.setLinked(a, true);
  assert.equal(registry.isUnlinked("pk4"), false);
  registry.removePlayer("pk4", a);
  registry.removePlayer("pk4", b);
  assert.equal(registry.isUnlinked("pk4"), false);
});
