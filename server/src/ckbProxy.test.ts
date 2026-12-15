// The CKB RPC proxy: what it answers from memory, what it passes on, and what happens when the RPC fails.
import { test } from "node:test";
import assert from "node:assert/strict";
import { makeProxy, type Upstream } from "./ckbProxy.ts";

const call = (method: string, params: unknown[] = [], id: unknown = 1) => JSON.stringify({ jsonrpc: "2.0", id, method, params });
const ok = (result: unknown) => ({ status: 200, body: JSON.stringify({ jsonrpc: "2.0", id: 1, result }) });

function fake(answer: (url: string, body: string, n: number) => { status: number; body: string }) {
  const seen: { url: string; body: string }[] = [];
  const up: Upstream = async (url, body) => {
    seen.push({ url, body });
    return answer(url, body, seen.length);
  };
  return { seen, handle: makeProxy(["a", "b"], up) };
}

test("the genesis block is fetched once, and each caller gets its own id back", async () => {
  const { seen, handle } = fake(() => ok({ header: "g" }));
  const all = await Promise.all([handle(call("get_block_by_number", ["0x0"], 7)), handle(call("get_block_by_number", ["0x0"], "x"))]);
  assert.deepEqual(all.map((r) => JSON.parse(r.body)), [{ jsonrpc: "2.0", id: 7, result: { header: "g" } }, { jsonrpc: "2.0", id: "x", result: { header: "g" } }]);
  assert.equal(seen.length, 1);
  await handle(call("get_block_by_number", ["0x1"]));
  await handle(call("get_block_by_number", ["0x1"]));
  assert.equal(seen.length, 3); // other blocks are passed on
});

test("nothing else is kept", async () => {
  const { seen, handle } = fake((_u, _b, n) => ok(n));
  for (const m of ["get_tip_header", "get_cells", "get_live_cell", "get_transaction", "send_transaction"]) {
    const before = seen.length;
    await handle(call(m, ["0x1"]));
    await handle(call(m, ["0x1"]));
    assert.equal(seen.length, before + 2, m);
  }
});

test("a read that fails is tried again, then on the next RPC; a failure is never kept", async () => {
  let up = false;
  const { seen, handle } = fake((url) => {
    if (url === "a" || !up) return { status: 200, body: '{"jsonrpc":"2.0","res' }; // cut off
    return ok("fine");
  });
  await assert.rejects(handle(call("get_tip_header")));
  assert.deepEqual(seen.map((s) => s.url), ["a", "a", "b"]);
  up = true;
  assert.equal(JSON.parse((await handle(call("get_tip_header"))).body).result, "fine");
  assert.equal(JSON.parse((await handle(call("get_cells"))).body).result, "fine");
});

test("a transaction is sent once, and the node's answer comes back unchanged, errors too", async () => {
  const broken = fake(() => ({ status: 502, body: "<html>" }));
  await assert.rejects(broken.handle(call("send_transaction", [{}])));
  assert.equal(broken.seen.length, 1);
  const body = '{"jsonrpc":"2.0","error":{"code":-1107,"message":"PoolRejectedDuplicatedTransaction"},"id":3}';
  const refused = fake(() => ({ status: 200, body }));
  assert.equal((await refused.handle(call("send_transaction", [{}], 3))).body, body);
});
