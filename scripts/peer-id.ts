// Derive a Fiber (tentacle) peer id from a node's secp256k1 pubkey.
// tentacle: PeerId = multihash(sha2-256, sha256(compressed pubkey)), base58btc => "Qm..."
// Usage: npx tsx scripts/peer-id.ts <pubkey-hex>   (or no arg: ask the local hub)
import { createHash } from "node:crypto";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function base58(bytes: Uint8Array): string {
  let n = BigInt("0x" + Buffer.from(bytes).toString("hex"));
  let out = "";
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = "1" + out;
  }
  return out;
}

export function peerIdFromPubkey(pubkeyHex: string): string {
  const pk = Buffer.from(pubkeyHex.replace(/^0x/, ""), "hex");
  const digest = createHash("sha256").update(pk).digest();
  return base58(Buffer.concat([Buffer.from([0x12, 0x20]), digest]));
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, "/")}` || process.argv[1]?.endsWith("peer-id.ts")) {
  let pk = process.argv[2];
  if (!pk) {
    const r = await fetch("http://127.0.0.1:8227", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "node_info", params: [] }),
    }).then((r) => r.json());
    pk = r.result.pubkey;
  }
  console.log(peerIdFromPubkey(pk!));
}
