export const SHANNONS = 100_000_000;
export const ckb = (shannons: number | string | bigint | null | undefined) => {
  if (shannons == null) return "–";
  const n = typeof shannons === "string" ? Number(BigInt(shannons)) : Number(shannons);
  const v = n / SHANNONS;
  return Number.isInteger(v) ? v.toLocaleString() : v.toLocaleString(undefined, { maximumFractionDigits: 8 });
};
export const short = (h: string | null | undefined, n = 6) => (h ? `${h.slice(0, n + 2)}…${h.slice(-n)}` : "–");
export const EXPLORER = "https://testnet.explorer.nervos.org";
export const txUrl = (hash: string) => `${EXPLORER}/transaction/${hash}`;
export const addrUrl = (addr: string) => `${EXPLORER}/address/${addr}`;
/** Channel outpoint from fnn: 32-byte tx hash followed by a 4-byte little-endian index. */
export function parseOutpoint(op: string | null | undefined) {
  if (!op || op.length < 74) return null;
  const txHash = op.slice(0, 66);
  const idxHex = op.slice(66, 74);
  const index = parseInt(idxHex.match(/../g)!.reverse().join(""), 16);
  return { txHash, index };
}
export const ms = (v: number | null | undefined) => (v == null ? "–" : v < 1000 ? `${v} ms` : `${(v / 1000).toFixed(v < 10_000 ? 2 : 1)} s`);
export const pct = (v: number | null | undefined) => (v == null ? "–" : `${Math.round(v * 1000) / 10}%`);
