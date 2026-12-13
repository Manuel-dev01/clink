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
  };
}

/**
 * Keep the node connected to the hub. The bootnode is dialled once at start; if that dial fails
 * (hub restarting, flaky mobile network) or the socket drops later, nothing redials it, and the
 * hub's open_channel fails with "Peer not found". Seen on the first VPS run: 3 bots loaded the
 * page while nginx restarted and never connected. Check every `everyMs` and redial when missing.
 */
export function keepHubLink(w: Wallet, hubAddr: string, onChange?: (up: boolean) => void, everyMs = 5000): () => void {
  let last: boolean | undefined;
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const r = await w.node.fiber.invokeCommand("list_peers", []);
      const up = ((r?.peers ?? []) as { pubkey: string }[]).some((p) => p.pubkey === w.hubPubkey);
      if (up !== last) onChange?.(up);
      last = up;
      if (!up) await w.node.fiber.invokeCommand("connect_peer", [{ address: hubAddr }]).catch(() => {});
    } catch {
      /* node busy; try next tick */
    } finally {
      busy = false;
    }
  };
  const id = setInterval(tick, everyMs);
  tick();
  return () => clearInterval(id);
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
