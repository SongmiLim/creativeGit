// Turns the answer of a vision model into rows. The model sees short ids (C1); whatever it says about
// others is dropped, and a question it skipped counts as "could not be judged".
import type { PixelSpec } from "./config.js";
import type { EvaluationRow, Question } from "./engine.js";
import { MAX_SCORE } from "./loop.js";

const text = { type: "string" };
const list = { type: "array", items: text, maxItems: 10 };
const object = (properties: Record<string, object>) => ({ type: "object", additionalProperties: false, properties, required: Object.keys(properties) });

/** `seen` and `differences` come first, because the model scores better after it has described the pictures. */
export const answerSchema = (count: number) => object({
  seen: object({ A: list, B: list, RESULT: list }),
  differences: list,
  request: { type: "string", enum: ["objects", "scene"] }, // does it change single objects, or the scene as a whole?
  answers: { type: "array", minItems: count, maxItems: count, items: object({ id: text, evidence: text, score: { type: "integer", enum: [-1, 0, 1, 2] }, fix: text }) },
});

const oneLine = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** The strictest judge decides each criterion, with that judge's reason. A judge that could not tell does not count. */
export function strictest(judges: EvaluationRow[][]): EvaluationRow[] {
  return judges[0]!.map((first, i) => judges.map((rows) => rows[i]!).reduce((low, row) => ((row.score ?? Infinity) < (low.score ?? Infinity) ? row : low), first));
}

/**
 * For criteria that code measured too: the lower of the code's score and the middle one of the judges. Code catches
 * what the judges overlook, and a single judge no longer pulls down what both the others and the code find unchanged.
 */
export function withMeasured(measured: EvaluationRow, judges: EvaluationRow[][]): EvaluationRow {
  const scored = judges.flatMap((rows) => rows.find((row) => row.criterionId === measured.criterionId && row.score !== undefined) ?? []).sort((a, b) => a.score! - b.score!);
  const middle = scored[(scored.length - 1) >> 1];
  return middle && middle.score! < measured.score! ? middle : measured;
}

/** The criteria that code can answer from the share of the picture that changed. */
export function pixelRows(changed: number, { criteria, same, near, fix }: PixelSpec, questions: Question[]): EvaluationRow[] {
  const score = changed <= same ? MAX_SCORE : changed <= near ? 1 : 0;
  const evidence = `가장 크게 바뀐 곳을 뺀 나머지에서 ${changed}%가 원본과 달라졌습니다(${same}%까지 통과, 코드로 비교).`;
  return questions.filter(({ id }) => criteria.includes(id)).map(({ id }) => ({
    criterionId: id, verdict: score === MAX_SCORE ? "pass" : "needs_revision", evidence, score, ...(score < MAX_SCORE && { suggestedChange: fix }),
  }));
}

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
