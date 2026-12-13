// Top up a Fiber node's wallet with N separate cells, so it can fund N channel opens at once.
// fnn will not reuse a cell that an in-flight funding tx is spending, so each concurrent
// open_channel needs its own input cell (spike S4: 10 parallel opens on 2 cells → 1 ready, 9 dropped
// with "need more capacity").
//
// The node's own key is encrypted by fnn after first start, so the cells come from the treasury key.
// Usage: npx tsx scripts/split-cells.ts <toAddress> <count> <ckbEach>
import { ccc } from "@ckb-ccc/core";
import { sendGrants } from "./lib/grant.ts";

const [to, count, each] = process.argv.slice(2);
if (!to || !count || !each) {
  console.error("usage: split-cells.ts <toAddress> <count> <ckbEach>");
  process.exit(1);
}
const client = new ccc.ClientPublicTestnet();
const r = await sendGrants(
  client,
  Array.from({ length: Number(count) }, () => ({ address: to, ckb: each })),
);
console.log(JSON.stringify(r));
process.exit(0);
