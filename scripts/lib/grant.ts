// Batched reserve grants: one on-chain tx from the treasury key with one output per player.
import { ccc } from "@ckb-ccc/core";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");

export function treasurySigner(client: ccc.Client): ccc.SignerCkbPrivateKey {
  const hex = readFileSync(resolve(ROOT, ".local/nodes/treasury/ckb/key"), "utf8").trim();
  return new ccc.SignerCkbPrivateKey(client, "0x" + hex);
}

export interface GrantResult {
  txHash: string;
  sentAt: number;
  committedAt: number;
  committedMs: number;
}

/** Send `ckb` to each address in one tx and wait until it is committed. */
export async function sendGrants(
  client: ccc.Client,
  recipients: { address: string; ckb: string }[],
  feeRate = 1000,
): Promise<GrantResult> {
  const signer = treasurySigner(client);
  const outputs = await Promise.all(
    recipients.map(async (r) => ({
      lock: (await ccc.Address.fromString(r.address, client)).script,
      capacity: ccc.fixedPointFrom(r.ckb),
    })),
  );
  const tx = ccc.Transaction.from({ outputs, outputsData: outputs.map(() => "0x") });
  await tx.completeInputsByCapacity(signer);
  await tx.completeFeeBy(signer, feeRate);
  const sentAt = Date.now();
  const txHash = await signer.sendTransaction(tx);
  await client.waitTransaction(txHash, 0, 180_000, 1_000);
  const committedAt = Date.now();
  return { txHash, sentAt, committedAt, committedMs: committedAt - sentAt };
}
