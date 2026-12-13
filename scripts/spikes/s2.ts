// S2: a browser fiber-js node starts under cross-origin isolation, connects to the hub,
// and we can read its address. Usage: npx tsx scripts/spikes/s2.ts [slot]
import { call, hubAddr, openSpike } from "./browser.ts";

const slot = process.argv[2] ?? "p1";
const hub = await hubAddr();
console.log("hub", hub);
const t0 = Date.now();
const { browser, page } = await openSpike({ profile: slot, slot, hub: hub.addr });
const isolated = await page.evaluate(() => crossOriginIsolated);
console.log("crossOriginIsolated", isolated);
const started = await page.evaluate(() => (window as any).spike.start());
console.log("started", started, "page→node ms", Date.now() - t0);
let peers: any;
for (let i = 0; i < 30; i++) {
  peers = await call(page, "list_peers");
  if (peers.peers.some((p: any) => p.pubkey === hub.pubkey)) break;
  await new Promise((r) => setTimeout(r, 1000));
}
console.log("peers", JSON.stringify(peers));
console.log("connected-to-hub ms", Date.now() - t0);
await browser.close();
process.exit(0);
