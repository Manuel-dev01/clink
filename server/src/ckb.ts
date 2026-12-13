// On-chain side: balances and batched reserve grants from the treasury key (testnet only).
import { ccc } from "@ckb-ccc/core";
import { readFileSync } from "node:fs";
import { config } from "./config.ts";

export const ckbClient = new ccc.ClientPublicTestnet({ url: config.ckbRpcServer });

let signer: ccc.SignerCkbPrivateKey | undefined;
function treasury() {
  if (!signer) {
    const hex = readFileSync(config.treasuryKeyPath, "utf8").trim();
    signer = new ccc.SignerCkbPrivateKey(ckbClient, hex.startsWith("0x") ? hex : "0x" + hex);
  }
  return signer;
}

export async function balanceOf(address: string): Promise<bigint> {
  const { script } = await ccc.Address.fromString(address, ckbClient);
  return ckbClient.getBalance([script]);
}

export async function treasuryInfo() {
  const s = treasury();
  const address = await s.getRecommendedAddress();
  return { address, balance: await s.getBalance() };
}

/**
 * One tx, one output per recipient. Resolves once the tx is committed.
 * Calls must not overlap: the indexer only sees committed cells, so a second tx built while the
 * first is pending would pick the same treasury input.
 */
export async function sendGrantTx(addresses: string[], shannonsEach: number, onSent?: (txHash: string) => void) {
  const s = treasury();
  const outputs = await Promise.all(
    addresses.map(async (a) => ({ lock: (await ccc.Address.fromString(a, ckbClient)).script, capacity: BigInt(shannonsEach) })),
  );
  const tx = ccc.Transaction.from({ outputs, outputsData: outputs.map(() => "0x") });
  await tx.completeInputsByCapacity(s);
  await tx.completeFeeBy(s, 1000);
  const txHash = await s.sendTransaction(tx);
  onSent?.(txHash);
  await ckbClient.waitTransaction(txHash, 0, 180_000, 1_000);
  return txHash;
}
