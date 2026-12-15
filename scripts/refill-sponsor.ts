// Pay the demo sponsor back from the hub, over the channel between them.
// Every question that pays out moves its whole tranche to the hub (docs/PAYMENTS.md), so the demo
// sponsor runs dry while the hub's side of the channel fills up. Both nodes are ours.
// Usage: npx tsx scripts/refill-sponsor.ts <ckb>      (on the machine that runs both nodes)
import { randomBytes } from "node:crypto";

const ckb = Number(process.argv[2]);
if (!Number.isInteger(ckb) || ckb <= 0) {
  console.error("usage: refill-sponsor.ts <whole CKB>");
  process.exit(1);
}
const HUB = 8227;
const SPONSOR = 8237;
async function rpc<T>(port: number, method: string, params: object): Promise<T> {
  const r = await fetch(`http://127.0.0.1:${port}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [params] }) });
  const b = (await r.json()) as { result: T; error?: { message: string } };
  if (b.error) throw new Error(`${method}: ${b.error.message}`);
  return b.result;
}
const spendable = async () => {
  const { channels } = await rpc<{ channels: { state: { state_name: string }; local_balance: string }[] }>(SPONSOR, "list_channels", {});
  return channels.filter((c) => c.state.state_name === "ChannelReady").reduce((a, c) => a + Number(BigInt(c.local_balance)), 0) / 1e8;
};

console.log("sponsor has", await spendable(), "CKB");
const { invoice_address } = await rpc<{ invoice_address: string }>(SPONSOR, "new_invoice", {
  amount: "0x" + (BigInt(ckb) * 100_000_000n).toString(16),
  currency: "Fibt",
  payment_preimage: "0x" + randomBytes(32).toString("hex"),
  description: "hub refills the demo sponsor",
  expiry: "0x258",
});
let p = await rpc<{ payment_hash: string; status: string; failed_error: string | null }>(HUB, "send_payment", { invoice: invoice_address });
for (let i = 0; i < 60 && p.status !== "Success" && p.status !== "Failed"; i++) {
  await new Promise((r) => setTimeout(r, 500));
  p = await rpc(HUB, "get_payment", { payment_hash: p.payment_hash });
}
console.log(p.status, p.failed_error ?? "", "· sponsor has", await spendable(), "CKB");
process.exitCode = p.status === "Success" ? 0 : 1;
