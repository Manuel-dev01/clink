// Player-side Fiber operations on top of the browser node.
import type { PlayerNode } from "../lib/fiberNode";

const hex = (n: number | bigint) => `0x${BigInt(n).toString(16)}`;

export interface Wallet {
  node: PlayerNode;
  hubPubkey: string;
}

/** An invoice for exactly `amount`, created on the player's own node: the receipt for one answer. */
export async function makeInvoice(w: Wallet, amount: number, description: string): Promise<string> {
  const r = await w.node.fiber.invokeCommand("new_invoice", [
    { amount: hex(amount), currency: "Fibt", description: description.slice(0, 120), expiry: hex(3600) },
  ]);
  return r.invoice_address as string;
}

export interface ChannelView {
  channelId: string;
  state: string;
  local: number; // what the player can cash out from the channel (excludes the reserve)
  outpoint: string | null;
  closeTx: string | null;
  /** Closed uncooperatively (force close), not by the player's cash-out. */
  forced: boolean;
}

export async function hubChannel(w: Wallet, includeClosed = false): Promise<ChannelView | null> {
  const r = await w.node.fiber.invokeCommand("list_channels", [{ pubkey: w.hubPubkey, include_closed: includeClosed }]);
  const chans = (r.channels ?? []) as any[];
  // Prefer an open channel; else the most recent one.
  const c = chans.find((x) => x.state?.state_name === "ChannelReady") ?? chans.sort((a, b) => Number(BigInt(b.created_at) - BigInt(a.created_at)))[0];
  if (!c) return null;
  return {
    channelId: c.channel_id,
    state: c.state?.state_name ?? "?",
    local: Number(BigInt(c.local_balance)),
    outpoint: c.channel_outpoint ?? null,
    closeTx: c.shutdown_transaction_hash ?? null,
    forced: /UNCOOPERATIVE/.test(c.state?.state_flags ?? ""),
  };
}

/**
 * Keep the node connected to the hub. The bootnode is dialled once at start; if that dial fails
 * (hub restarting, flaky mobile network) or the socket drops later, nothing redials it, and the
 * hub's open_channel fails with "Peer not found". Seen on the first VPS run: 3 bots loaded the
 * page while nginx restarted and never connected. Check every `everyMs` and redial when missing.
 */
export interface HubLink {
  stop(): void;
  /**
   * What the hub sees (from the show server's `hub_peer` message). A browser node can keep a dead
   * link in its own list_peers for ~50 s after the socket died (measured, SPIKES.md), which is
   * longer than fnn's 30 s before it force-closes a channel with an unacked payment. When the hub
   * says it doesn't see us for REMOTE_GRACE_MS while our node still lists it, drop and redial.
   */
  remote(connected: boolean): void;
}

/** Not linked for this long although we keep dialling: the hub may be holding our previous page's connection. */
const STUCK_MS = 5000;
const REMOTE_GRACE_MS = 5000;
/** The server repeats "not seen" every ~2 s while it lasts; older than this, it has stopped. */
const REMOTE_FRESH_MS = 4500;

export function keepHubLink(w: Wallet, hubAddr: string, onChange?: (up: boolean) => void, onStuck?: () => void, everyMs = 5000): HubLink {
  let lastCheck = 0;
  let lastDial = 0;
  let downSince = 0;
  let last: boolean | undefined;
  let busy = false;
  let remoteDownSince: number | null = null;
  let lastRemoteFalse = 0;
  let stopped = false;
  const isListed = async () => {
    const r = await w.node.fiber.invokeCommand("list_peers", []);
    return ((r?.peers ?? []) as { pubkey: string }[]).some((p) => p.pubkey === w.hubPubkey);
  };
  const tick = async () => {
    if (busy || stopped) return;
    if (last && remoteDownSince == null && Date.now() - lastCheck < everyMs) return; // linked: look less often
    busy = true;
    lastCheck = Date.now();
    try {
      let listed = await isListed();
      if (listed && !last) {
        // A connection the hub is about to refuse shows up for a moment: count it only if it lasts.
        await new Promise((r) => setTimeout(r, 500));
        listed = await isListed();
      }
      // Act only while the server is still saying "not seen": never relink on a stale report.
      if (Date.now() - lastRemoteFalse > REMOTE_FRESH_MS) remoteDownSince = null;
      const stale = listed && remoteDownSince != null && Date.now() - remoteDownSince >= REMOTE_GRACE_MS;
      const up = listed && !stale;
      if (up !== last) onChange?.(up);
      last = up;
      if (stale) {
        await w.node.fiber.invokeCommand("disconnect_peer", [{ pubkey: w.hubPubkey }]).catch(() => {});
        remoteDownSince = Date.now(); // give the redial a full grace period before judging again
      }
      if (listed) downSince = 0;
      else downSince ||= Date.now();
      if ((!listed || stale) && Date.now() - lastDial >= everyMs - 500) {
        if (downSince && Date.now() - downSince >= STUCK_MS) {
          onStuck?.();
          await new Promise((r) => setTimeout(r, 1000)); // time for the hub to let go of the old connection
        }
        lastDial = Date.now();
        await w.node.fiber.invokeCommand("connect_peer", [{ address: hubAddr }]).catch(() => {});
      }
    } catch {
      /* node busy; try next tick */
    } finally {
      busy = false;
    }
  };
  const id = setInterval(tick, 1000);
  tick();
  return {
    stop() {
      stopped = true;
      clearInterval(id);
    },
    remote(connected) {
      if (connected) remoteDownSince = null;
      else lastRemoteFalse = Date.now();
      if (!connected && remoteDownSince == null) {
        remoteDownSince = Date.now();
        setTimeout(tick, REMOTE_GRACE_MS + 100);
      }
    },
  };
}

/** Cooperative close: winnings + the 100 CKB reserve go to the player's own address. */
export async function cashOut(w: Wallet, channelId: string) {
  const lock = { code_hash: (w.node.lockScript as any).codeHash, hash_type: (w.node.lockScript as any).hashType, args: (w.node.lockScript as any).args };
  await w.node.fiber.invokeCommand("shutdown_channel", [{ channel_id: channelId, close_script: lock, fee_rate: "0x3e8" }]);
}

/**
 * Abandon our own half-open channels left by earlier failed attempts (e.g. the hub gave up and
 * abandoned its side). Left alone, they keep the grant cell reserved for a funding tx that will
 * never happen, and the next open fails with "Funding transaction aborted".
 */
export async function abandonStaleOpens(w: Wallet, olderThanMs = 90_000): Promise<number> {
  const r = await w.node.fiber.invokeCommand("list_channels", [{ only_pending: true }]);
  let n = 0;
  for (const c of (r.channels ?? []) as any[]) {
    const name = c.state?.state_name;
    if (name === "ChannelReady" || name === "Closed" || name === "AwaitingChannelReady") continue;
    if (Date.now() - Number(BigInt(c.created_at)) < olderThanMs) continue;
    try {
      await w.node.fiber.invokeCommand("abandon_channel", [{ channel_id: c.channel_id }]);
      n++;
    } catch {
      /* already gone, or past the point where it can be abandoned */
    }
  }
  return n;
}
