// Turns the answer of a vision model into rows. The model sees short ids (C1); whatever it says about
// others is dropped, and a question it skipped counts as "could not be judged".
import type { EvaluationRow, Question } from "./engine.js";
import { MAX_SCORE } from "./loop.js";

const text = { type: "string" };
const list = { type: "array", items: text, maxItems: 10 };
const object = (properties: Record<string, object>) => ({ type: "object", additionalProperties: false, properties, required: Object.keys(properties) });

/** `seen` and `differences` come first, because the model scores better after it has described the pictures. */
export const answerSchema = (count: number) => object({
  seen: object({ A: list, B: list, RESULT: list }),
  differences: list,
  answers: { type: "array", minItems: count, maxItems: count, items: object({ id: text, evidence: text, score: { type: "integer", enum: [-1, 0, 1, 2] }, fix: text }) },
});

const oneLine = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** Null: the answer does not have the agreed shape. */
export function readRows(value: any, questions: Question[]): EvaluationRow[] | null {
  if (!Array.isArray(value?.answers)) return null;
  const rows = questions.map(({ id }, i): EvaluationRow => {
    const answer = value.answers.find((a: any) => a?.id === `C${i + 1}`);
    const score = [0, 1, MAX_SCORE].includes(answer?.score) ? (answer.score as number) : undefined;
    const fix = oneLine(answer?.fix, 300);
    return {
      criterionId: id, verdict: score === undefined ? "uncertain" : score === MAX_SCORE ? "pass" : "needs_revision", evidence: oneLine(answer?.evidence, 500),
      ...(score !== undefined && { score }), ...(fix && score !== undefined && score < MAX_SCORE && { suggestedChange: fix }),
    };
  });
  return rows.some((row) => row.score !== undefined) ? rows : null;
}
