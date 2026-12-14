// A cached view of the hub's peers and channels, refreshed every 2 s with one list_peers and
// one list_channels call (instead of one call per player).
import { hub, type Channel } from "./hub.ts";
import { notify, registry } from "./notify.ts";

export const hubState = {
  pubkey: "",
  peers: new Set<string>(),
  /** All open (not closed) channels, grouped by counterparty pubkey. */
  channels: new Map<string, Channel[]>(),
  updatedAt: 0,
  ok: false,
  error: "" as string,
  /**
   * The hub's channel-accept settings from node_info (shannons; null = not reported). A sponsor who
   * opens a channel from the browser needs them: fnn auto-accepts an inbound open when the opener's
   * funding minus the opener's reserve is >= acceptMin (docs/ARCHITECTURE.md §5).
   */
  acceptMin: null as number | null,
  acceptFunding: null as number | null,
};

/** node_info's auto-accept fields (hex u64) as shannons; null when missing or malformed. */
export function acceptSettings(info: { open_channel_auto_accept_min_ckb_funding_amount?: string; auto_accept_channel_ckb_funding_amount?: string }) {
  const num = (h: string | undefined) => (typeof h === "string" && /^0x[0-9a-f]+$/i.test(h) ? Number(BigInt(h)) : null);
  return { acceptMin: num(info.open_channel_auto_accept_min_ckb_funding_amount), acceptFunding: num(info.auto_accept_channel_ckb_funding_amount) };
}

export function readyChannel(pubkey: string): Channel | undefined {
  return hubState.channels.get(pubkey)?.find((c) => c.state.state_name === "ChannelReady");
}

export async function refreshHubState() {
  try {
    const [peers, chans] = await Promise.all([hub.listPeers(), hub.listChannels()]);
    const before = hubState.ok ? hubState.peers : null;
    hubState.peers = new Set(peers.peers.map((p) => p.pubkey));
    // Tell players whether the hub sees their node: "false" on every refresh while it doesn't (for
    // players connected to the show server), "true" once when it does again. A browser node can
    // keep a dead hub link in its list_peers for ~50 s (SPIKES.md), so the app relinks on this
    // signal instead of waiting for its own node to notice.
    for (const pk of registry.onlinePlayers()) if (!hubState.peers.has(pk)) notify.player(pk, { t: "hub_peer", connected: false });
    for (const pk of hubState.peers) if (!before?.has(pk)) notify.player(pk, { t: "hub_peer", connected: true }); // all, after an outage
    const m = new Map<string, Channel[]>();
    for (const c of chans.channels) {
      const list = m.get(c.pubkey) ?? [];
      list.push(c);
      m.set(c.pubkey, list);
    }
    hubState.channels = m;
    hubState.updatedAt = Date.now();
    if (!hubState.ok) notify.everyone({ t: "hub_ok", ok: true });
    hubState.ok = true;
    hubState.error = "";
  } catch (e) {
    if (hubState.ok) notify.everyone({ t: "hub_ok", ok: false });
    hubState.ok = false;
    hubState.error = (e as Error).message;
  }
}

export async function startHubState() {
  const info = await hub.nodeInfo();
  hubState.pubkey = info.pubkey;
  Object.assign(hubState, acceptSettings(info));
  await refreshHubState();
  setInterval(refreshHubState, 2000).unref();
}
