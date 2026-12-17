// Pay a show's prize-escrow tranches from YOUR OWN fnn node (a third-party sponsor).
// The show server never needs your node's RPC: it only sees the payments arrive at the hub.
//
// Usage: npx tsx scripts/sponsor-pay.ts <show server url> <showId> [--port 8237] [--dry-run]
//   e.g. npx tsx scripts/sponsor-pay.ts https://clink.45-32-179-191.sslip.io 1a2b3c4d
//
// Before paying, each invoice is checked with your own node's parse_invoice: testnet currency,
// the amount and payment hash the server lists, and a description that names this show and its
// answer-key commitment H. Your payment stays Inflight (held) until the host settles or cancels it.
const args = process.argv.slice(2);
const flag = (k: string) => {
  const i = args.indexOf(k);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const port = Number(flag("--port") ?? 8237);
const dry = args.includes("--dry-run");
const [server, showId] = args.filter((a) => a !== "--dry-run");
if (!server || !showId) {
  console.error("usage: sponsor-pay.ts <server url> <showId> [--port 8237] [--dry-run]");
  process.exit(1);
}

async function rpc<T = any>(method: string, params: unknown): Promise<T> {
  const r = await fetch(`http://127.0.0.1:${port}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [params] }),
  });
  const b = (await r.json()) as { result?: T; error?: { message: string } };
  if (b.error) throw new Error(`${method}: ${b.error.message}`);
  return b.result as T;
}

const res = await fetch(`${server.replace(/\/$/, "")}/api/shows/${showId}/escrow`);
if (!res.ok) throw new Error(`server: ${res.status} ${await res.text()}`);
const esc = (await res.json()) as {
  commitment: string;
  tranches: { n: number; amount: number; paymentHash: string; invoice: string | null; status: string }[];
};

let total = 0;
for (const t of esc.tranches) {
  if (t.status !== "open" || !t.invoice) {
    console.log(`Q${t.n + 1}: ${t.status}, skipped`);
    continue;
  }
  const { invoice } = await rpc<{ invoice: any }>("parse_invoice", { invoice: t.invoice });
  const desc = invoice.data.attrs.find((a: any) => "description" in a)?.description ?? "";
  const problems = [
    invoice.currency !== "Fibt" && `currency ${invoice.currency}`,
    BigInt(invoice.amount ?? 0) !== BigInt(t.amount) && `amount ${invoice.amount}`,
    invoice.data.payment_hash !== t.paymentHash && "payment hash",
    !desc.includes(`Clink! ${showId} `) && "description does not name the show",
    !desc.includes(`H=${esc.commitment}`) && "description does not carry the commitment",
  ].filter(Boolean);
  if (problems.length) {
    console.log(`Q${t.n + 1}: NOT paying: ${problems.join(", ")}`);
    continue;
  }
  if (dry) {
    console.log(`Q${t.n + 1}: ok, ${t.amount / 1e8} CKB (dry run)`);
    continue;
  }
  const p = await rpc<{ status: string }>("send_payment", { invoice: t.invoice });
  total += t.amount;
  console.log(`Q${t.n + 1}: sent ${t.amount / 1e8} CKB, ${p.status} (${t.paymentHash})`);
}
console.log(`done: ${total / 1e8} CKB sent; it stays held until the show ends.`);
