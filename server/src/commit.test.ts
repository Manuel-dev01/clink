import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { canonical, commitment, validateQuestions } from "./commit.ts";

test("canonical JSON sorts keys and has no whitespace", () => {
  assert.equal(canonical({ b: 1, a: [{ d: "x", c: true }] }), '{"a":[{"c":true,"d":"x"}],"b":1}');
});

test("commitment = sha256(canonical || salt bytes)", () => {
  const qs = validateQuestions([{ text: "2+2?", choices: ["3", "4"], answer: 1 }]);
  const salt = "00".repeat(31) + "01";
  const expected = createHash("sha256")
    .update('[{"answer":1,"choices":["3","4"],"text":"2+2?"}]')
    .update(Buffer.from(salt, "hex"))
    .digest("hex");
  assert.equal(commitment(qs, salt), expected);
});

test("changing the answer changes the commitment", () => {
  const salt = "ab".repeat(32);
  const a = commitment(validateQuestions([{ text: "q", choices: ["x", "y"], answer: 0 }]), salt);
  const b = commitment(validateQuestions([{ text: "q", choices: ["x", "y"], answer: 1 }]), salt);
  assert.notEqual(a, b);
});

test("rejects bad question sets", () => {
  assert.throws(() => validateQuestions([]));
  assert.throws(() => validateQuestions([{ text: "q", choices: ["only one"], answer: 0 }]));
  assert.throws(() => validateQuestions([{ text: "q", choices: ["a", "b"], answer: 2 }]));
});
