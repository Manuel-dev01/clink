// Commit–reveal for the answer key.
//   commitment = sha256( utf8(canonical(questions)) || salt )
// canonical() is JSON with object keys sorted and no whitespace. The proof page recomputes
// the same thing in the browser (app/src/lib/commit.ts) once the salt and key are revealed.
import { createHash, randomBytes } from "node:crypto";

export interface Question {
  text: string;
  choices: string[];
  answer: number; // index into choices
}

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

export function commitment(questions: Question[], saltHex: string): string {
  return createHash("sha256")
    .update(Buffer.from(canonical(questions), "utf8"))
    .update(Buffer.from(saltHex, "hex"))
    .digest("hex");
}

export const newSalt = () => randomBytes(32).toString("hex");

export function validateQuestions(raw: unknown): Question[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error("questions must be a non-empty array");
  return raw.map((q, i) => {
    const { text, choices, answer } = q as Question;
    if (typeof text !== "string" || !text.trim()) throw new Error(`question ${i + 1}: text missing`);
    if (!Array.isArray(choices) || choices.length < 2 || choices.length > 4 || choices.some((c) => typeof c !== "string"))
      throw new Error(`question ${i + 1}: needs 2–4 string choices`);
    if (!Number.isInteger(answer) || answer < 0 || answer >= choices.length) throw new Error(`question ${i + 1}: bad answer index`);
    return { text: text.trim(), choices: choices.map((c) => c.trim()), answer };
  });
}
