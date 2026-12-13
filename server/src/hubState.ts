// A cached view of the hub's peers and channels, refreshed every 2 s with one list_peers and
// one list_channels call (instead of one call per player).
import { hub, type Channel } from "./hub.ts";

export const hubState = {
  pubkey: "",
  peers: new Set<string>(),
  /** All open (not closed) channels, grouped by counterparty pubkey. */
  channels: new Map<string, Channel[]>(),
  updatedAt: 0,
  ok: false,
  error: "" as string,
};

export function readyChannel(pubkey: string): Channel | undefined {
  return hubState.channels.get(pubkey)?.find((c) => c.state.state_name === "ChannelReady");
}

export async function refreshHubState() {
  try {
    const [peers, chans] = await Promise.all([hub.listPeers(), hub.listChannels()]);
    hubState.peers = new Set(peers.peers.map((p) => p.pubkey));
    const m = new Map<string, Channel[]>();
    for (const c of chans.channels) {
      const list = m.get(c.pubkey) ?? [];
      list.push(c);
      m.set(c.pubkey, list);
    }
    hubState.channels = m;
    hubState.updatedAt = Date.now();
    hubState.ok = true;
    hubState.error = "";
  } catch (e) {
    hubState.ok = false;
    hubState.error = (e as Error).message;
  }
}

export async function startHubState() {
  hubState.pubkey = (await hub.nodeInfo()).pubkey;
  await refreshHubState();
  setInterval(refreshHubState, 2000).unref();
}
