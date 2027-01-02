// Decides, from an AI check, whether an image is good enough to show or is made once more.
// Pure functions without I/O, shared by the server, which decides, and the screens, which explain.
import type { Base, Criterion, LoopSpec } from "./config.js";
import type { Evaluation } from "./types.js";

export const BY_CODE = "code"; // the "model" of a judge that is not an AI
export const MAX_SCORE = 2; // 2 = yes, 1 = partly, 0 = no. No score: could not be judged, so it does not count
const MAX_NOTES = 8;
const HARD_WEIGHT = 2; // a small flaw in a "hard" criterion costs twice as much as in a "soft" one

/** Whether a criterion makes sense for what the result starts from. */
export const fitsBase = (c: Pick<Criterion, "onlyWithBase" | "onlyInMix">, base: Base) => !(base === "mix" ? c.onlyWithBase : c.onlyInMix);

export type Grade = { percent: number; failed: string[]; passed: boolean }; // failed: "hard" criteria that scored 0
/** Null: nothing was scored, so there is nothing to decide on. */
export function grade({ rows, criteria = [] }: Pick<Evaluation, "rows" | "criteria">, { passPercent }: Pick<LoopSpec, "passPercent">): Grade | null {
  const scored = rows.filter((row) => row.score !== undefined);
  if (!scored.length) return null;
  const isHard = (row: { criterionId: string }) => criteria.find((c) => c.id === row.criterionId)?.requirement === "hard";
  const total = (points: (row: (typeof scored)[number]) => number) => scored.reduce((sum, row) => sum + points(row) * (isHard(row) ? HARD_WEIGHT : 1), 0);
  const percent = Math.floor((total((row) => row.score!) / total(() => MAX_SCORE)) * 100); // rounded down, so 94.9 does not pass as 95
  const failed = scored.filter((row) => row.score === 0 && isHard(row)).map((row) => row.criterionId);
  return { percent, failed, passed: !failed.length && percent >= passPercent };
}

export type Note = { criterionId: string; text: string };
/** What to tell the image model. Notes from earlier rounds stay, unless the same criterion has a newer one. */
export function notesFrom({ rows }: Evaluation, earlier: Note[]): Note[] {
  const now = rows.filter((row) => row.score !== undefined && row.score < MAX_SCORE && row.suggestedChange)
    .sort((a, b) => a.score! - b.score!).map((row) => ({ criterionId: row.criterionId, text: row.suggestedChange! }));
  const fresh = new Set(now.map((note) => note.criterionId));
  const all = [...now, ...earlier.filter((note) => !fresh.has(note.criterionId))];
  return all.filter((note, i) => all.findIndex((other) => other.text === note.text) === i).slice(0, MAX_NOTES);
}
