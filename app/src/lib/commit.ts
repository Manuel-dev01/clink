// Browser-side check of the show's commitment. Mirrors server/src/commit.ts exactly:
//   sha256( utf8(canonical_json(questions)) || salt_bytes )
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .filter((k) => o[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

const fromHex = (h: string) => new Uint8Array(h.match(/../g)!.map((b) => parseInt(b, 16)));
const toHex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

export async function computeCommitment(questions: unknown, saltHex: string): Promise<string> {
  const a = new TextEncoder().encode(canonical(questions));
  const b = fromHex(saltHex);
  const buf = new Uint8Array(a.length + b.length);
  buf.set(a);
  buf.set(b, a.length);
  return toHex(await crypto.subtle.digest("SHA-256", buf));
}
