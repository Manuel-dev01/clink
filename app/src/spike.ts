// Spike S2/S3 harness. Exposes window.spike for scripts/spikes/s3.ts (puppeteer) to drive.
// Not part of the product. Query params: ?hub=<multiaddr>&slot=<name>&rpc=<ckb rpc url>
import { startPlayerNode, type PlayerNode } from "./lib/fiberNode";

const q = new URLSearchParams(location.search);
const logEl = document.getElementById("log")!;
const log = (m: string) => {
  logEl.textContent += `\n${new Date().toISOString()} ${m}`;
  console.log(`[spike] ${m}`);
};

let node: PlayerNode | undefined;

const spike = {
  isolated: crossOriginIsolated,
  async start() {
    node = await startPlayerNode({
      hubAddr: q.get("hub")!,
      ckbRpcUrl: q.get("rpc") ?? "https://testnet.ckbapp.dev/",
      slot: q.get("slot") ?? "spike",
    });
    log(`started in ${node.bootMs} ms, pubkey ${node.pubkey}, address ${node.address}, fresh=${node.fresh}`);
    return { pubkey: node.pubkey, address: node.address, bootMs: node.bootMs, fresh: node.fresh };
  },
  call(name: string, params?: unknown) {
    if (!node) throw new Error("not started");
    return node.fiber.invokeCommand(name, params === undefined ? [] : [params]);
  },
};
(window as unknown as { spike: typeof spike }).spike = spike;
log(`crossOriginIsolated=${crossOriginIsolated}`);
