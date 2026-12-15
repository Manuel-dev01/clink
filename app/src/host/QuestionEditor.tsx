// Write the questions in a form: text, 2 to 4 answers, and which one is right.
import { useId } from "react";
import { Shape } from "../lib/brand";

export interface DraftQ {
  text: string;
  choices: string[]; // always 4 boxes; blank ones are left out
  answer: number; // index into the 4 boxes, -1 = not marked yet
}

export const blankQ = (): DraftQ => ({ text: "", choices: ["", "", "", ""], answer: -1 });

/** Questions as the server wants them → the form. */
export const toDraft = (qs: unknown[]): DraftQ[] =>
  qs.map((q) => {
    const { text, choices, answer } = (q ?? {}) as { text?: unknown; choices?: unknown; answer?: unknown };
    const c = Array.isArray(choices) ? choices.map(String) : [];
    return { text: typeof text === "string" ? text : "", choices: [0, 1, 2, 3].map((i) => c[i] ?? ""), answer: Number.isInteger(answer) ? (answer as number) : -1 };
  });

/** The form → what the server wants: blank answers dropped, the right answer re-pointed. */
export const fromDraft = (qs: DraftQ[]) =>
  qs.map((q) => {
    const kept = q.choices.map((c, i) => ({ c: c.trim(), i })).filter((x) => x.c);
    return { text: q.text.trim(), choices: kept.map((x) => x.c), answer: kept.findIndex((x) => x.i === q.answer) };
  });

/** What's missing from a question, in the host's words; null when it's ready. */
export function problem(q: DraftQ): string | null {
  if (!q.text.trim()) return "Write the question";
  if (q.choices.filter((c) => c.trim()).length < 2) return "Add at least 2 answers";
  if (q.answer < 0 || !q.choices[q.answer]?.trim()) return "Mark the right answer";
  return null;
}

export function QuestionEditor({ value, onChange, max }: { value: DraftQ[]; onChange: (q: DraftQ[]) => void; max: number }) {
  const uid = useId();
  const edit = (i: number, patch: Partial<DraftQ>) => onChange(value.map((q, j) => (j === i ? { ...q, ...patch } : q)));
  return (
    <div className="qe">
      {value.map((q, i) => {
        const bad = problem(q);
        return (
          <fieldset key={i} className="qe-q" data-host="question">
            <legend className="hc-sr">Question {i + 1}</legend>
            <div className="qe-top">
              <b>{i + 1}</b>
              {bad ? <span className="qe-todo">{bad}</span> : <span className="hc-st ok">Ready</span>}
              <button type="button" className="qe-x" disabled={value.length === 1} onClick={() => onChange(value.filter((_, j) => j !== i))}>
                Remove<span className="hc-sr"> question {i + 1}</span>
              </button>
            </div>
            <input className="hc-input" aria-label={`Question ${i + 1}`} placeholder="Type your question" maxLength={200} value={q.text} onChange={(e) => edit(i, { text: e.target.value })} />
            <div className="qe-as">
              {q.choices.map((c, k) => (
                <div key={k} className={`qe-a${q.answer === k ? " right" : ""}`}>
                  <Shape i={k} size={13} />
                  <input
                    className="hc-input"
                    aria-label={`Question ${i + 1}, answer ${k + 1}`}
                    placeholder={k < 2 ? `Answer ${k + 1}` : `Answer ${k + 1} (optional)`}
                    maxLength={80}
                    value={c}
                    onChange={(e) => edit(i, { choices: q.choices.map((x, m) => (m === k ? e.target.value : x)) })}
                  />
                  <label className="qe-r">
                    <input type="radio" name={`${uid}-${i}`} checked={q.answer === k} onChange={() => edit(i, { answer: k })} aria-label={`Answer ${k + 1} is right for question ${i + 1}`} />
                    <span aria-hidden>Right</span>
                  </label>
                </div>
              ))}
            </div>
          </fieldset>
        );
      })}
      <button type="button" className="c-btn ghost" disabled={value.length >= max} onClick={() => onChange([...value, blankQ()])}>
        {value.length >= max ? `${max} questions is the most` : "Add a question"}
      </button>
    </div>
  );
}
