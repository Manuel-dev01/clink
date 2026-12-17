// Starts the player's Fiber node (fiber-js 0.10.1) inside the browser.
//
// The node's only bootnode is the Clink! hub. It auto-accepts the hub's channel and
// contributes exactly the channel reserve from the reserve grant the hub sent first
// (docs/ARCHITECTURE.md §9.1).
import { Fiber } from "@nervosnetwork/fiber-js";
import { ccc } from "@ckb-ccc/core";
import { parseDocument } from "yaml";
import { loadOrCreateKeys } from "./keystore";

export const SHANNONS = 100_000_000n;
export const hex = (n: bigint) => `0x${n.toString(16)}` as `0x${string}`;

/**
 * The acceptor's reserve for a CKB channel with a secp256k1 (20-byte args) shutdown script:
 * occupied capacity of the closing cell with args padded to the 58-byte commitment-lock args
 * (8 + 32 + 1 + 58 = 99 CKB) plus DEFAULT_MIN_SHUTDOWN_FEE (1 CKB).
 * fiber-lib channel.rs: get_funding_and_reserved_amount / reserved_capacity / occupied_capacity.
 */
export const RESERVE_CKB = 100n;

export interface NodeOptions {
  hubAddr: string; // e.g. /dns4/hub.example/tcp/443/wss/p2p/Qm...
  ckbRpcUrl: string;
  slot?: string; // separates wallets (and IndexedDB prefixes) on one origin
  /**
   * Auto-accept threshold, in CKB. fnn compares it with the OpenChannel message's funding_amount,
   * which is the opener's funding MINUS its own 100 CKB reserve (fnn v0.10.1: channel.rs:5560
   * `funding_amount: channel.to_local_amount`; inline check at network.rs:1776-1778). So for a 400 CKB
   * channel the acceptor sees 300: pass (channel size − RESERVE_CKB), not the channel size.
   */
  minChannelCkb?: bigint;
  /**
   * false = never auto-accept an inbound channel (auto_accept_channel_ckb_funding_amount = 0; fnn
   * auto-accepts only when it is > 0, ARCHITECTURE.md §9.2). For a wallet that only opens channels,
   * like the sponsor's (/sponsor/:id): its funds must not go into an unexpected inbound channel.
   * Default (undefined / true): the player's auto-accept, unchanged.
   */
  acceptChannels?: boolean;
  logLevel?: "trace" | "debug" | "info" | "error";
}

export interface PlayerNode {
  fiber: Fiber;
  pubkey: string;
  address: string; // CKB testnet address the grant is sent to
  lockScript: ccc.ScriptLike;
  fresh: boolean;
  bootMs: number;
}

export function buildConfig(fiber: Fiber, o: NodeOptions): string {
  const doc = parseDocument(fiber.getDefaultConfig("testnet", o.ckbRpcUrl), { schema: "failsafe" });
  // Browser nodes cannot listen; the field only exists to reuse the native config shape.
  doc.setIn(["fiber", "listening_addr"], "/ip4/127.0.0.1/tcp/8228");
  doc.setIn(["fiber", "bootnode_addrs"], [o.hubAddr]);
  doc.setIn(["fiber", "announce_listening_addr"], "false");
  if (o.acceptChannels === false) {
    doc.setIn(["fiber", "auto_accept_channel_ckb_funding_amount"], "0");
    return doc.toString({ lineWidth: 0 });
  }
  // Auto-accept the hub's prize channel, paying only the reserve from our grant.
  doc.setIn(["fiber", "auto_accept_channel_ckb_funding_amount"], String(RESERVE_CKB * SHANNONS));
  doc.setIn(
    ["fiber", "open_channel_auto_accept_min_ckb_funding_amount"],
    String((o.minChannelCkb ?? 200n) * SHANNONS),
  );
  return doc.toString({ lineWidth: 0 });
}

export async function startPlayerNode(o: NodeOptions): Promise<PlayerNode> {
  if (!crossOriginIsolated) {
    throw new Error("This page is not cross-origin isolated; the Fiber node cannot start here.");
  }
  const t0 = performance.now();
  const slot = o.slot ?? "default";
  const { keys, fresh } = await loadOrCreateKeys(slot);
  const fiber = new Fiber();
  const config = buildConfig(fiber, o);
  await fiber.start(config, keys.fiberKey, keys.ckbKey, undefined, o.logLevel ?? "info", `gbam-testnet-${slot}`);
  const info = await fiber.nodeInfo();
  // RPC scripts are snake_case; ccc wants camelCase.
  const raw = info.default_funding_lock_script as unknown as { code_hash: string; hash_type: string; args: string };
  const lockScript: ccc.ScriptLike = {
    codeHash: raw.code_hash,
    hashType: raw.hash_type as ccc.HashTypeLike,
    args: raw.args,
  };
  const address = ccc.Address.from({ script: lockScript, prefix: "ckt" }).toString();
  return { fiber, pubkey: info.pubkey, address, lockScript, fresh, bootMs: Math.round(performance.now() - t0) };
}
