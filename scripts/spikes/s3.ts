// S3: grant → one-way channel → invoice payout → keysend → reverse payment (must fail) → cooperative close.
// Usage: npx tsx scripts/spikes/s3.ts <grantCkb> <slot> [--two-way] [--no-close]
// Every timing printed here is measured; results are appended to spikes/results/s3.jsonl.
import { ccc } from "@ckb-ccc/core";
import { appendFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { call, hubAddr, openSpike, rpc } from "./browser.ts";
import { sendGrants } from "../lib/grant.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const grantCkb = process.argv[2] ?? "101";
const slot = process.argv[3] ?? `g${grantCkb}-${Date.now().toString(36)}`;
const oneWay = !process.argv.includes("--two-way");
const doClose = !process.argv.includes("--no-close");
const CHANNEL_CKB = 400n;
const S = 100_000_000n;
const hex = (n: bigint) => `0x${n.toString(16)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const result: Record<string, unknown> = { at: new Date().toISOString(), grantCkb, slot, oneWay };
const save = () => {
  mkdirSync(resolve(ROOT, "spikes/results"), { recursive: true });
  appendFileSync(resolve(ROOT, "spikes/results/s3.jsonl"), JSON.stringify(result) + "\n");
};
const step = (k: string, v: unknown) => {
  result[k] = v;
  console.log(`== ${k}:`, typeof v === "object" ? JSON.stringify(v) : v);
};

const client = new ccc.ClientPublicTestnet();
const hub = await hubAddr();
const t0 = Date.now();
const { browser, page } = await openSpike({ profile: slot, slot, hub: hub.addr });
try {
  const player = await page.evaluate(() => (window as any).spike.start());
  step("player", { ...player, pageToNodeMs: Date.now() - t0 });

  // wait for the hub to see the player as a peer
  for (let i = 0; i < 30; i++) {
    const peers = await rpc("list_peers");
    if (peers.peers.some((p: any) => p.pubkey === player.pubkey)) break;
    await sleep(1000);
  }

  // Reuse a ready channel from an earlier run of the same slot (skips grant + open).
  const existing = (await rpc("list_channels", { pubkey: player.pubkey })).channels.find((c: any) => c.state?.state_name === "ChannelReady");
  let hubCh: any = existing;
  if (!existing) {
  // 1. grant
  const grant = await sendGrants(client, [{ address: player.address, ckb: grantCkb }]);
  step("grant", grant);

  // 2. open channel from the hub
  const tOpen = Date.now();
  let openErr: string | undefined;
  try {
    const r = await rpc("open_channel", { pubkey: player.pubkey, funding_amount: hex(CHANNEL_CKB * S), public: false, one_way: oneWay });
    step("open_channel", r);
  } catch (e) {
    openErr = String(e);
    step("open_channel_error", openErr);
  }

  let lastState = "";
  for (let i = 0; i < 240 && !openErr; i++) {
    const { channels } = await rpc("list_channels", { pubkey: player.pubkey, include_closed: true });
    hubCh = channels[0];
    const st = hubCh ? JSON.stringify(hubCh.state) : "none";
    if (st !== lastState) {
      console.log(`  +${Date.now() - tOpen}ms hub channel state ${st}${hubCh?.failure_detail ? " " + hubCh.failure_detail : ""}`);
      lastState = st;
    }
    if (hubCh?.state?.state_name === "ChannelReady") break;
    if (hubCh?.failure_detail || hubCh?.state?.state_name === "Closed") break;
    await sleep(1000);
  }
  step("openToReadyMs", hubCh?.state?.state_name === "ChannelReady" ? Date.now() - tOpen : null);
  step("hubChannel", hubCh && { id: hubCh.channel_id, outpoint: hubCh.channel_outpoint, state: hubCh.state, is_one_way: hubCh.is_one_way, is_acceptor: hubCh.is_acceptor, local: hubCh.local_balance, remote: hubCh.remote_balance, failure: hubCh.failure_detail });
  const pList = await call(page, "list_channels", { pubkey: hub.pubkey, include_closed: true });
  const pc = pList.channels[0];
  step("playerChannel", pc && { state: pc.state, is_one_way: pc.is_one_way, is_acceptor: pc.is_acceptor, local: pc.local_balance, remote: pc.remote_balance, failure: pc.failure_detail });
  if (hubCh?.state?.state_name !== "ChannelReady") throw new Error("channel not ready");
  } else {
    step("reusedChannel", existing.channel_id);
  }

  // 3. invoice payout
  const inv = await call(page, "new_invoice", { amount: hex(10n * S), currency: "Fibt", description: "clink spike q1", expiry: "0xe10" });
  const tPay = Date.now();
  let pay = await rpc("send_payment", { invoice: inv.invoice_address });
  while (pay.status === "Created" || pay.status === "Inflight") {
    await sleep(100);
    pay = await rpc("get_payment", { payment_hash: pay.payment_hash });
  }
  step("invoicePayout", { status: pay.status, latencyMs: Date.now() - tPay, fee: pay.fee, hasPreimage: !!pay.payment_preimage, failed: pay.failed_error });
  const pInv = await call(page, "get_invoice", { payment_hash: pay.payment_hash });
  step("playerInvoiceStatus", pInv.status);

  // 4. keysend
  const tKs = Date.now();
  let ks = await rpc("send_payment", { target_pubkey: player.pubkey, amount: hex(5n * S), keysend: true, custom_records: { "0x1000": "0x6762616d" } });
  while (ks.status === "Created" || ks.status === "Inflight") {
    await sleep(100);
    ks = await rpc("get_payment", { payment_hash: ks.payment_hash });
  }
  step("keysend", { status: ks.status, latencyMs: Date.now() - tKs, failed: ks.failed_error });

  // 5. reverse payment (player → hub) should fail on a one-way channel
  const hubInv = await rpc("new_invoice", { amount: hex(1n * S), currency: "Fibt", description: "reverse" });
  try {
    let rv = await call(page, "send_payment", { invoice: hubInv.invoice_address });
    for (let i = 0; i < 50 && (rv.status === "Created" || rv.status === "Inflight"); i++) {
      await sleep(200);
      rv = await call(page, "get_payment", { payment_hash: rv.payment_hash });
    }
    step("reversePayment", { status: rv.status, failed: rv.failed_error });
  } catch (e) {
    step("reversePayment", { error: String(e).slice(0, 300) });
  }

  const after = (await call(page, "list_channels", { pubkey: hub.pubkey })).channels[0];
  step("playerBalanceAfter", { local: after.local_balance, remote: after.remote_balance });

  // 6. cooperative close initiated by the player
  if (doClose) {
    const tClose = Date.now();
    const player0 = await page.evaluate(() => (window as any).spike.call("node_info"));
    await call(page, "shutdown_channel", { channel_id: after.channel_id, close_script: player0.default_funding_lock_script, fee_rate: "0x3e8" });
    let ch: any;
    for (let i = 0; i < 300; i++) {
      ch = (await rpc("list_channels", { pubkey: player.pubkey, include_closed: true })).channels.find((c: any) => c.channel_id === hubCh.channel_id);
      if (ch?.state?.state_name === "Closed") break;
      await sleep(1000);
    }
    step("close", { state: ch?.state, shutdownTx: ch?.shutdown_transaction_hash, ms: Date.now() - tClose });
    if (ch?.shutdown_transaction_hash) {
      await client.waitTransaction(ch.shutdown_transaction_hash, 0, 180_000, 2_000);
      const tx = await client.getTransaction(ch.shutdown_transaction_hash);
      const playerLock = (await ccc.Address.fromString(player.address, client)).script;
      step("closeOutputs", tx?.transaction.outputs.map((o) => ({ capacity: ccc.fixedPointToString(o.capacity), toPlayer: o.lock.eq(playerLock) })));
      step("closeCommittedMs", Date.now() - tClose);
    }
  }
} catch (e) {
  step("error", String(e).slice(0, 500));
} finally {
  save();
  await browser.close();
  process.exit(0);
}
