// S4: N browser nodes (tabs in one headless Chrome), one batched grant tx,
// N parallel open_channel calls from the hub, then N parallel invoice payouts.
// Usage: npx tsx scripts/spikes/s4.ts <N> <runTag>
// Re-running with the same runTag reuses the wallets; players that already hold >= 162 CKB
// are not granted again, and players with a ready channel are not opened again.
import { ccc } from "@ckb-ccc/core";
import puppeteer, { type Page } from "puppeteer-core";
import { appendFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { APP, CHROME, hubAddr, rpc } from "./browser.ts";
import { sendGrants } from "../lib/grant.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const N = Number(process.argv[2] ?? 10);
const tag = process.argv[3] ?? "s4";
const GRANT = 162n;
const CHANNEL_CKB = 400n;
const S = 100_000_000n;
const hex = (n: bigint) => `0x${n.toString(16)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] : null;
};
const result: Record<string, unknown> = { at: new Date().toISOString(), N, tag };
const step = (k: string, v: unknown) => {
  result[k] = v;
  console.log(`== ${k}:`, typeof v === "object" ? JSON.stringify(v) : v);
};

const client = new ccc.ClientPublicTestnet();
const hub = await hubAddr();
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  userDataDir: resolve(ROOT, ".local/chrome", tag),
  args: ["--no-first-run", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"],
});
const call = (page: Page, name: string, params?: unknown) =>
  page.evaluate((n, p) => (window as any).spike.call(n, p), name, params as any);

try {
  // 1. start N nodes
  const t0 = Date.now();
  const players = await Promise.all(
    Array.from({ length: N }, async (_, i) => {
      const slot = `${tag}-${i}`;
      const page = await browser.newPage();
      page.on("console", (m) => {
        if (m.type() === "error" && !m.text().includes("404")) console.log(`  [${slot}] ${m.text().slice(0, 300)}`);
      });
      await page.goto(`${APP}/spike.html?slot=${slot}&hub=${encodeURIComponent(hub.addr)}`);
      await page.waitForFunction(() => (window as any).spike);
      const info = await page.evaluate(() => (window as any).spike.start());
      return { slot, page, ...info };
    }),
  );
  step("boot", { allReadyMs: Date.now() - t0, bootMs: players.map((p) => p.bootMs) });

  // 2. one batched grant for players that need it
  const needGrant: typeof players = [];
  for (const p of players) {
    const lock = (await ccc.Address.fromString(p.address, client)).script;
    const bal = await client.getBalance([lock]);
    if (bal < GRANT * S) needGrant.push(p);
  }
  if (needGrant.length) {
    const g = await sendGrants(client, needGrant.map((p) => ({ address: p.address, ckb: GRANT.toString() })));
    step("grant", { ...g, outputs: needGrant.length });
  }

  // wait for the hub to see all peers
  for (let i = 0; i < 30; i++) {
    const peers = new Set((await rpc("list_peers")).peers.map((p: any) => p.pubkey));
    if (players.every((p) => peers.has(p.pubkey))) break;
    await sleep(1000);
  }

  // 3. parallel opens
  const ready = new Map<string, any>();
  for (const p of players) {
    const ch = (await rpc("list_channels", { pubkey: p.pubkey })).channels.find((c: any) => c.state?.state_name === "ChannelReady");
    if (ch) ready.set(p.pubkey, ch);
  }
  const toOpen = players.filter((p) => !ready.has(p.pubkey));
  const tOpen = Date.now();
  const openRes = await Promise.allSettled(
    toOpen.map((p) => rpc("open_channel", { pubkey: p.pubkey, funding_amount: hex(CHANNEL_CKB * S), public: false, one_way: true })),
  );
  step("openCalls", openRes.map((r) => (r.status === "fulfilled" ? "ok" : String(r.reason).slice(0, 200))));
  const readyAt: Record<string, number> = {};
  const gone: Record<string, number> = {};
  const seen = new Set<string>();
  for (let i = 0; i < 300 && toOpen.some((p) => !readyAt[p.pubkey] && !gone[p.pubkey]); i++) {
    for (const p of toOpen) {
      if (readyAt[p.pubkey] || gone[p.pubkey]) continue;
      const { channels } = await rpc("list_channels", { pubkey: p.pubkey });
      const ch = channels[0];
      if (ch) seen.add(p.pubkey);
      if (ch?.state?.state_name === "ChannelReady") {
        readyAt[p.pubkey] = Date.now() - tOpen;
        ready.set(p.pubkey, ch);
      } else if (!ch && seen.has(p.pubkey)) {
        gone[p.pubkey] = Date.now() - tOpen; // the attempt was dropped (e.g. funding failed)
      }
    }
    await sleep(2000);
  }
  const rt = Object.values(readyAt);
  step("opens", { attempted: toOpen.length, ready: rt.length, dropped: Object.keys(gone).length, stillPending: toOpen.length - rt.length - Object.keys(gone).length, p50: pct(rt, 50), p95: pct(rt, 95), max: rt.length ? Math.max(...rt) : null, readyMs: rt.sort((a, b) => a - b) });

  // 4. parallel payouts to every ready player
  const payable = players.filter((p) => ready.has(p.pubkey));
  const invoices = await Promise.all(payable.map((p) => call(p.page, "new_invoice", { amount: hex(10n * S), currency: "Fibt", description: `s4 ${p.slot}`, expiry: "0xe10" })));
  const tPay = Date.now();
  const pays = await Promise.all(
    invoices.map(async (inv) => {
      const t = Date.now();
      try {
        let pay = await rpc("send_payment", { invoice: inv.invoice_address });
        while (pay.status === "Created" || pay.status === "Inflight") {
          await sleep(100);
          pay = await rpc("get_payment", { payment_hash: pay.payment_hash });
        }
        return { status: pay.status, ms: Date.now() - t, err: pay.failed_error };
      } catch (e) {
        return { status: "Error", ms: Date.now() - t, err: String(e).slice(0, 200) };
      }
    }),
  );
  const ok = pays.filter((p) => p.status === "Success").map((p) => p.ms);
  step("payouts", { attempted: pays.length, success: ok.length, wallMs: Date.now() - tPay, p50: pct(ok, 50), p95: pct(ok, 95), failures: pays.filter((p) => p.status !== "Success") });
} catch (e) {
  step("error", String(e).slice(0, 500));
} finally {
  mkdirSync(resolve(ROOT, "spikes/results"), { recursive: true });
  appendFileSync(resolve(ROOT, "spikes/results/s4.jsonl"), JSON.stringify(result) + "\n");
  await browser.close();
  process.exit(0);
}
