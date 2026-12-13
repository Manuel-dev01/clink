// Escrow spike: hold invoices on the hub, paid by the sponsor node over a sponsor → hub channel.
//   1. hold invoice → sponsor pays → hub sees Received (held); time it
//   2. settle_invoice → sponsor sees Success; time it; preimage check
//   3. second hold invoice → paid → cancel_invoice while Received → sponsor sees Failed; balance back
//   4. cancel an unpaid (Open) invoice, then try to pay it
//   5. short-expiry hold invoice: paid, then held past its expiry: what happens?
// Usage: npx tsx scripts/spikes/escrow.ts [amountCkb] [--hub 8227] [--sponsor 8237]
// Every timing printed here is measured; results are appended to spikes/results/escrow.jsonl.
import { ccc } from "@ckb-ccc/core";
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const HUB = `http://127.0.0.1:${arg("--hub", "8227")}`;
const SPONSOR = `http://127.0.0.1:${arg("--sponsor", "8237")}`;
const amountCkb = BigInt(process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "5");
const S = 100_000_000n;
const hex = (n: bigint | number) => `0x${BigInt(n).toString(16)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call<T = any>(url: string, method: string, params?: unknown): Promise<T> {
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: params === undefined ? [] : [params] }),
  });
  const b = (await r.json()) as { result?: T; error?: { message: string } };
  if (b.error) throw new Error(`${method}: ${b.error.message}`);
  return b.result as T;
}

const result: Record<string, unknown> = { at: new Date().toISOString(), amountCkb: Number(amountCkb) };
const step = (k: string, v: unknown) => {
  result[k] = v;
  console.log(`== ${k}:`, typeof v === "object" ? JSON.stringify(v) : v);
};
const save = () => {
  mkdirSync(resolve(ROOT, "spikes/results"), { recursive: true });
  appendFileSync(resolve(ROOT, "spikes/results/escrow.jsonl"), JSON.stringify(result) + "\n");
};

const hubPk = (await call<{ pubkey: string }>(HUB, "node_info")).pubkey;
async function sponsorChannel() {
  const { channels } = await call<{ channels: any[] }>(SPONSOR, "list_channels", { pubkey: hubPk });
  const c = channels.find((x) => x.state.state_name === "ChannelReady");
  if (!c) throw new Error("no ready sponsor → hub channel");
  return { local: BigInt(c.local_balance), offered: BigInt(c.offered_tlc_balance), remote: BigInt(c.remote_balance) };
}

function newHold(desc: string, expirySecs = 3600) {
  const preimage = ccc.hexFrom(randomBytes(32));
  const hash = ccc.hashCkb(ccc.bytesFrom(preimage));
  return {
    preimage,
    hash,
    create: () =>
      call<{ invoice_address: string; invoice: any }>(HUB, "new_invoice", {
        amount: hex(amountCkb * S),
        currency: "Fibt",
        description: desc,
        payment_hash: hash,
        hash_algorithm: "ckb_hash",
        expiry: hex(expirySecs),
      }),
  };
}

/** Poll until pred(value) or timeout; returns [value, ms since start]. */
async function until<T>(get: () => Promise<T>, pred: (v: T) => boolean, timeoutMs: number, every = 50): Promise<[T, number]> {
  const t0 = Date.now();
  let v = await get();
  while (!pred(v) && Date.now() - t0 < timeoutMs) {
    await sleep(every);
    v = await get().catch(() => v);
  }
  return [v, Date.now() - t0];
}
const invStatus = (h: string) => call<{ status: string }>(HUB, "get_invoice", { payment_hash: h }).then((r) => r.status);
const payStatus = (h: string) => call<{ status: string; payment_preimage: string | null; failed_error: string | null }>(SPONSOR, "get_payment", { payment_hash: h });

try {
  const b0 = await sponsorChannel();
  step("sponsorBefore", { local: String(b0.local), offered: String(b0.offered) });

  // 1. pay → held
  const a = newHold(`Clink! escrow spike settle ${Date.now()}`);
  const inv = await a.create();
  step("holdInvoice", { hash: a.hash, status: await invStatus(a.hash), hashAlgorithm: inv.invoice.data.attrs.find((x: any) => "hash_algorithm" in x) });
  let t = Date.now();
  const sent = await call(SPONSOR, "send_payment", { invoice: inv.invoice_address });
  step("sendPaymentReturned", { ms: Date.now() - t, status: sent.status });
  const [st1, heldMs] = await until(() => invStatus(a.hash), (s) => s === "Received", 20_000);
  step("held", { hubStatus: st1, msFromSend: heldMs + 0, sponsorStatus: (await payStatus(a.hash)).status });
  await sleep(5000);
  const mid = await sponsorChannel();
  step("whileHeld5s", { hubStatus: await invStatus(a.hash), sponsorStatus: (await payStatus(a.hash)).status, local: String(mid.local), offered: String(mid.offered) });

  // 2. settle → sponsor Success
  t = Date.now();
  await call(HUB, "settle_invoice", { payment_hash: a.hash, payment_preimage: a.preimage });
  const settleRpcMs = Date.now() - t;
  const [p2, settleMs] = await until(() => payStatus(a.hash), (p) => p.status === "Success" || p.status === "Failed", 20_000);
  const b1 = await sponsorChannel();
  step("settled", {
    settleRpcMs,
    msToSponsorSuccess: settleMs + settleRpcMs,
    sponsorStatus: p2.status,
    preimageMatches: p2.payment_preimage === a.preimage,
    hubStatus: await invStatus(a.hash),
    sponsorLocalDelta: String(b1.local - b0.local),
    offered: String(b1.offered),
  });

  // 3. pay → held → cancel → sponsor refunded
  const c = newHold(`Clink! escrow spike cancel ${Date.now()}`);
  const inv2 = await c.create();
  await call(SPONSOR, "send_payment", { invoice: inv2.invoice_address });
  const [st3, held2] = await until(() => invStatus(c.hash), (s) => s === "Received", 20_000);
  step("held2", { hubStatus: st3, ms: held2 });
  t = Date.now();
  let cancelResult: unknown;
  try {
    cancelResult = await call(HUB, "cancel_invoice", { payment_hash: c.hash });
  } catch (e) {
    cancelResult = { error: (e as Error).message };
  }
  const cancelRpcMs = Date.now() - t;
  const [p3, cancelMs] = await until(() => payStatus(c.hash), (p) => p.status === "Success" || p.status === "Failed", 20_000);
  const b2 = await sponsorChannel();
  step("cancelledWhileHeld", {
    cancelResult: (cancelResult as any)?.status ?? cancelResult,
    cancelRpcMs,
    msToSponsorFailed: cancelMs + cancelRpcMs,
    sponsorStatus: p3.status,
    failedError: p3.failed_error,
    hubStatus: await invStatus(c.hash),
    sponsorLocalDeltaVsAfterSettle: String(b2.local - b1.local),
    offered: String(b2.offered),
  });

  // 4. cancel an Open invoice, then try to pay it
  const d = newHold(`Clink! escrow spike cancel-open ${Date.now()}`);
  const inv3 = await d.create();
  const cr = await call(HUB, "cancel_invoice", { payment_hash: d.hash });
  let payAfterCancel: unknown;
  try {
    const r = await call(SPONSOR, "send_payment", { invoice: inv3.invoice_address });
    const [p4] = await until(() => payStatus(d.hash), (p) => p.status === "Success" || p.status === "Failed", 20_000);
    payAfterCancel = { status: p4.status, error: p4.failed_error, initial: r.status };
  } catch (e) {
    payAfterCancel = { error: (e as Error).message };
  }
  step("cancelOpen", { cancelStatus: cr.status, payAfterCancel, hubStatus: await invStatus(d.hash) });

  // 5. short expiry: held past expiry
  if (!process.argv.includes("--no-expiry")) {
    const e = newHold(`Clink! escrow spike expiry ${Date.now()}`, 20);
    const inv5 = await e.create();
    await call(SPONSOR, "send_payment", { invoice: inv5.invoice_address });
    await until(() => invStatus(e.hash), (s) => s === "Received", 20_000);
    await sleep(40_000);
    const s5 = { hubStatus: await invStatus(e.hash), sponsorStatus: (await payStatus(e.hash)).status };
    let settleAfterExpiry: unknown;
    try {
      await call(HUB, "settle_invoice", { payment_hash: e.hash, payment_preimage: e.preimage });
      const [p5] = await until(() => payStatus(e.hash), (p) => p.status === "Success" || p.status === "Failed", 20_000);
      settleAfterExpiry = { sponsorStatus: p5.status, hubStatus: await invStatus(e.hash) };
    } catch (err) {
      settleAfterExpiry = { error: (err as Error).message };
      try {
        await call(HUB, "cancel_invoice", { payment_hash: e.hash });
      } catch {}
    }
    step("heldPastExpiry", { ...s5, settleAfterExpiry });
  }
  const b3 = await sponsorChannel();
  step("sponsorAfter", { local: String(b3.local), offered: String(b3.offered), totalDelta: String(b3.local - b0.local) });
} catch (e) {
  step("error", (e as Error).message);
} finally {
  save();
}
