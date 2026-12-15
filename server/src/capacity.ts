// How much the wallets behind the shows can still do, for /api/health: an uptime check can warn before
// new players can't be set up or prize pools stop locking. Read at most once a minute.
import { ccc } from "@ckb-ccc/core";
import { config } from "./config.ts";
import { ckbClient, treasuryInfo } from "./ckb.ts";
import { hub, sponsorNode } from "./hub.ts";

export interface Capacity {
  /** New players the hub (one channel each) and the treasury (one grant each) can still pay for. */
  newPlayers: number | null;
  /** Questions at the default prize (10 CKB) whose pool the demo sponsor can still lock. Null without it. */
  paidQuestions: number | null;
}

export function capacityFrom(b: { hub: bigint; treasury: bigint; sponsor: bigint | null }): Capacity {
  const channel = BigInt(config.channelShannons);
  const grant = BigInt(config.grantShannons);
  const tranche = BigInt(config.escrowTrancheShannons || 10 * 1e8 * config.escrowCoverWinners);
  const players = b.hub / channel < b.treasury / grant ? b.hub / channel : b.treasury / grant;
  return { newPlayers: Number(players), paidQuestions: b.sponsor == null ? null : Number(b.sponsor / tranche) };
}

async function read(): Promise<Capacity> {
  const { default_funding_lock_script: s } = await hub.nodeInfo();
  const lock = ccc.Script.from({ codeHash: s.code_hash, hashType: s.hash_type as ccc.HashTypeLike, args: s.args });
  const usesSponsor = config.escrow && config.sponsorAutopay;
  const [hubBalance, treasury, channels] = await Promise.all([ckbClient.getBalance([lock]), treasuryInfo(), usesSponsor ? sponsorNode.listChannels() : null]);
  const sponsor = channels && channels.channels.filter((c) => c.state.state_name === "ChannelReady").reduce((a, c) => a + BigInt(c.local_balance), 0n);
  return capacityFrom({ hub: hubBalance, treasury: treasury.balance, sponsor });
}

let last: { at: number; value: Promise<Capacity> } | null = null;
export function capacity(): Promise<Capacity> {
  if (!last || Date.now() - last.at > 60_000) last = { at: Date.now(), value: read().catch(() => ({ newPlayers: null, paidQuestions: null })) };
  return last.value;
}
